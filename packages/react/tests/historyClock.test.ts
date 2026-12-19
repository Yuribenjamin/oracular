// @vitest-environment node
import { createState, deserialize, endEpisode, observe, predict, serialize } from 'oracular';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertInvariants, HOUR, MINUTE, upgradeConfig } from '../../../tests/helpers';
import { createIntentStore, type IntentStoreOptions } from '../src';
import { deferredAdapter, fakeAdapter, T } from './adapters';

const DAY = 24 * HOUR;
const config = upgradeConfig({ episodeTimeout: 30 * MINUTE });
const saved = serialize(observe(createState(config), { name: 'pricing.viewed', at: T }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Runs `body` in a runtime without `performance`, then puts the property back as it was. */
async function withoutPerformance(body: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', { value: undefined, configurable: true });
  try {
    await body();
  } finally {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'performance');
    else Object.defineProperty(globalThis, 'performance', original);
  }
}

function deserializeFor(cfg: typeof config, json: string) {
  return deserialize(json, { config: cfg });
}

function setup(wall: number, options: { settleOnLoad?: boolean; maxResumeGap?: number } = {}) {
  vi.spyOn(Date, 'now').mockReturnValue(wall);
  let elapsed = 0;
  const io = fakeAdapter(saved);
  const store = createIntentStore(config, {
    persist: io.adapter,
    clock: 'history',
    monotonicNow: () => elapsed,
    ...options,
  });
  return {
    store,
    io,
    advance: (ms: number) => {
      elapsed += ms;
    },
  };
}

describe('the default store clock', () => {
  it('is the device clock, read at each call', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + MINUTE);
    const io = fakeAdapter(saved);
    const store = createIntentStore(config, { persist: io.adapter });
    await store.load();
    expect(store.getClockStatus()).toBe('wall');
    expect(store.now()).toBe(T + MINUTE);
    vi.mocked(Date.now).mockReturnValue(T + 2 * MINUTE);
    expect(store.now()).toBe(T + 2 * MINUTE);
    store.track('limit.hit');
    expect(store.getState().episode.startedAt).toBe(T);
    expect(store.getState().episode.lastEventAt).toBe(T + 2 * MINUTE);
    assertInvariants(store.getState());
    await store.dispose();
  });

  it("is what clock: 'wall' names", () => {
    vi.spyOn(Date, 'now').mockReturnValue(T);
    const store = createIntentStore(config, { clock: 'wall' });
    expect(store.getClockStatus()).toBe('wall');
    expect(store.now()).toBe(T);
  });

  it('needs no monotonic timer', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + HOUR);
    await withoutPerformance(async () => {
      const store = createIntentStore(config, { persist: fakeAdapter(saved).adapter });
      await store.load();
      expect(store.getClockStatus()).toBe('wall');
      expect(store.now()).toBe(T + HOUR);
      await store.dispose();
    });
  });

  it('leaves the stored state as it was on a load that changes nothing', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + 100 * DAY);
    const io = fakeAdapter(saved);
    const store = createIntentStore(config, { persist: io.adapter });
    await store.load();
    await store.flush();
    expect(serialize(store.getState())).toBe(saved);
    expect(io.writes).toHaveLength(0);
    await store.dispose();
  });

  it('is on the calendar at every launch after a long absence', async () => {
    // The case the history clock got wrong as the default: away for 45 days, then back daily.
    const fading = {
      ...config,
      intents: {
        upgrade: { ...config.intents.upgrade!, halfLife: DAY },
      },
    };
    let stored = serialize(observe(createState(fading), { name: 'pricing.viewed', at: T }));
    const before = predict(deserializeFor(fading, stored), 'upgrade', T).p;
    for (let day = 45; day < 50; day++) {
      const wall = T + day * DAY;
      vi.spyOn(Date, 'now').mockReturnValue(wall);
      const io = fakeAdapter(stored);
      const store = createIntentStore(fading, { persist: io.adapter, settleOnLoad: true });
      await store.load();
      expect(store.getClockStatus()).toBe('wall');
      expect(store.now()).toBe(wall);
      // The session of day 0 was closed by its timeout, not carried into this launch.
      expect(store.getState().episode.startedAt).toBeNull();
      expect(store.getState().intents.upgrade!.episodes.misses).toBe(1);
      // Evidence with a one-day half-life is gone: the prediction is back at the prior.
      const p = predict(store.getState(), 'upgrade', store.now()).p;
      expect(p).toBeLessThan(before);
      expect(p).toBeCloseTo(0.05, 3);
      assertInvariants(store.getState());
      await store.flush();
      stored = io.stored() ?? stored;
      await store.dispose();
      vi.restoreAllMocks();
    }
  });

  it('counts the time a device was asleep', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + MINUTE);
    const store = createIntentStore(config, { persist: fakeAdapter(saved).adapter });
    await store.load();
    store.track('limit.hit');
    expect(store.getState().episode.startedAt).toBe(T);
    // Eight hours later by the device clock, whatever a monotonic timer did meanwhile.
    vi.mocked(Date.now).mockReturnValue(T + 8 * HOUR);
    store.track('export.clicked');
    expect(store.getState().episode.startedAt).toBe(T + 8 * HOUR);
    expect(store.getState().intents.upgrade!.episodes.misses).toBe(1);
    assertInvariants(store.getState());
    await store.dispose();
  });

  it('stamps an operation queued during the read at the time it was made', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + MINUTE);
    const io = deferredAdapter(saved);
    const store = createIntentStore(config, { persist: io.adapter });
    const loading = store.load();
    store.track('limit.hit');
    vi.mocked(Date.now).mockReturnValue(T + 2 * MINUTE);
    io.resolveLoad();
    await loading;
    expect(store.getState().episode.lastEventAt).toBe(T + MINUTE);
    expect(store.now()).toBe(T + 2 * MINUTE);
    await store.dispose();
  });

  const withoutHistory: [string, IntentStoreOptions][] = [
    ['monotonicNow', { monotonicNow: () => 0 }],
    ['maxResumeGap', { maxResumeGap: DAY }],
    ['monotonicNow next to now', { monotonicNow: () => 0, now: () => T }],
    ["maxResumeGap next to clock: 'wall'", { maxResumeGap: DAY, clock: 'wall' }],
  ];
  it.each(withoutHistory)("refuses %s without clock: 'history'", (_name, options) => {
    expect(() => createIntentStore(config, options)).toThrow(TypeError);
    expect(() => createIntentStore(config, options)).toThrow(/clock: 'history'/);
  });

  it('refuses a clock it does not know', () => {
    expect(() => createIntentStore(config, { clock: 'steady' as never })).toThrow(TypeError);
    expect(() => createIntentStore(config, { clock: 'steady' as never })).toThrow(
      /must be 'wall' or 'history'/,
    );
  });
});

