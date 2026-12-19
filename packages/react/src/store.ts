import {
  createState,
  deserialize,
  type EngineConfig,
  type EngineState,
  endEpisode as endEpisodeAt,
  episodeClosed,
  type IntentEvent,
  type Migrate,
  markRevealed as markRevealedAt,
  observe,
  type RevealOptions,
  serialize,
  settleState,
  shouldReveal,
} from 'oracular';
import { DEV } from './env';
import { type ClockStatus, storeClock } from './historyClock';
import type { PersistAdapter } from './persist';

/** Which step of persistence failed: the read, the parse of what was read, a write, or a clear. */
export type PersistPhase = 'load' | 'parse' | 'save' | 'clear';

/**
 * Where the store stands with its adapter. `memory`: no adapter. `idle`: nothing read yet.
 * `loading`: a read is in flight. `loaded`: the read settled (or the key was empty, or `clear`
 * ran) and the store writes. `failed`: the read or its parse failed; the store keeps working in
 * memory and writes nothing until a later `load` succeeds or `clear` runs (a failed read is
 * retried by the next save, data that failed to parse only by `load`). `disposed`: no further
 * reads or writes.
 */
export type StoreStatus = 'memory' | 'idle' | 'loading' | 'loaded' | 'failed' | 'disposed';

export interface IntentStoreOptions {
  /** Where the state is loaded from and saved to. Without it the store lives in memory. */
  persist?: PersistAdapter;
  /**
   * The clock that stamps events and reads. Default `Date.now`, read at each call; inject one in
   * tests. When given it is the clock, whatever `clock` says.
   */
  now?: () => number;
  /**
   * Which clock runs when `now` is not given. `'wall'`, the default: the device clock.
   * `'history'`: a monotonic timer anchored to the saved history, which a change of the device
   * date during a run does not move. On restore it accepts the absence the device clock shows
   * only inside `maxResumeGap` and otherwise holds at the saved history; a hold outlasts the
   * launch, because history then advances only by the time the app is open. See
   * {@link IntentStore.getClockStatus}.
   *
   * @deprecated The history clock goes away in a later minor, and this option with it: leave it
   * out for the device clock, or pass `now` for a time source you trust more.
   */
  clock?: 'wall' | 'history';
  /**
   * With `clock: 'history'`: the monotonic timer, in milliseconds. Default `performance.now`,
   * which does not advance during device sleep on every platform. A `TypeError` without
   * `clock: 'history'`.
   *
   * @deprecated Goes away with the history clock; see `clock`.
   */
  monotonicNow?: () => number;
  /**
   * With `clock: 'history'`: the largest device-clock gap accepted on restore, in milliseconds.
   * Default 30 days. A negative or larger gap is refused and time continues from the saved
   * history. A `TypeError` without `clock: 'history'`.
   *
   * @deprecated Goes away with the history clock; see `clock`.
   */
  maxResumeGap?: number;
  /** How long after a change the save runs, so a burst of events writes once. Default 250 ms. */
  saveDelay?: number;
  /**
   * Settle restored episodes and attribution at `now()` during load. Default false. It trusts the
   * clock it is given, and is skipped while a history clock is held. Changes use the normal
   * debounced save; load does not wait for that write.
   */
  settleOnLoad?: boolean;
  /**
   * Called when a read, the parse of what was read, a write or a clear fails; the store keeps
   * working from the state it has. A read, a write or a clear that keeps failing is one call, not
   * one per attempt: `'load'`, `'save'` and `'clear'` are each reported at their first failure
   * and again only after that phase has worked once, so a storage that stays blocked or full
   * does not report on every user action. `'parse'` is reported once per stored content that
   * cannot be parsed. Without the option, a development build warns through `console.warn` on
   * the same occasions; pass `() => {}` to silence that.
   */
  onError?: (error: unknown, phase: PersistPhase) => void;
  /** Passed to `deserialize` for state versions newer than the library reads. */
  migrate?: Migrate;
}

