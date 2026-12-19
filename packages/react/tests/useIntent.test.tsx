import {
  createState,
  observe,
  type Prediction,
  predict,
  type RevealOptions,
  serialize,
} from 'oracular';
import {
  act,
  type ReactElement,
  version as reactVersion,
  StrictMode,
  useEffect,
  useState,
} from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertInvariants, DAY, MINUTE } from '../../../tests/helpers';
import {
  createIntentStore,
  flushOnBackground,
  IntentProvider,
  type IntentStore,
  localStorageAdapter,
  useIntent,
  useIntentContext,
  useIntentSelector,
  useIntentStore,
  usePrediction,
} from '../src';
import { deferredAdapter, fakeAdapter, microtasks, T } from './adapters';

const thin = {
  intents: {
    tip: { prior: 0.5, priorStrength: 2, halfLife: DAY, signals: { s: 5 }, saturate: false },
    other: { prior: 0.5, priorStrength: 2, halfLife: DAY, signals: { o: 5 }, saturate: false },
  },
};

/** Mounts with react-dom/client under act(); clicks dispatch real DOM events. */
function mount(element: ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const errors: unknown[] = [];
  const root = createRoot(container, {
    onUncaughtError: (error) => {
      errors.push(error);
    },
  });
  act(() => {
    root.render(element);
  });
  const text = (selector: string) => container.querySelector(selector)?.textContent ?? null;
  const click = (label: string) => {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
    if (button === undefined) throw new Error(`no button "${label}"`);
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };
  /** Lets the store's promise chains settle and React commit what they changed. */
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await microtasks();
      });
    }
  };
  const rerender = (next: ReactElement) => {
    act(() => {
      root.render(next);
    });
  };
  const unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  mounted.push(unmount);
  return { container, text, click, settle, rerender, unmount, errors };
}
/** Hydrates server-rendered markup with react-dom/client under act(); mismatches land in `errors`. */
function hydrate(html: string, element: ReactElement) {
  const container = document.createElement('div');
  container.innerHTML = html;
  document.body.appendChild(container);
  const errors: string[] = [];
  // React 19 reports a mismatch as a recoverable error; React 18 also logs it through console.error.
  const logged = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(String(args[0]).split('\n')[0] ?? '');
  });
  let root: ReturnType<typeof hydrateRoot>;
  act(() => {
    root = hydrateRoot(container, element, {
      onRecoverableError: (error) => {
        errors.push(`recoverable: ${String((error as Error).message ?? error).split('\n')[0]}`);
      },
    });
  });
  const text = (selector: string) => container.querySelector(selector)?.textContent ?? null;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await microtasks();
      });
    }
  };
  const unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
    logged.mockRestore();
  };
  mounted.push(unmount);
  return { text, settle, errors, unmount };
}

const mounted: (() => void)[] = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) {
    try {
      unmount();
    } catch {
      // already unmounted by the test
    }
  }
  vi.restoreAllMocks();
});

function Pricing({ store }: { store: IntentStore }) {
  const { state, track, reveal, predict } = useIntent(store);
  const [offer, setOffer] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          track('s');
          if (reveal('tip')) setOffer(true);
        }}
      >
        view
      </button>
      <span id="reveals">{state.intents.tip?.revealCount}</span>
      <span id="p">{predict('tip').p.toFixed(2)}</span>
      {offer && <p id="offer">offer</p>}
    </div>
  );
}

/** Counts its renders: one object per mounted component, bumped on every render. */
function Watcher({ store, renders }: { store: IntentStore; renders: { n: number } }) {
  const { state } = useIntent(store);
  renders.n++;
  return <span id="watcher">{state.episode.lastEventAt ?? 0}</span>;
}

function Predicted({ store, renders }: { store: IntentStore; renders: { n: number } }) {
  const { p } = usePrediction(store, 'tip');
  renders.n++;
  return <span id="predicted">{p.toFixed(2)}</span>;
}

