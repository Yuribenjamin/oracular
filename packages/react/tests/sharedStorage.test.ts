import {
  createState,
  type EngineState,
  explain,
  type IntentEvent,
  observe,
  serialize,
} from 'oracular';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertInvariants, DAY, HOUR, MINUTE, upgradeConfig } from '../../../tests/helpers';
import {
  createIntentStore,
  localStorageAdapter,
  type PersistAdapter,
  type PersistPhase,
} from '../src';
import { clock, fakeAdapter, T } from './adapters';

const config = upgradeConfig();

/** One signal of weight 5 on a weak prior opens the gate at once; the cooldown is the day-long half-life. */
const thin = {
  intents: {
    tip: { prior: 0.5, priorStrength: 2, halfLife: DAY, signals: { s: 5 }, saturate: false },
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The state one engine reaches from these events, in this order. */
function after(events: IntentEvent[], cfg = config): EngineState {
  return events.reduce(observe, createState(cfg));
}

/**
 * One storage key that several tabs share. A tab's write queues a change notification for the
 * other tabs, and `deliver` hands them out: as a browser does with `storage` events, later than
 * the write and never to the tab that made it.
 */
function browser(initial: string | null = null) {
  let json = initial;
  let events: (() => void)[] = [];
  const everyone: { changed: (() => void) | null }[] = [];
  const tell = (from: object | null): void => {
    for (const other of everyone) {
      if (other !== from) events.push(() => other.changed?.());
    }
  };
  const tab = (options: { asyncLoad?: boolean; asyncSave?: boolean } = {}) => {
    const me = { changed: null as (() => void) | null };
    everyone.push(me);
    const writes: string[] = [];
    let reads = 0;
    let subscriptions = 0;
    const adapter: PersistAdapter = {
      load: () => {
        reads++;
        return options.asyncLoad ? Promise.resolve(json) : json;
      },
      save: (next) => {
        json = next;
        writes.push(next);
        tell(me);
        return options.asyncSave ? Promise.resolve() : undefined;
      },
      remove: () => {
        json = null;
        tell(me);
      },
      subscribe: (changed) => {
        subscriptions++;
        me.changed = changed;
        return () => {
          me.changed = null;
        };
      },
    };
    return {
      adapter,
      writes,
      reads: () => reads,
      subscriptions: () => subscriptions,
      listening: () => me.changed !== null,
    };
  };
  return {
    tab,
    read: () => json,
    /** Something outside any tab here wrote the key. */
    put: (next: string | null) => {
      json = next;
      tell(null);
    },
    deliver: () => {
      const batch = events;
      events = [];
      for (const event of batch) event();
    },
  };
}

function recorder() {
  const phases: PersistPhase[] = [];
  return {
    phases,
    onError: (_error: unknown, phase: PersistPhase) => {
      phases.push(phase);
    },
  };
}

describe('storage shared with other tabs', () => {
  it('a tab that saves after another keeps both tabs events, with no notification delivered', async () => {
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    await tabB.load();
    tabA.track('pricing.viewed');
    tabA.track('pricing.viewed');
    await tabA.flush();
    tabB.track('limit.hit');
    await tabB.flush();
    const expected = after([
      { name: 'pricing.viewed', at: T },
      { name: 'pricing.viewed', at: T },
      { name: 'limit.hit', at: T + 1000 },
    ]);
    expect(disk.read()).toBe(serialize(expected));
    expect(serialize(tabB.getState())).toBe(serialize(expected));
    assertInvariants(tabB.getState());
  });

  it('merges inside the flush call itself, as a page going away needs', async () => {
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    await tabB.load();
    tabA.track('pricing.viewed');
    void tabA.flush();
    tabB.track('limit.hit');
    void tabB.flush();
    // No await: the key already holds both.
    expect(disk.read()).toBe(
      serialize(
        after([
          { name: 'pricing.viewed', at: T },
          { name: 'limit.hit', at: T + 1000 },
        ]),
      ),
    );
  });

  it('takes in another tabs write when notified, tells its subscribers, and writes nothing itself', async () => {
    const disk = browser();
    const a = disk.tab();
    const b = disk.tab();
    const tabA = createIntentStore(config, { persist: a.adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: b.adapter, now: () => T });
    await tabA.load();
    await tabB.load();
    const listener = vi.fn();
    tabB.subscribe(listener);
    tabA.track('pricing.viewed');
    await tabA.flush();
    expect(serialize(tabB.getState())).toBe(serialize(createState(config)));
    disk.deliver();
    expect(serialize(tabB.getState())).toBe(serialize(tabA.getState()));
    expect(listener).toHaveBeenCalledTimes(1);
    assertInvariants(tabB.getState());
    await tabB.flush();
    expect(b.writes).toHaveLength(0);
    // A second notification for the same bytes changes nothing and announces nothing.
    disk.put(disk.read());
    disk.deliver();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('replays its unsaved operations on top of what the other tab wrote, exactly once', async () => {
    vi.useFakeTimers();
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    await tabB.load();
    tabB.subscribe(() => {});
    // B has an event its debounced save has not written yet when A's write arrives.
    tabB.track('limit.hit');
    tabA.track('pricing.viewed');
    await tabA.flush();
    disk.deliver();
    const both = after([
      { name: 'pricing.viewed', at: T },
      { name: 'limit.hit', at: T + 1000 },
    ]);
    expect(serialize(tabB.getState())).toBe(serialize(both));
    await vi.advanceTimersByTimeAsync(250);
    expect(disk.read()).toBe(serialize(both));
    // Written: B's event is in storage now, and a later change from A does not replay it again.
    disk.deliver();
    tabA.track('export.clicked');
    await tabA.flush();
    disk.deliver();
    const three = after([
      { name: 'pricing.viewed', at: T },
      { name: 'limit.hit', at: T + 1000 },
      { name: 'export.clicked', at: T },
    ]);
    expect(disk.read()).toBe(serialize(three));
    expect(serialize(tabB.getState())).toBe(serialize(three));
    assertInvariants(tabB.getState());
  });

  it('keeps what was tracked before the read settled when another tab writes before its first save', async () => {
    vi.useFakeTimers();
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    tabB.subscribe(() => {});
    tabB.track('limit.hit');
    await tabB.load();
    tabA.track('pricing.viewed');
    await tabA.flush();
    disk.deliver();
    await vi.advanceTimersByTimeAsync(250);
    expect(disk.read()).toBe(
      serialize(
        after([
          { name: 'pricing.viewed', at: T },
          { name: 'limit.hit', at: T + 1000 },
        ]),
      ),
    );
  });

  it('stays valid when its unsaved events are stamped before the other tabs clock', async () => {
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + HOUR });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    await tabA.load();
    await tabB.load();
    tabB.track('limit.hit');
    tabB.track('export.clicked');
    tabA.track('pricing.viewed');
    await tabA.flush();
    await tabB.flush();
    const state = tabB.getState();
    assertInvariants(state);
    const seen = explain(state, 'upgrade', T + HOUR)
      .filter((signal) => signal.contribution !== 0)
      .map((signal) => signal.signal)
      .sort();
    expect(seen).toEqual(['export.clicked', 'limit.hit', 'pricing.viewed']);
    expect(disk.read()).toBe(serialize(state));
  });

  describe('reveals', () => {
    it('a reveal in one tab starts the cooldown in the other before any notification arrives', async () => {
      const disk = browser();
      const a = disk.tab();
      const b = disk.tab();
      const c = clock();
      const tabA = createIntentStore(thin, { persist: a.adapter, now: c.now });
      const tabB = createIntentStore(thin, { persist: b.adapter, now: c.now });
      await tabA.load();
      await tabB.load();
      tabA.track('s');
      await tabA.flush();
      const listener = vi.fn();
      tabB.subscribe(listener);
      expect(tabA.reveal('tip')).toBe(true);
      // Written at once, not after the debounce.
      expect(a.writes).toHaveLength(2);
      expect(tabB.reveal('tip')).toBe(false);
      expect(tabB.getState().intents.tip?.revealCount).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
      assertInvariants(tabB.getState());
      c.advance(DAY + MINUTE);
      expect(tabB.reveal('tip')).toBe(true);
      expect(b.writes).toHaveLength(1);
      expect(tabA.reveal('tip')).toBe(false);
      expect(tabA.getState().intents.tip?.revealCount).toBe(2);
    });

    it('markRevealed is written at once too', async () => {
      const disk = browser();
      const a = disk.tab();
      const tabA = createIntentStore(thin, { persist: a.adapter, now: () => T });
      await tabA.load();
      tabA.markRevealed('tip');
      expect(a.writes).toHaveLength(1);
    });
  });

  it('a clear in one tab reaches the others, which keep what they had not saved', async () => {
    vi.useFakeTimers();
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    await tabB.load();
    tabB.subscribe(() => {});
    tabA.track('pricing.viewed');
    await tabA.flush();
    disk.deliver();
    expect(serialize(tabB.getState())).toBe(serialize(tabA.getState()));
    tabB.track('limit.hit');
    await tabA.clear();
    expect(disk.read()).toBeNull();
    disk.deliver();
    const fresh = after([{ name: 'limit.hit', at: T + 1000 }]);
    expect(serialize(tabB.getState())).toBe(serialize(fresh));
    await vi.advanceTimersByTimeAsync(250);
    expect(disk.read()).toBe(serialize(fresh));
    // A keeps working after its own clear, on top of what B wrote since.
    tabA.track('export.clicked');
    await tabA.flush();
    expect(disk.read()).toBe(
      serialize(
        after([
          { name: 'limit.hit', at: T + 1000 },
          { name: 'export.clicked', at: T },
        ]),
      ),
    );
  });

  it('a store cleared before it ever read the key merges like any other', async () => {
    const disk = browser(serialize(after([{ name: 'export.clicked', at: T }])));
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabB.clear();
    expect(disk.read()).toBeNull();
    await tabA.load();
    tabA.track('pricing.viewed');
    await tabA.flush();
    tabB.track('limit.hit');
    await tabB.flush();
    expect(disk.read()).toBe(
      serialize(
        after([
          { name: 'pricing.viewed', at: T },
          { name: 'limit.hit', at: T + 1000 },
        ]),
      ),
    );
  });

  describe('data another tab wrote that cannot be read', () => {
    it('is reported once, is not written over, and a later load recovers with the unsaved events', async () => {
      const disk = browser();
      const b = disk.tab();
      const errors = recorder();
      const tabB = createIntentStore(config, {
        persist: b.adapter,
        now: () => T + 1000,
        onError: errors.onError,
      });
      await tabB.load();
      disk.put('{"version":99}');
      tabB.track('limit.hit');
      await tabB.flush();
      expect(errors.phases).toEqual(['parse']);
      expect(tabB.getStatus()).toBe('failed');
      expect(disk.read()).toBe('{"version":99}');
      expect(b.writes).toHaveLength(0);
      // Further saves do not read the same bytes again or report again.
      tabB.track('export.clicked');
      await tabB.flush();
      expect(errors.phases).toEqual(['parse']);
      expect(b.writes).toHaveLength(0);

      disk.put(serialize(after([{ name: 'pricing.viewed', at: T }])));
      await tabB.load();
      expect(tabB.getStatus()).toBe('loaded');
      const expected = after([
        { name: 'pricing.viewed', at: T },
        { name: 'limit.hit', at: T + 1000 },
        { name: 'export.clicked', at: T + 1000 },
      ]);
      expect(serialize(tabB.getState())).toBe(serialize(expected));
      await tabB.flush();
      expect(disk.read()).toBe(serialize(expected));
    });

    it('is reported when it arrives as a notification, and the state in memory stays', async () => {
      const disk = browser();
      const errors = recorder();
      const tabB = createIntentStore(config, {
        persist: disk.tab().adapter,
        now: () => T,
        onError: errors.onError,
      });
      await tabB.load();
      tabB.subscribe(() => {});
      tabB.track('limit.hit');
      const before = tabB.getState();
      disk.put('not json');
      disk.deliver();
      expect(errors.phases).toEqual(['parse']);
      expect(tabB.getState()).toBe(before);
      expect(tabB.getStatus()).toBe('failed');
    });
  });

  describe('following changes', () => {
    it('listens to the adapter only while the store has subscribers, once, and never after dispose', async () => {
      const disk = browser();
      const a = disk.tab();
      const store = createIntentStore(config, { persist: a.adapter, now: () => T });
      await store.load();
      expect(a.listening()).toBe(false);
      const first = store.subscribe(() => {});
      const second = store.subscribe(() => {});
      expect(a.listening()).toBe(true);
      expect(a.subscriptions()).toBe(1);
      first();
      expect(a.listening()).toBe(true);
      second();
      expect(a.listening()).toBe(false);
      const third = store.subscribe(() => {});
      expect(a.listening()).toBe(true);
      expect(a.subscriptions()).toBe(2);
      await store.dispose();
      expect(a.listening()).toBe(false);
      third();
      store.subscribe(() => {});
      expect(a.listening()).toBe(false);
    });

    it('a load on a store that has loaded takes in what the others wrote since', async () => {
      const disk = browser();
      const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
      const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
      await tabA.load();
      await tabB.load();
      const listener = vi.fn();
      tabB.subscribe(listener);
      tabA.track('pricing.viewed');
      await tabA.flush();
      // The notification never comes: a tab the browser had frozen.
      await tabB.load();
      expect(serialize(tabB.getState())).toBe(serialize(tabA.getState()));
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('a notification before the read has settled is left to the read', async () => {
      const disk = browser(serialize(after([{ name: 'pricing.viewed', at: T }])));
      const b = disk.tab();
      const tabB = createIntentStore(config, { persist: b.adapter, now: () => T });
      tabB.subscribe(() => {});
      disk.put(disk.read());
      disk.deliver();
      expect(b.reads()).toBe(0);
      await tabB.load();
      expect(serialize(tabB.getState())).toBe(disk.read());
    });
  });

  describe('adapters that are not shared', () => {
    it('an adapter without subscribe is read once and its reveals stay debounced', async () => {
      vi.useFakeTimers();
      const io = fakeAdapter();
      const store = createIntentStore(thin, { persist: io.adapter, now: () => T });
      await store.load();
      store.subscribe(() => {});
      store.track('s');
      await store.flush();
      expect(store.reveal('tip')).toBe(true);
      expect(io.writes).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(io.writes).toHaveLength(2);
      await store.load();
      expect(io.reads()).toBe(1);
    });

    it('a store with such an adapter, cleared before its first read, finds out at its first write', async () => {
      const disk = browser();
      const a = disk.tab({ asyncLoad: true });
      const store = createIntentStore(thin, { persist: a.adapter, now: () => T });
      await store.clear();
      store.track('s');
      await store.flush();
      expect(a.reads()).toBe(1);
      expect(a.writes).toHaveLength(1);
      // From here on it is an adapter like any other: no reads, and a reveal waits for the debounce.
      store.track('s');
      expect(store.reveal('tip')).toBe(true);
      expect(a.reads()).toBe(1);
      expect(a.writes).toHaveLength(1);
      await store.flush();
      expect(a.writes).toHaveLength(2);
      expect(a.reads()).toBe(1);
    });

    it('subscribe next to a load that returns a promise does not make the key shared', async () => {
      const disk = browser();
      const a = disk.tab({ asyncLoad: true });
      const store = createIntentStore(config, { persist: a.adapter, now: () => T });
      await store.load();
      store.subscribe(() => {});
      store.track('pricing.viewed');
      await store.flush();
      disk.put(serialize(createState(config)));
      disk.deliver();
      store.track('limit.hit');
      await store.flush();
      await store.load();
      expect(a.reads()).toBe(1);
      expect(a.writes).toHaveLength(2);
    });
  });

  it('operations that change nothing after the load are not kept, however many', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disk = browser();
    const a = disk.tab();
    const store = createIntentStore(config, { persist: a.adapter, now: () => T });
    await store.load();
    // No episode is open: each of these returns the state it was given.
    for (let i = 0; i < 1100; i++) store.endEpisode();
    expect(warn).not.toHaveBeenCalled();
    expect(a.writes).toHaveLength(0);
  });

  it('past 1000 unsaved operations the oldest are dropped, with one warning, and writes cover the rest', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disk = browser();
    const a = disk.tab();
    let failing = true;
    const save = a.adapter.save;
    a.adapter.save = (json) => {
      if (failing) throw new Error('quota');
      return save(json);
    };
    const flat = upgradeConfig();
    for (const intent of Object.values(flat.intents)) intent.saturate = false;
    const store = createIntentStore(flat, {
      persist: a.adapter,
      now: () => T,
      onError: () => {},
    });
    await store.load();
    for (let i = 0; i < 1005; i++) store.track('limit.hit');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('the stored state does not hold yet');
    failing = false;
    await store.flush();
    // Nothing else wrote the key, so the state in memory was written whole.
    expect(disk.read()).toBe(serialize(store.getState()));
    // And the queue is empty again: a change from another tab comes in with nothing replayed.
    store.subscribe(() => {});
    const other = serialize(after([{ name: 'pricing.viewed', at: T }], flat));
    disk.put(other);
    disk.deliver();
    expect(serialize(store.getState())).toBe(other);
  });

  it('with a save that returns a promise, writes land in order and cover what they wrote', async () => {
    const disk = browser();
    const tabA = createIntentStore(config, {
      persist: disk.tab({ asyncSave: true }).adapter,
      now: () => T,
    });
    const tabB = createIntentStore(config, {
      persist: disk.tab({ asyncSave: true }).adapter,
      now: () => T + 1000,
    });
    await tabA.load();
    await tabB.load();
    tabA.track('pricing.viewed');
    await tabA.flush();
    tabB.track('limit.hit');
    await tabB.flush();
    tabA.track('export.clicked');
    await tabA.flush();
    const expected = after([
      { name: 'pricing.viewed', at: T },
      { name: 'limit.hit', at: T + 1000 },
      { name: 'export.clicked', at: T },
    ]);
    expect(disk.read()).toBe(serialize(expected));
    expect(serialize(tabA.getState())).toBe(serialize(expected));
  });

  it('a subscriber that throws when a merged state is announced does not skip the save', async () => {
    const disk = browser();
    const tabA = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    const tabB = createIntentStore(config, { persist: disk.tab().adapter, now: () => T + 1000 });
    await tabA.load();
    await tabB.load();
    tabA.track('pricing.viewed');
    await tabA.flush();
    tabB.track('limit.hit');
    tabB.subscribe(() => {
      throw new Error('subscriber');
    });
    await expect(tabB.flush()).rejects.toThrow('subscriber');
    expect(disk.read()).toBe(
      serialize(
        after([
          { name: 'pricing.viewed', at: T },
          { name: 'limit.hit', at: T + 1000 },
        ]),
      ),
    );
  });

  it('a tab on an older config drops what only the newer one declares when it saves', async () => {
    // The limit the README names: the saved state follows the code of the tab that saved last.
    const newer = upgradeConfig();
    newer.intents.extra = {
      prior: 0.5,
      priorStrength: 2,
      halfLife: DAY,
      signals: { 'extra.seen': 5 },
    };
    const disk = browser();
    const tabNew = createIntentStore(newer, { persist: disk.tab().adapter, now: () => T });
    const tabOld = createIntentStore(config, { persist: disk.tab().adapter, now: () => T });
    await tabNew.load();
    await tabOld.load();
    tabNew.track('extra.seen');
    await tabNew.flush();
    expect(tabNew.getState().intents.extra?.contributions['extra.seen']).toBeDefined();
    tabOld.track('pricing.viewed');
    await tabOld.flush();
    await tabNew.load();
    const state = tabNew.getState();
    assertInvariants(state);
    expect(state.intents.extra?.contributions['extra.seen']).toBeUndefined();
    expect(state.intents.upgrade?.contributions['pricing.viewed']).toBeDefined();
  });

  it('three tabs in any interleaving lose nothing and count nothing twice', async () => {
    vi.useFakeTimers();
    // Every event at one instant, no saturation: evidence is the plain count, whatever the order.
    const flat = upgradeConfig();
    for (const intent of Object.values(flat.intents)) intent.saturate = false;
    const names = ['pricing.viewed', 'limit.hit', 'export.clicked'];
    for (let seed = 1; seed <= 25; seed++) {
      let x = seed * 2654435761;
      const random = (n: number): number => {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        return x % n;
      };
      const disk = browser();
      const stores = [0, 1, 2].map(() =>
        createIntentStore(flat, { persist: disk.tab().adapter, now: () => T }),
      );
      for (const store of stores) {
        store.subscribe(() => {});
        if (random(2) === 0) await store.load();
      }
      const all: IntentEvent[] = [];
      for (let step = 0; step < 60; step++) {
        const store = stores[random(3)]!;
        const action = random(10);
        if (action < 5) {
          const name = names[random(3)]!;
          store.track(name);
          all.push({ name, at: T });
        } else if (action < 7) await store.flush();
        else if (action < 8) await store.load();
        else if (action < 9) disk.deliver();
        else await vi.advanceTimersByTimeAsync(250);
      }
      for (const store of stores) await store.flush();
      disk.deliver();
      const reference = explain(after(all, flat), 'upgrade', T);
      for (const store of stores) {
        assertInvariants(store.getState());
        const got = explain(store.getState(), 'upgrade', T);
        for (const signal of reference) {
          const mine = got.find((entry) => entry.signal === signal.signal);
          expect(mine?.contribution, `seed ${seed}, ${signal.signal}`).toBeCloseTo(
            signal.contribution,
            9,
          );
        }
        expect(serialize(store.getState()), `seed ${seed}`).toBe(disk.read());
      }
    }
  });
});

describe('localStorageAdapter across tabs', () => {
  /** What the browser does in the other tabs after one wrote `key`. */
  const storageEvent = (key: string | null, storageArea: Storage = localStorage): void => {
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea }));
  };

  afterEach(() => {
    localStorage.clear();
  });

  it('two stores on one key keep each others events and follow each others writes', async () => {
    const c = clock();
    const tabA = createIntentStore(thin, { persist: localStorageAdapter('shared'), now: c.now });
    const tabB = createIntentStore(thin, { persist: localStorageAdapter('shared'), now: c.now });
    await tabA.load();
    await tabB.load();
    const listener = vi.fn();
    tabB.subscribe(listener);
    tabA.track('s');
    await tabA.flush();
    storageEvent('other');
    expect(listener).not.toHaveBeenCalled();
    storageEvent('shared');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(serialize(tabB.getState())).toBe(serialize(tabA.getState()));
    expect(tabA.reveal('tip')).toBe(true);
    expect(tabB.reveal('tip')).toBe(false);
    tabB.track('s');
    await tabB.flush();
    expect(localStorage.getItem('shared')).toBe(serialize(tabB.getState()));
    expect(tabB.getState().intents.tip?.revealCount).toBe(1);
    assertInvariants(tabB.getState());
  });
});