/**
 * One engine state with a clock, subscribers and persistence around it. Framework-free: the React
 * hook reads it through `useSyncExternalStore`, and a Vue composable or plain code can read it the
 * same way. Every read and write goes to the current state, never to a render-time copy.
 *
 * Persistence never writes before the first read has settled, so an early flush (React's
 * StrictMode, a component unmounting at once, the app backgrounding at cold start) cannot write a
 * fresh state over the stored history. On storage that other tabs write too, such as
 * `localStorageAdapter`'s, it reads the key again before each write and takes in what another tab
 * wrote, with its own unsaved operations on top, instead of writing over it. A server render
 * shows the fresh state; the hooks hydrate
 * with that same state and then switch to the loaded one, so a store loaded before hydration
 * does not disagree with the markup the server sent.
 */
export interface IntentStore {
  /** The config the store was created with, as validated by the engine. */
  readonly config: EngineConfig;
  /** The current state. The same object until something changes, so it works as a snapshot. */
  getState(): EngineState;
  /**
   * The fresh state the store was created with, the same object for the store's life: what a
   * server render shows, and what the hooks hydrate with before switching to the loaded state.
   */
  getInitialState(): EngineState;
  /** Where the store stands with its adapter; see {@link StoreStatus}. */
  getStatus(): StoreStatus;
  /**
   * Which clock the store runs on. `'wall'`: the device clock, the default. `'custom'`: `now` was
   * supplied. With `clock: 'history'`, `'steady'`: the monotonic timer, anchored to the device
   * clock (the resume gap was accepted, or nothing was stored); `'held'`: the gap was refused or
   * the timer is missing or failed, time continues from the saved history, and startup
   * settlement was skipped. The history clock is deprecated, and `'steady'` and `'held'` go
   * away with it.
   */
  getClockStatus(): ClockStatus;
  /**
   * Calls `listener` after every change; returns the unsubscribe function. While the store has a
   * listener it also follows the changes other tabs make to shared storage.
   */
  subscribe(listener: () => void): () => void;
  /** The store's clock. */
  now(): number;
  /** `observe` with the event stamped by the store's clock. */
  track(name: string, props?: Record<string, unknown>): EngineState;
  /**
   * `observe` with an event you stamped yourself. Its `name` and `at` are read when the call is
   * accepted, so a replay onto the loaded state sees the event as it was, whatever the caller does
   * with the object afterwards. `props`, which the engine checks and never reads, is kept as the
   * object it was.
   */
  observe(event: IntentEvent): EngineState;
  /**
   * `endEpisode` at `at`, default now. Call it where the session is over and the state is kept,
   * such as a sign-out with a key per user (one that forgets the user calls `clear` instead);
   * never on a background switch.
   */
  endEpisode(at?: number): EngineState;
  /** `markRevealed` at `at`, default now. */
  markRevealed(intent: string, at?: number): EngineState;
  /**
   * `shouldReveal` and `markRevealed` as one step against the current state, at the clock's now:
   * true when the reveal happened, false when the gate or a cooldown said no. Before the first
   * read has settled it decides on the state in memory, not on the stored history. On storage
   * shared with other tabs it reads the key first and writes the reveal at once, so two tabs do
   * not both reveal inside one cooldown.
   */
  reveal(intent: string, opts?: RevealOptions): boolean;
  /**
   * With settleOnLoad, restored state is settled after replay, before notifying subscribers.
   * Changes are saved through the normal debounce; loading does not wait for the write.
   * Reads the saved state through the adapter. Every caller gets the same promise while the read
   * is in flight, and a store that has loaded does not read again, unless its storage is shared
   * with other tabs (see {@link PersistAdapter.subscribe}): there a later `load` takes in what
   * they wrote since, synchronously. Operations made before the
   * read settles are applied to the state in memory at once and replayed onto the loaded state
   * afterwards, so events from the first screens are never lost. A read that throws is reported
   * as `onError(error, 'load')`, leaves the store working in memory, blocks writes, and is retried
   * by the next `load`, `flush` or save. Stored data that cannot be parsed is reported once as
   * `'parse'` and blocks writes the same way, but saves do not read it again, since the same
   * bytes would fail the same way: only `load` reads again, and reports only if the stored data
   * changed; `clear` is the explicit way to start over. Never rejects on its own; a subscriber
   * that throws when the loaded state is announced rejects it.
   */
  load(): Promise<void>;
  /**
   * Cancels the pending debounced save and writes now, if anything changed since the last write.
   * A flush before the first read has settled waits for the read, then writes only if the state
   * differs from what was read.
   */
  flush(): Promise<void>;
  /**
   * Starts over: a fresh state in memory, the stored one removed (an adapter without `remove` has
   * the fresh state written over it instead), and writes allowed again. For "forget me", a
   * sign-out or an account switch; also the way out after a failed read. A storage failure is
   * reported through `onError(error, 'clear')` and does not reject; a subscriber that throws when
   * the fresh state is announced does, once the removal has settled.
   */
  clear(): Promise<void>;
  /**
   * Stops persistence for good: cancels the pending save and ignores later reads and writes.
   * Resolves once no write is in flight, so `await store.dispose()` before wiping the storage
   * yourself is safe. It does not write first; call `flush` before it to keep the last state.
   * In-memory operations and subscriptions keep working.
   */
  dispose(): Promise<void>;
}