describe('useIntent', () => {
  it('track then reveal in the same click sees the fresh state, and the snapshot follows', () => {
    const store = createIntentStore(thin, { now: () => T });
    const view = mount(<Pricing store={store} />);
    expect(view.text('#reveals')).toBe('0');
    expect(view.text('#p')).toBe('0.50');
    expect(view.text('#offer')).toBeNull();
    view.click('view');
    expect(view.text('#offer')).toBe('offer');
    expect(view.text('#reveals')).toBe('1');
    expect(view.text('#p')).toBe('0.86');
    assertInvariants(store.getState());
  });

  it('reveal is false inside the cooldown', () => {
    let t = T;
    const store = createIntentStore(thin, { now: () => t });
    const view = mount(<Pricing store={store} />);
    view.click('view');
    t += MINUTE;
    view.click('view');
    expect(view.text('#reveals')).toBe('1');
    expect(store.reveal('tip')).toBe(false);
  });

  it('loads on mount, flushes when the page hides, on pagehide, and on unmount', async () => {
    const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
    const { adapter, writes } = fakeAdapter(saved);
    const store = createIntentStore(thin, { persist: adapter, now: () => T });
    const view = mount(<Pricing store={store} />);
    await view.settle();
    expect(store.getState().intents.tip?.contributions.s).toBeDefined();
    expect(writes).toHaveLength(0); // the loaded state round-trips byte for byte: nothing to write

    view.click('view');
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(writes).toHaveLength(1);
    hidden.mockRestore();

    view.click('view');
    window.dispatchEvent(new Event('pagehide'));
    expect(writes).toHaveLength(2);

    view.click('view');
    view.unmount();
    expect(writes).toHaveLength(3);
    expect(writes[2]).toBe(serialize(store.getState()));
  });

  describe('where the page cannot be listened to', () => {
    const restores: (() => void)[] = [];
    afterEach(() => {
      for (const restore of restores.splice(0)) restore();
    });
    /** Takes `addEventListener` and `removeEventListener` off `target`, as a polyfill's stub lacks them. */
    const mute = (target: Window | Document) => {
      for (const name of ['addEventListener', 'removeEventListener'] as const) {
        const own = Object.getOwnPropertyDescriptor(target, name);
        Object.defineProperty(target, name, {
          configurable: true,
          writable: true,
          value: undefined,
        });
        restores.push(() => {
          if (own === undefined) delete (target as unknown as Record<string, unknown>)[name];
          else Object.defineProperty(target, name, own);
        });
      }
    };

    // react-dom 18's development build listens on `window` itself for every effect it runs, so
    // it cannot render at all where `window` has no events: those two cases need React 19.
    const cases: [string, boolean, boolean][] = [
      ['window', true, false],
      ['document', false, true],
      ['window and document', true, true],
    ];
    it.each(cases.filter(([, noWindow]) => !noWindow || Number(reactVersion.split('.')[0]) >= 19))(
      '%s without events: the hook and the provider mount, load, flush on what is left and on unmount',
      async (_what, noWindow, noDocument) => {
        // React registers its own document listener with the first root; let it, before muting.
        mount(<span />).unmount();
        if (noWindow) mute(window);
        if (noDocument) mute(document);
        expect(typeof window.addEventListener).toBe(noWindow ? 'undefined' : 'function');
        expect(typeof document.addEventListener).toBe(noDocument ? 'undefined' : 'function');

        const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
        const { adapter, writes } = fakeAdapter(saved);
        const store = createIntentStore(thin, { persist: adapter, now: () => T });
        const view = mount(
          <IntentProvider store={store}>
            <Pricing store={store} />
          </IntentProvider>,
        );
        await view.settle();
        expect(view.errors).toStrictEqual([]);
        expect(store.getStatus()).toBe('loaded');
        expect(store.getState().intents.tip?.contributions.s).toBeDefined();
        expect(writes).toHaveLength(0);

        view.click('view');
        assertInvariants(store.getState());
        // The half that can still be listened to still flushes.
        let expected = 0;
        if (!noWindow) {
          window.dispatchEvent(new Event('pagehide'));
          expected++;
        }
        expect(writes).toHaveLength(expected);
        view.click('view');
        if (!noDocument) {
          const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
          hidden.mockRestore();
          expected++;
        }
        expect(writes).toHaveLength(expected);

        view.click('view');
        view.unmount();
        expect(view.errors).toStrictEqual([]);
        expect(writes).toHaveLength(expected + 1);
        expect(writes.at(-1)).toBe(serialize(store.getState()));
      },
    );
  });

  it('never ends an episode on those events', () => {
    const store = createIntentStore(thin, { now: () => T });
    const view = mount(<Pricing store={store} />);
    view.click('view');
    window.dispatchEvent(new Event('pagehide'));
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockRestore();
    expect(store.getState().episode.startedAt).toBe(T);
  });

  it('under StrictMode, a slow read happens once and the fresh state is never written over it', async () => {
    const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
    const d = deferredAdapter(saved);
    const store = createIntentStore(thin, { persist: d.adapter, now: () => T });
    const view = mount(
      <StrictMode>
        <Pricing store={store} />
      </StrictMode>,
    );
    await view.settle(); // the double effect: load, flush, load again
    expect(d.reads()).toBe(1);
    expect(d.writes).toHaveLength(0);
    d.resolveLoad();
    await view.settle();
    expect(store.getState().intents.tip?.contributions.s).toBeDefined();
    expect(d.writes).toHaveLength(0);
    expect(d.stored()).toBe(saved);
    view.click('view');
    view.unmount();
    expect(d.writes).toHaveLength(1);
    expect(JSON.parse(d.writes[0] as string).intents.tip.revealCount).toBe(1);
  });

  it('unmounting before the read resolves writes nothing over the stored state', async () => {
    const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
    const d = deferredAdapter(saved);
    const store = createIntentStore(thin, { persist: d.adapter, now: () => T });
    const view = mount(<Pricing store={store} />);
    view.unmount(); // the flush waits for the read
    await microtasks();
    expect(d.writes).toHaveLength(0);
    d.resolveLoad();
    await microtasks();
    expect(d.writes).toHaveLength(0);
    expect(d.stored()).toBe(saved);
    expect(store.getState().intents.tip?.contributions.s).toBeDefined();
  });

  describe('server rendering', () => {
    const count = (s: ReturnType<IntentStore['getState']>) =>
      Object.keys(s.intents.tip?.contributions ?? {}).length;
    /** The three snapshot-based reads: the rendered state, usePrediction and useIntentSelector. */
    function Page({ store }: { store: IntentStore }) {
      const { state } = useIntent(store);
      const { p } = usePrediction(store, 'tip');
      const n = useIntentSelector(store, count);
      const tip = state.intents.tip!;
      return (
        <div>
          <span id="s">{(tip.alpha / (tip.alpha + tip.beta)).toFixed(2)}</span>
          <span id="p">{p.toFixed(2)}</span>
          <span id="n">{n}</span>
        </div>
      );
    }
    const stored = observe(createState(thin), { name: 's', at: T - 2 * DAY });
    const saved = serialize(stored);
    /** What the loaded state shows: the stored α/β as they are, and the prediction decayed to now. */
    const mean = (
      stored.intents.tip!.alpha /
      (stored.intents.tip!.alpha + stored.intents.tip!.beta)
    ).toFixed(2);
    const loaded = predict(stored, 'tip', T).p.toFixed(2);

    it('renders the fresh state on the server', () => {
      const html = renderToString(<Page store={createIntentStore(thin, { now: () => T })} />);
      expect(html).toContain('<span id="s">0.50</span>');
      expect(html).toContain('<span id="p">0.50</span>');
      expect(html).toContain('<span id="n">0</span>');
    });

    it('hydrates with the fresh state the server rendered, then shows the loaded one, whether the store loaded before hydration or loads on mount', async () => {
      const html = renderToString(<Page store={createIntentStore(thin, { now: () => T })} />);
      for (const loadFirst of [true, false]) {
        const { adapter } = fakeAdapter(saved);
        const store = createIntentStore(thin, { persist: adapter, now: () => T });
        if (loadFirst) await store.load(); // the documented cold start: before the first screen renders
        const view = hydrate(html, <Page store={store} />);
        await view.settle();
        expect(
          view.errors,
          loadFirst ? 'loaded before hydration' : 'loaded on mount',
        ).toStrictEqual([]);
        expect(view.text('#s')).toBe(mean);
        expect(view.text('#p')).toBe(loaded);
        expect(view.text('#n')).toBe('1');
        expect([mean, loaded]).not.toContain('0.50');
        view.unmount();
      }
    });
  });

  it('given a config, makes one store per component, loads it, and keeps it when the config changes', async () => {
    const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
    const { adapter } = fakeAdapter(saved);
    const stores: IntentStore[] = [];
    function Own({ config }: { config: typeof thin }) {
      const { store, state } = useIntent(config, { persist: adapter, now: () => T });
      if (!stores.includes(store)) stores.push(store);
      return <span id="n">{Object.keys(state.intents.tip?.contributions ?? {}).length}</span>;
    }
    const view = mount(<Own config={thin} />);
    await view.settle();
    expect(view.text('#n')).toBe('1');
    view.rerender(<Own config={{ ...thin }} />);
    expect(stores).toHaveLength(1); // the same store across renders and configs
  });

  it('the functions it returns keep their identity across renders and across changes to the state', () => {
    const store = createIntentStore(thin, { now: () => T });
    const seen: unknown[][] = [];
    function Identity() {
      const { track, reveal, endEpisode, shouldReveal, predict, explain, evaluate } =
        useIntent(store);
      const [, bump] = useState(0);
      seen.push([track, reveal, endEpisode, shouldReveal, predict, explain, evaluate]);
      return (
        <div>
          <button type="button" onClick={() => bump((n) => n + 1)}>
            bump
          </button>
          <button type="button" onClick={() => track('s')}>
            view
          </button>
        </div>
      );
    }
    const view = mount(<Identity />);
    view.click('bump');
    view.click('view');
    assertInvariants(store.getState());
    expect(seen).toHaveLength(3);
    expect(seen[1]).toStrictEqual(seen[0]);
    expect(seen[2]).toStrictEqual(seen[0]);
    for (const [i, fn] of (seen[0] ?? []).entries()) expect(seen[2]?.[i]).toBe(fn);
  });

  it('an effect that tracks and then checks shouldReveal, with both in its dependencies, runs once', async () => {
    const store = createIntentStore(thin, { now: () => T });
    let runs = 0;
    function TrackOnMount() {
      const { track, shouldReveal } = useIntent(store);
      useEffect(() => {
        runs++;
        track('o');
        shouldReveal('other');
      }, [track, shouldReveal]);
      return null;
    }
    const view = mount(<TrackOnMount />);
    await view.settle();
    assertInvariants(store.getState());
    expect(view.errors).toStrictEqual([]);
    expect(runs).toBe(1);
    expect(store.getState().intents.other?.contributions.o).toBeDefined();
  });

  it('IntentProvider shares a store with useIntentContext, which throws without one', () => {
    const store = createIntentStore(thin, { now: () => T });
    function Child() {
      const { track, state } = useIntentContext();
      return (
        <button type="button" onClick={() => track('s')}>
          {state.episode.intents.tip?.seen.length ?? 0}
        </button>
      );
    }
    const view = mount(
      <IntentProvider store={store}>
        <Child />
      </IntentProvider>,
    );
    view.click('0');
    expect(view.text('button')).toBe('1');
    expect(store.getState().episode.intents.tip?.seen).toStrictEqual(['s']);

    // act() rethrows an error thrown during render; React also reports it to the console and,
    // on 18, to the window, so both are quietened for this one mount.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const swallow = (event: Event) => event.preventDefault();
    window.addEventListener('error', swallow);
    try {
      expect(() => mount(<Child />)).toThrow('needs an <IntentProvider');
    } finally {
      window.removeEventListener('error', swallow);
      quiet.mockRestore();
    }
  });

  it('IntentProvider loads the store on mount, and useIntentStore reads it without subscribing', async () => {
    const saved = serialize(observe(createState(thin), { name: 's', at: T - 2 * DAY }));
    const { adapter } = fakeAdapter(saved);
    const store = createIntentStore(thin, { persist: adapter, now: () => T });
    const renders = { n: 0 };
    let seen: IntentStore | null = null;
    function Handler() {
      seen = useIntentStore();
      renders.n++;
      return (
        <button type="button" onClick={() => seen?.track('s')}>
          go
        </button>
      );
    }
    const view = mount(
      <IntentProvider store={store}>
        <Handler />
      </IntentProvider>,
    );
    await view.settle();
    expect(seen).toBe(store);
    expect(store.getState().intents.tip?.contributions.s).toBeDefined(); // loaded by the provider
    view.click('go');
    expect(store.getState().episode.intents.tip?.seen).toStrictEqual(['s']);
    expect(renders.n).toBe(1);

    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const swallow = (event: Event) => event.preventDefault();
    window.addEventListener('error', swallow);
    try {
      expect(() => mount(<Handler />)).toThrow('useIntentStore needs an <IntentProvider');
    } finally {
      window.removeEventListener('error', swallow);
      quiet.mockRestore();
    }
  });

  it('usePrediction re-renders only when its intent changes', () => {
    let t = T;
    const store = createIntentStore(thin, { now: () => t });
    const whole = { n: 0 };
    const one = { n: 0 };
    const view = mount(
      <>
        <Watcher store={store} renders={whole} />
        <Predicted store={store} renders={one} />
      </>,
    );
    expect([whole.n, one.n]).toStrictEqual([1, 1]);
    expect(view.text('#predicted')).toBe('0.50');

    t += MINUTE;
    act(() => {
      store.track('x'); // declared by no intent: extends the episode, nothing else
    });
    expect([whole.n, one.n]).toStrictEqual([2, 1]);

    act(() => {
      store.track('o'); // the other intent
    });
    expect([whole.n, one.n]).toStrictEqual([3, 1]);

    act(() => {
      store.track('s');
    });
    expect([whole.n, one.n]).toStrictEqual([4, 2]);
    expect(view.text('#predicted')).toBe('0.86');

    act(() => {
      store.markRevealed('tip');
    });
    expect(one.n).toBe(3);
  });

  it('usePrediction takes reveal options inline without looping', () => {
    const store = createIntentStore(thin, { now: () => T });
    function Exact() {
      const { p, lower } = usePrediction(store, 'tip', { z: 0 });
      return <span id="exact">{lower === p ? 'same' : 'differs'}</span>;
    }
    const view = mount(<Exact />);
    expect(view.text('#exact')).toBe('same');
    act(() => {
      store.track('s');
    });
    expect(view.text('#exact')).toBe('same');
  });

  it('usePrediction passes every reveal option on, as predict does', () => {
    const config = {
      intents: {
        tip: {
          prior: 0.5,
          priorStrength: 2,
          halfLife: DAY,
          signals: { s: 5 },
          outcome: 'done',
          saturate: false,
        },
      },
    };
    let t = T;
    const store = createIntentStore(config, { now: () => t });
    // A reveal, then the outcome a minute later: both cooldowns are running, the outcome's last.
    assertInvariants(store.track('s'));
    assertInvariants(store.markRevealed('tip'));
    t += MINUTE;
    assertInvariants(store.track('done'));
    t += MINUTE;

    // One case per option. The Record type stops this file compiling when the core gains a
    // reveal option with no case here. `changes` is false for `threshold` alone: it decides
    // `shouldReveal` and appears nowhere in a prediction.
    const cases: Record<keyof RevealOptions, { opts: RevealOptions; changes: boolean }> = {
      threshold: { opts: { threshold: 0.9 }, changes: false },
      z: { opts: { z: 0 }, changes: true },
      cooldown: { opts: { cooldown: 0 }, changes: true },
      outcomeCooldown: { opts: { outcomeCooldown: 0 }, changes: true },
      bound: { opts: { bound: 'exact' }, changes: true },
    };
    const plain = predict(store.getState(), 'tip', t);
    expect(plain.suppressedUntil).toBe(T + MINUTE + DAY);
    for (const [name, { opts, changes }] of Object.entries(cases)) {
      const seen: Prediction[] = [];
      function Probe() {
        seen.push(usePrediction(store, 'tip', opts));
        return null;
      }
      const view = mount(<Probe />);
      expect(seen.at(-1), name).toStrictEqual(predict(store.getState(), 'tip', t, opts));
      if (changes) expect(seen.at(-1), name).not.toStrictEqual(plain);
      view.unmount();
    }
    // The outcome's own cooldown switched off leaves the reveal's, which ends a minute earlier.
    function Outcome() {
      const { suppressedUntil } = usePrediction(store, 'tip', { outcomeCooldown: 0 });
      return <span id="until">{suppressedUntil}</span>;
    }
    expect(mount(<Outcome />).text('#until')).toBe(String(T + DAY));
  });

  it('useIntentSelector re-renders only when the selection changes, with an inline selector and comparison', () => {
    const store = createIntentStore(thin, { now: () => T });
    const renders = { n: 0 };
    function Seen() {
      const seen = useIntentSelector(
        store,
        (s) => ({ n: s.episode.intents.tip?.seen.length ?? 0 }),
        (a, b) => a.n === b.n,
      );
      renders.n++;
      return <span id="seen">{seen.n}</span>;
    }
    const view = mount(<Seen />);
    expect(renders.n).toBe(1);
    act(() => {
      store.track('x');
    });
    expect(renders.n).toBe(1);
    act(() => {
      store.track('s');
    });
    expect(renders.n).toBe(2);
    expect(view.text('#seen')).toBe('1');
  });
});