describe("the store clock anchored to saved history (clock: 'history')", () => {
  it('keeps history unchanged even after a plausible absence', async () => {
    const { store, io } = setup(T + HOUR);
    await store.load();
    await store.flush();
    expect(serialize(store.getState())).toBe(saved);
    expect(store.getClockStatus()).toBe('steady');
    expect(store.now()).toBe(T + HOUR);
    expect(io.writes).toHaveLength(0);
    await store.dispose();
  });

  it.each([T - DAY, 0, T + 31 * DAY, Number.NaN, Number.POSITIVE_INFINITY])(
    'holds at history for suspicious device time %s',
    async (wall) => {
      const { store, io, advance } = setup(wall, { settleOnLoad: true });
      await store.load();
      expect(store.getClockStatus()).toBe('held');
      expect(store.now()).toBe(T);
      expect(serialize(store.getState())).toBe(saved);
      advance(MINUTE);
      expect(store.now()).toBe(T + MINUTE);
      store.track('limit.hit');
      expect(store.getState().episode.startedAt).toBe(T);
      expect(store.getState().episode.lastEventAt).toBe(T + MINUTE);
      expect(store.getState().intents.upgrade!.episodes.misses).toBe(0);
      await store.flush();
      expect(io.writes).toHaveLength(1);
      await store.dispose();
    },
  );

  it('ignores device-clock changes in either direction while running', async () => {
    const { store, advance } = setup(T + MINUTE);
    await store.load();
    vi.mocked(Date.now).mockReturnValue(T + 1000 * DAY);
    advance(100);
    expect(store.now()).toBe(T + MINUTE + 100);
    vi.mocked(Date.now).mockReturnValue(0);
    advance(100);
    expect(store.now()).toBe(T + MINUTE + 200);
    expect(store.getClockStatus()).toBe('steady');
    await store.dispose();
  });

  it('settles an accepted gap only when enabled and saves after the debounce', async () => {
    vi.useFakeTimers();
    const { store, io } = setup(T + HOUR, { settleOnLoad: true });
    await store.load();
    expect(store.getState().episode.startedAt).toBeNull();
    expect(store.getState().intents.upgrade!.episodes.misses).toBe(1);
    expect(io.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(io.writes).toHaveLength(1);
    await store.dispose();
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('refuses maxResumeGap %s', (gap) => {
    expect(() => createIntentStore(config, { clock: 'history', maxResumeGap: gap })).toThrow(
      RangeError,
    );
  });

  it('stays held on later launches after a gap past the bound', async () => {
    // History advances only by the time the app is open, so the gap never comes back under the
    // bound: the reason this clock is opt-in. The page on decay says so.
    let stored = saved;
    for (let day = 45; day < 48; day++) {
      vi.spyOn(Date, 'now').mockReturnValue(T + day * DAY);
      let elapsed = 0;
      const io = fakeAdapter(stored);
      const store = createIntentStore(config, {
        persist: io.adapter,
        clock: 'history',
        monotonicNow: () => elapsed,
        settleOnLoad: true,
      });
      await store.load();
      expect(store.getClockStatus()).toBe('held');
      expect(store.now()).toBe(T + (day - 45) * MINUTE);
      elapsed = MINUTE;
      store.track('limit.hit');
      expect(store.getState().episode.startedAt).toBe(T);
      await store.flush();
      stored = io.stored() ?? stored;
      await store.dispose();
      vi.restoreAllMocks();
    }
  });

  it('uses a configurable bound and accepts its exact boundary', async () => {
    const { store } = setup(T + 40 * DAY, { maxResumeGap: 40 * DAY });
    await store.load();
    expect(store.getClockStatus()).toBe('steady');
    expect(store.now()).toBe(T + 40 * DAY);
    await store.dispose();
  });

  it('reanchors queued store events and closes while retaining their elapsed spacing', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(T + 1000 * DAY);
    let elapsed = 0;
    const io = deferredAdapter(saved);
    const store = createIntentStore(config, {
      persist: io.adapter,
      clock: 'history',
      monotonicNow: () => elapsed,
      settleOnLoad: true,
    });
    const loading = store.load();
    elapsed = MINUTE;
    store.track('limit.hit');
    elapsed = 2 * MINUTE;
    store.markRevealed('upgrade');
    elapsed = 3 * MINUTE;
    store.endEpisode();
    elapsed = 4 * MINUTE;
    store.track('export.clicked');
    elapsed = 5 * MINUTE;
    io.resolveLoad();
    await loading;
    const state = store.getState();
    expect(store.now()).toBe(T + 5 * MINUTE);
    expect(state.intents.upgrade!.lastRevealedAt).toBe(T + 2 * MINUTE);
    expect(state.episode.startedAt).toBe(T + 4 * MINUTE);
    expect(state.intents.upgrade!.episodes.misses).toBe(1);
    expect(state.intents.upgrade!.learned['limit.hit']!.misses).toBe(1);
    expect(state.intents.upgrade!.updatedAt).toBe(T + 4 * MINUTE);
    await store.dispose();
  });

  it.each([
    ['alone', {}],
    ["next to clock: 'history'", { clock: 'history' as const, maxResumeGap: DAY }],
  ])('keeps caller-stamped events and a now given %s unchanged', async (_name, options) => {
    const io = deferredAdapter(saved);
    let at = T + HOUR;
    const store = createIntentStore(config, { persist: io.adapter, now: () => at, ...options });
    const loading = store.load();
    store.track('limit.hit');
    at += HOUR;
    io.resolveLoad();
    await loading;
    expect(store.getClockStatus()).toBe('custom');
    expect(store.getState().episode.lastEventAt).toBe(T + HOUR);
    expect(store.now()).toBe(T + 2 * HOUR);
    await store.dispose();
  });

  it('includes pending episode closes when finding the latest history time', async () => {
    const attributed = {
      ...config,
      intents: { upgrade: { ...config.intents.upgrade!, attribution: HOUR } },
    };
    const active = observe(createState(attributed), { name: 'pricing.viewed', at: T });
    const ended = endEpisode(active, T + MINUTE);
    vi.spyOn(Date, 'now').mockReturnValue(T - DAY);
    const io = fakeAdapter(serialize(ended));
    const store = createIntentStore(attributed, {
      persist: io.adapter,
      clock: 'history',
      monotonicNow: () => 0,
    });
    await store.load();
    expect(store.now()).toBe(T + MINUTE);
    await store.dispose();
  });

  it('holds safely if the monotonic source fails or moves backwards', async () => {
    const { store, advance } = setup(T - DAY, { settleOnLoad: true });
    await store.load();
    advance(100);
    expect(store.now()).toBe(T + 100);
    advance(-200);
    expect(store.now()).toBe(T + 100);
    expect(store.getClockStatus()).toBe('held');
    await store.dispose();
  });
});

it("holds under clock: 'history' if the runtime has no monotonic clock", async () => {
  vi.spyOn(Date, 'now').mockReturnValue(T + HOUR);
  await withoutPerformance(async () => {
    const io = fakeAdapter(saved);
    const store = createIntentStore(config, {
      persist: io.adapter,
      clock: 'history',
      settleOnLoad: true,
    });
    await store.load();
    expect(store.getClockStatus()).toBe('held');
    expect(store.now()).toBe(T);
    vi.mocked(Date.now).mockReturnValue(T + 100 * DAY);
    expect(store.now()).toBe(T);
    expect(serialize(store.getState())).toBe(saved);
    await store.flush();
    expect(io.writes).toHaveLength(0);
    await store.dispose();
  });
});

it.each(['AsyncStorage', 'MMKV'])(
  'anchors %s history without a browser clock or network',
  async (kind) => {
    const { asyncStorageAdapter, mmkvAdapter } = await import('../src');
    vi.spyOn(Date, 'now').mockReturnValue(0);
    let value = saved;
    let elapsed = 0;
    const persist =
      kind === 'AsyncStorage'
        ? asyncStorageAdapter('history', {
            getItem: async () => value,
            setItem: async (_key, json) => {
              value = json;
            },
          })
        : mmkvAdapter('history', {
            getString: () => value,
            set: (_key, json) => {
              value = json;
            },
          });
    const store = createIntentStore(config, {
      persist,
      clock: 'history',
      monotonicNow: () => elapsed,
      settleOnLoad: true,
    });
    await store.load();
    expect(value).toBe(saved);
    elapsed = 100;
    store.track('limit.hit');
    expect(store.getState().episode.lastEventAt).toBe(T + 100);
    await store.flush();
    expect(value).toBe(serialize(store.getState()));
    await store.dispose();
  },
);