type Op = (s: EngineState) => EngineState;

/** Most operations kept for replay onto a state that is still loading; past it the oldest go. */
const MAX_QUEUE = 1000;

function warn(error: unknown, phase: PersistPhase): void {
  if (!DEV) return;
  console.warn(
    `@oracular/react: the ${phase} failed; the store keeps working from the state it has. Pass onError to handle it.`,
    error,
  );
}

/** The phases a store reports once per run of failures; see {@link IntentStoreOptions.onError}. */
type RunPhase = Exclude<PersistPhase, 'parse'>;

/**
 * Reports each run of read, write or clear failures once. The first failure of a phase reaches
 * `handler`; the ones that follow are dropped until that phase has worked again, and the next
 * failure after that is a new run. A storage that stays blocked or full fails on every user
 * action: that is one report, not one per click.
 *
 * `'parse'` passes straight through. The store already reports stored data it cannot parse once
 * per content and does not read the same bytes again, and different bytes are news.
 */
function oncePerRun(handler: (error: unknown, phase: PersistPhase) => void) {
  const failing = new Set<RunPhase>();
  return {
    failed(error: unknown, phase: PersistPhase): void {
      if (phase !== 'parse') {
        if (failing.has(phase)) return;
        failing.add(phase);
      }
      handler(error, phase);
    },
    recovered(phase: RunPhase): void {
      failing.delete(phase);
    },
  };
}