describe('flushOnBackground', () => {
  function fakeAppState() {
    const listeners = new Set<(status: string) => void>();
    return {
      appState: {
        addEventListener: (_type: 'change', listener: (status: string) => void) => {
          listeners.add(listener);
          return {
            remove: () => {
              listeners.delete(listener);
            },
          };
        },
      },
      emit: (status: string) => {
        for (const listener of listeners) listener(status);
      },
      size: () => listeners.size,
    };
  }

  it('flushes when the app leaves active, and the returned function removes the listener', async () => {
    const f = fakeAdapter();
    const store = createIntentStore(thin, { persist: f.adapter, now: () => T });
    await store.load();
    const app = fakeAppState();
    const stop = flushOnBackground(store, app.appState);
    store.track('s');
    app.emit('background');
    expect(f.writes).toHaveLength(1);
    store.track('o');
    app.emit('inactive');
    expect(f.writes).toHaveLength(2);
    stop();
    expect(app.size()).toBe(0);
    store.track('x');
    app.emit('background');
    expect(f.writes).toHaveLength(2);
  });

  it('retries a failed read when the app becomes active again', async () => {
    const d = deferredAdapter(serialize(createState(thin)));
    const store = createIntentStore(thin, { persist: d.adapter, now: () => T, onError: () => {} });
    const app = fakeAppState();
    flushOnBackground(store, app.appState);
    const first = store.load();
    d.rejectLoad(new Error('busy'));
    await first;
    expect(store.getStatus()).toBe('failed');
    app.emit('active');
    expect(d.reads()).toBe(2);
    d.resolveLoad();
    await microtasks();
    expect(store.getStatus()).toBe('loaded');
  });
});