export function createIntentStore(
  config: EngineConfig,
  opts: IntentStoreOptions = {},
): IntentStore {
  const persist = opts.persist;
  const clock = storeClock(opts);
  const now = clock.now;
  const saveDelay = opts.saveDelay ?? 250;
  const report = oncePerRun(opts.onError ?? warn);
  const onError = report.failed;
  const initial = createState(config);
  let state = initial;
  /** What a fresh state serializes to. An empty key holds the same, so it counts as saved. */
  const freshJson = serialize(initial);
  const listeners = new Set<() => void>();
  let status: StoreStatus = persist === undefined ? 'memory' : 'idle';
  /** The read in flight, shared by everyone who waits for it. */
  let loading: Promise<void> | null = null;
  /**
   * Operations applied since creation, replayed in order onto the loaded state. Kept across a
   * failed read, dropped once a read succeeds or `clear` runs.
   */
  let queue: Op[] | null = persist === undefined ? null : [];
  let warnedQueue = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The last string written, so a save after a load or a no-op change writes nothing. */
  let lastSaved: string | null = null;
  /** Stored data that failed to parse: saves do not read it again, and a `load` that finds it unchanged reports nothing new. */
  let badJson: string | null = null;
  /** The write in flight: one at a time, so writes land in order. */
  let writing: Promise<void> | null = null;
  /** Bumped by `clear` and `dispose`; a read or write from an earlier generation is discarded. */
  let generation = 0;
  /**
   * The key is shared with other stores (other tabs) and can be read synchronously: the adapter
   * has `subscribe`, and no read of it has answered with a promise. `queue` then lives on after
   * the load, as the operations storage does not hold yet.
   */
  let shared = persist?.subscribe !== undefined;
  /** A read that answers later: the key cannot be checked inside a write, so it is not shared. */
  const later = (read: unknown): read is PromiseLike<unknown> => {
    if (typeof (read as { then?: unknown } | null)?.then !== 'function') return false;
    shared = false;
    if (status === 'loaded') queue = null;
    return true;
  };
  /** Stops the adapter's change notifications; set while the store has subscribers. */
  let unfollow: (() => void) | null = null;

  const parse = (json: string): EngineState =>
    deserialize(json, opts.migrate === undefined ? { config } : { config, migrate: opts.migrate });

  const notify = (): void => {
    let failure: { error: unknown } | null = null;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        if (failure === null) failure = { error };
      }
    }
    if (failure !== null) throw failure.error;
  };

  /**
   * Shared storage only: reads the key and, if another store wrote since this one last read or
   * wrote it, takes that state in with this store's unsaved operations replayed on top. Data it
   * cannot parse is reported as `'parse'` and blocks writes, as on a load. Does not notify.
   */
  const refresh = (): void => {
    if (persist === undefined || !shared || status !== 'loaded' || writing !== null) return;
    let held: string;
    try {
      const read = persist.load();
      if (later(read)) {
        // Only a store cleared before its first read gets here. The answer is not waited for.
        read.then(undefined, () => {});
        return;
      }
      // An empty key holds what a fresh state holds: another store cleared it.
      held = read ?? freshJson;
    } catch {
      // A storage that fails to read fails the write that follows too, which reports it.
      return;
    }
    if (held === lastSaved) return;
    let next: EngineState;
    try {
      next = parse(held);
    } catch (error) {
      status = 'failed';
      badJson = held;
      onError(error, 'parse');
      return;
    }
    for (const op of queue ?? []) next = op(next);
    lastSaved = held;
    state = next;
  };

  /** `refresh`, announced: for a change another store made that nothing here is about to write. */
  const follow = (): void => {
    const before = state;
    refresh();
    if (state !== before) notify();
  };

  const write = (): Promise<void> => {
    if (persist === undefined || status !== 'loaded') return Promise.resolve();
    let json = serialize(state);
    if (json === lastSaved) return writing ?? Promise.resolve();
    const gen = generation;
    if (writing !== null) {
      // One write at a time: after the current one lands, write whatever the state is by then.
      return writing.then(() => (gen === generation ? write() : undefined));
    }
    // What another store wrote comes in first, so this write lands on top of it, not over it.
    const before = state;
    refresh();
    if (status !== 'loaded') return Promise.resolve();
    if (state !== before) json = serialize(state);
    const written = json;
    // The operations this write holds; those made while it is in flight stay queued.
    const covered = queue?.length;
    const landed = (): void => {
      report.recovered('save');
      if (gen !== generation) return;
      lastSaved = written;
      queue?.splice(0, covered);
    };
    // Announced once the write has been handed over, so a subscriber that throws cannot skip it.
    const announce = (): Promise<void> => {
      try {
        if (state !== before) notify();
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    };
    let result: void | Promise<void>;
    try {
      result = persist.save(written);
    } catch (error) {
      onError(error, 'save');
      return announce();
    }
    if (result === undefined) {
      // A synchronous adapter has written: nothing to wait for.
      landed();
      return announce();
    }
    const done: Promise<void> = Promise.resolve(result)
      .then(landed, (error) => {
        onError(error, 'save');
      })
      .finally(() => {
        if (writing === done) writing = null;
      });
    writing = done;
    const told = announce();
    return done.then(() => told);
  };

  const save = (): Promise<void> => {
    if (persist === undefined || status === 'disposed') return Promise.resolve();
    if (status === 'loaded') return write();
    // Data that failed to parse fails the same way on every read: nothing is written until a
    // `load` finds it changed or `clear` runs.
    if (status === 'failed' && badJson !== null) return Promise.resolve();
    // Never before the first read has settled: wait for it (starting it if nothing did), then
    // write only if it succeeded.
    const gen = generation;
    return load().then(() => (gen === generation ? write() : undefined));
  };

  const schedule = (): void => {
    if (persist === undefined || status === 'disposed') return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, saveDelay);
  };

  const flush = (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return save();
  };

  const apply = (op: Op): EngineState => {
    const prev = state;
    const next = op(prev);
    // Before the read has settled, queued regardless of effect: an endEpisode that found nothing
    // open here may close the episode the saved state holds. After it (shared storage), only what
    // changed the state, which is also what schedules the write that empties the queue.
    if (queue !== null && (next !== prev || status !== 'loaded')) {
      if (queue.length >= MAX_QUEUE) {
        queue.shift();
        if (DEV && !warnedQueue) {
          warnedQueue = true;
          console.warn(
            `@oracular/react: more than ${MAX_QUEUE} operations the stored state does not hold yet; the oldest will not be replayed onto it`,
          );
        }
      }
      queue.push(op);
    }
    if (next === prev) return next;
    state = next;
    // Persistence first, so a subscriber that throws cannot skip the save.
    if (episodeClosed(prev, next)) void flush();
    else schedule();
    notify();
    return next;
  };

  const load = (): Promise<void> => {
    if (status === 'loaded') {
      // Shared storage: a load on a store that has loaded takes in what the others wrote since.
      try {
        follow();
      } catch (error) {
        return Promise.reject(error);
      }
    }
    if (persist === undefined || status === 'loaded' || status === 'disposed') {
      return Promise.resolve();
    }
    if (loading !== null) return loading;
    const gen = generation;
    status = 'loading';
    const attempt = (async (): Promise<void> => {
      let json: string | null | undefined;
      try {
        const read = persist.load();
        later(read);
        json = await read;
      } catch (error) {
        if (gen === generation) status = 'failed';
        onError(error, 'load');
        return;
      }
      report.recovered('load');
      if (gen !== generation) return;
      if (json === null || json === undefined) {
        // Nothing stored (an adapter written in JavaScript may say `undefined`): the state in
        // memory is the truth. An empty key holds what a fresh state holds, so a flush with
        // nothing tracked writes nothing; the first change writes.
        status = 'loaded';
        if (!shared) queue = null;
        badJson = null;
        lastSaved = freshJson;
        return;
      }
      if (json === badJson) {
        // The same bytes that failed to parse before: nothing new to report.
        status = 'failed';
        return;
      }
      let next: EngineState;
      try {
        next = parse(json);
      } catch (error) {
        status = 'failed';
        badJson = json;
        onError(error, 'parse');
        return;
      }
      badJson = null;
      clock.restore(next);
      for (const op of queue ?? []) next = op(next);
      if (opts.settleOnLoad) {
        const at = now();
        if (clock.status() !== 'held') next = settleState(next, at);
      }
      state = next;
      status = 'loaded';
      // On shared storage the replayed operations stay queued until the write below lands: a
      // state another store writes first is taken in with them on top.
      if (!shared) queue = null;
      // Storage holds `json`, and the state is that plus what was replayed and settled.
      lastSaved = json;
      if (serialize(next) !== json) schedule();
      notify();
    })();
    const done: Promise<void> = attempt.finally(() => {
      if (loading === done) loading = null;
    });
    loading = done;
    return done;
  };

  const clear = (): Promise<void> => {
    if (status === 'disposed') return Promise.resolve();
    generation++;
    const gen = generation;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const fresh = createState(config);
    state = fresh;
    queue = shared ? [] : null;
    lastSaved = null;
    badJson = null;
    status = 'loaded';
    let result: Promise<void> = Promise.resolve();
    if (persist !== undefined) {
      const adapter = persist;
      // After the write in flight, so nothing lands on the key after it was removed.
      const done: Promise<void> = (writing ?? Promise.resolve())
        .then(async () => {
          if (gen !== generation) return;
          try {
            if (adapter.remove !== undefined) {
              await adapter.remove();
              // The key is empty, which holds what the fresh state holds.
              if (gen === generation) lastSaved = freshJson;
            } else {
              const json = serialize(fresh);
              await adapter.save(json);
              if (gen === generation) lastSaved = json;
            }
            report.recovered('clear');
          } catch (error) {
            onError(error, 'clear');
          }
        })
        .finally(() => {
          if (writing === done) writing = null;
        });
      writing = done;
      result = done;
    }
    // Announced once the removal has been handed over, so a subscriber that throws cannot skip
    // it. Its error rejects the promise, as it does for `load`, once the removal has settled.
    let failure: { error: unknown } | null = null;
    try {
      notify();
    } catch (error) {
      failure = { error };
    }
    if (failure === null) return result;
    const { error } = failure;
    return result.then(() => {
      throw error;
    });
  };

  const dispose = (): Promise<void> => {
    if (status !== 'disposed') {
      generation++;
      status = 'disposed';
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      queue = null;
      unfollow?.();
      unfollow = null;
    }
    return writing ?? Promise.resolve();
  };

  const mark = (intent: string, at: () => number): EngineState => {
    const next = apply((s) => markRevealedAt(s, intent, at()));
    // Shared storage: written at once, so a reveal another store decides on a moment later sees it.
    if (shared) void flush();
    return next;
  };

  const store: IntentStore = {
    config: state.config,
    getState: () => state,
    getInitialState: () => initial,
    getStatus: () => status,
    getClockStatus: clock.status,
    subscribe: (listener) => {
      listeners.add(listener);
      // Changes other stores make to the key are followed for as long as someone listens here.
      if (unfollow === null && status !== 'disposed')
        unfollow = persist?.subscribe?.(follow) ?? null;
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unfollow?.();
          unfollow = null;
        }
      };
    },
    now,
    track: (name, props) => {
      const at = clock.capture();
      return apply((s) =>
        observe(s, props === undefined ? { name, at: at() } : { name, at: at(), props }),
      );
    },
    observe: (event) => {
      // Copied when accepted: the replay onto the loaded state must see the event as it was, not
      // as the caller's object is by then. `props` goes along by reference: the engine checks its
      // shape and reads nothing from it. Anything but a plain object goes through as it is, so
      // the engine's own TypeError names what is wrong with it.
      const copy: IntentEvent =
        event !== null && typeof event === 'object' && !Array.isArray(event)
          ? {
              name: event.name,
              at: event.at,
              ...(event.props === undefined ? {} : { props: event.props }),
            }
          : event;
      return apply((s) => observe(s, copy));
    },
    endEpisode: (at) => {
      const stamp = at === undefined ? clock.capture() : () => at;
      return apply((s) => endEpisodeAt(s, stamp()));
    },
    markRevealed: (intent, at) => mark(intent, at === undefined ? clock.capture() : () => at),
    reveal: (intent, revealOpts) => {
      // Shared storage: decided on what the key holds now, so a reveal another store just made
      // counts here before its change notification has arrived.
      follow();
      const at = clock.capture();
      if (!shouldReveal(state, intent, at(), revealOpts)) return false;
      mark(intent, at);
      return true;
    },
    load,
    flush,
    clear,
    dispose,
  };
  return store;
}