describe('two tabs on one localStorage key', () => {
  afterEach(() => {
    localStorage.clear();
  });

  /**
   * One tab: its own store on the shared key, its own mounted component. Both tabs render into
   * one jsdom document here, so their elements share ids, and `text` reads by attribute: a
   * `#id` lookup inside one container can answer with the other tab's element.
   */
  async function openTab() {
    const store = createIntentStore(thin, {
      persist: localStorageAdapter('tabs'),
      now: () => T,
    });
    const view = mount(<Pricing store={store} />);
    await view.settle();
    const text = (id: string) => view.container.querySelector(`[id="${id}"]`)?.textContent ?? null;
    return { store, view, text };
  }

  it('a nudge shown in one tab is not shown again by the other, with no storage event delivered', async () => {
    const a = await openTab();
    const b = await openTab();
    a.view.click('view');
    expect(a.text('offer')).toBe('offer');
    expect(a.text('reveals')).toBe('1');
    // The other tab's click reads the key before it decides.
    b.view.click('view');
    expect(b.text('offer')).toBeNull();
    expect(b.text('reveals')).toBe('1');
    // Both clicks are in the stored history: nothing was written over.
    window.dispatchEvent(new Event('pagehide'));
    const stored = localStorage.getItem('tabs');
    expect(stored).toBe(serialize(b.store.getState()));
    // Two clicks of weight 5, one from each tab.
    expect(b.store.getState().intents.tip?.contributions.s?.alpha).toBeCloseTo(10, 6);
    assertInvariants(b.store.getState());
    a.view.unmount();
    b.view.unmount();
  });

  it('follows the storage event while mounted, and stops when unmounted', async () => {
    const a = await openTab();
    const b = await openTab();
    a.view.click('view');
    expect(b.text('reveals')).toBe('0');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'tabs', storageArea: localStorage }));
    });
    expect(b.text('reveals')).toBe('1');
    expect(b.text('p')).toBe(a.text('p'));

    b.view.unmount();
    const before = b.store.getState();
    a.store.track('s');
    void a.store.flush();
    window.dispatchEvent(new StorageEvent('storage', { key: 'tabs', storageArea: localStorage }));
    expect(b.store.getState()).toBe(before);
    a.view.unmount();
  });

  it('back in view, a tab shows what the others wrote while it could not hear them', async () => {
    const a = await openTab();
    const b = await openTab();
    a.view.click('view');
    expect(b.text('reveals')).toBe('0');
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    visible.mockRestore();
    expect(b.text('reveals')).toBe('1');
    a.view.unmount();
    b.view.unmount();
  });
});
