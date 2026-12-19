# Using with frameworks

oracular ships one binding, [`@oracular/react`](#react). The Vue, React Native and Node sections are **userland examples** of the same lifecycle, to adapt rather than copy. Each one shows the full loop, because the loop is where mistakes happen:

1. **Load** with `deserialize(saved, { config })`, falling back to `createState(config)`. Passing the current config is what makes new weights apply and removed signals disappear; loading without it restores the old snapshot and runs your old weights.
2. **Observe** events with a timestamp.
3. **Persist** every time the state changes.
4. **Let episodes end.** Set `episodeTimeout` and let idle gaps close episodes; call `endEpisode` only where the app knows the session is over, which in practice is a sign-out that keeps the state for the user's return (one that forgets the user discards the state instead: [One state per user](/guide/persistence#one-state-per-user)). Do **not** end an episode on `pagehide`, `visibilitychange` or the app going to the background: a short switch away is not a session boundary, and ending it there gives the signals seen so far a miss and leaves the outcome a minute later with nothing to credit. Flush the pending save on those events instead.
5. **Reveal** when `shouldReveal` is true, then `markRevealed`.

The config is shared by all examples:

```ts
// intent-config.ts
import type { EngineConfig } from 'oracular';

export const config: EngineConfig = {
  episodeTimeout: 30 * 60 * 1000,
  intents: {
    upgrade: {
      prior: 0.05, priorStrength: 10, halfLife: 7 * 24 * 60 * 60 * 1000,
      signals: { 'pricing.viewed': 3, 'limit.hit': 2, 'export.clicked': 1 },
      outcome: 'upgrade.completed',
    },
  },
};
```

## React

Install the binding next to the engine:

```sh
npm install oracular @oracular/react
```

`createIntentStore` holds one engine state with a clock, subscribers and persistence; `useIntent` binds a component to it through `useSyncExternalStore`. Reads go to the store's current state, not to a render-time copy, so `track` followed by `reveal` in the same click sees the event.

```tsx
import { createIntentStore, localStorageAdapter, useIntent, usePrediction } from '@oracular/react';
import { config } from './intent-config';

// Once, for the app: persisted in localStorage, loaded on first mount.
export const store = createIntentStore(config, { persist: localStorageAdapter() });

export function Pricing() {
  const { track, reveal } = useIntent(store); // for handlers
  const { p } = usePrediction(store, 'upgrade'); // for what is rendered
  return (
    <button onClick={() => { track('pricing.viewed'); if (reveal('upgrade')) openOffer(); }}>
      See plans ({p.toFixed(2)})
    </button>
  );
}
```

The hook returns `state` (the rendered snapshot), `track`, `shouldReveal`, `reveal` (check and mark in one step), `predict`, `explain`, `evaluate`, `endEpisode` and the `store`. The functions keep their identity across renders, so a memo that should follow the state depends on `state`, not on them. On mount it loads the persisted state; it flushes the pending save when the page becomes hidden, on `pagehide` and on unmount, and never ends an episode on those events. `IntentProvider` and `useIntentContext()` share one store through context, and the provider runs the same lifecycle; `useIntent(config, options)` gives a single component a store of its own, created on the first render and kept whatever config later renders pass. The clock is injectable (`now` in the options), so tests stay deterministic; a store with `persist` writes 250 ms after a change, so `await store.dispose()` at the end of each test, or the write lands in the next one. A runnable version of this page, with the inspector in a side panel, is [`examples/react-vite`](https://github.com/Yuribenjamin/oracular/tree/main/examples/react-vite) in the repository.

**Render from snapshots, call the functions in handlers.** `state`, `usePrediction` and `useIntentSelector` are snapshots and follow every change. `predict`, `explain`, `evaluate` and `shouldReveal` from the hook read the store when called, which is what a click handler or an effect wants. Called while rendering, they depend on a memo you do not write: the [React Compiler](https://react.dev/learn/react-compiler) caches `{predict('upgrade').p.toFixed(2)}` on the identity of `predict`, which never changes, and the button keeps showing the first value while the store moves on. Run with React 19.1 and compiler 1.0: the hook's `predict()` in JSX stayed at its first value, while `usePrediction`, `useIntentSelector` and the core's `predict(state, intent, store.now())` on the rendered `state` followed every event. The identity is stable on purpose: an effect that tracks an event and then checks `shouldReveal`, with both in its dependencies, runs once. With functions that changed on every event it would feed itself; tried, it ran 54 times, tracked 54 events and React stopped it with "Maximum update depth exceeded".

**Outside React** the store has `track`, `observe`, `reveal`, `markRevealed`, `endEpisode`, `getState`, `now` and the persistence methods, and no `predict`, `explain`, `evaluate` or `shouldReveal`: call the core's on its state, `predict(store.getState(), 'upgrade', store.now())`.

**What the store does with persistence.** It never writes before the stored state has been read, so an early flush (StrictMode's double effect, a component unmounting at once, a slow first read) cannot put a fresh state over the history: a flush during the read waits for it, and everything tracked meanwhile, even before `load()` was called, is replayed onto the loaded state stamped at the time it happened, and an event given to `store.observe` is replayed as it was when called, whatever the caller does with the object afterwards. Saves are debounced (`saveDelay`, 250 ms), skipped when nothing changed, written at once when an episode closes, and run one at a time. A read that fails is reported through `onError(error, 'load')`; the store keeps working in memory, writes nothing until a later read succeeds, and the next save, `flush()` or `load()` retries. Stored data that cannot be parsed is reported once as `'parse'` and blocks writes the same way, but saves do not read it again, since the same bytes would fail the same way: `load()` reads again and reports only if the stored data changed, and `clear()` starts over, which is the usual handling (`onError: (error, phase) => { if (phase === 'parse') void store.clear(); }`). The other phases are `'save'` and `'clear'`. A read, a write or a clear that keeps failing is reported at its first failure and again only after that phase has worked once, so a storage that stays blocked or full is one call to `onError`, not one per user action. Without `onError`, a development build warns on the same occasions in the console. `store.getStatus()` reports `memory`, `idle`, `loading`, `loaded`, `failed` or `disposed`. With `localStorageAdapter` the key is shared between tabs, and the store keeps them together: it reads the key again before each write and each `reveal`, takes in what another tab wrote with its own unsaved operations replayed on top, and follows the `storage` event while a component is mounted, so no tab writes over another and a nudge shown in one is not shown again by the next. Before the read settles, `reveal` decides on the state in memory, not on the stored history; where a nudge on the first screen must respect a stored cooldown, `await store.load()` before that screen renders.

**Server rendering.** The server renders the fresh state: it has no storage, and effects do not run there. The hooks hydrate with that same fresh state (`store.getInitialState()`, the state the store was created with) and then show the loaded one, so `await store.load()` before hydration is safe for `state`, `usePrediction` and `useIntentSelector`, which render from their snapshot. The functions the hook returns, `predict`, `explain`, `evaluate` and `shouldReveal`, read the state as it is now, which may already be the loaded one: in a tree the server rendered, keep them in handlers and render from `state` or `usePrediction`.

**Sign-out.** There are two kinds, and they call different things. To **forget the user** (one storage key for whoever signs in on this browser), `await store.clear()`: a fresh state, the stored key removed, writes allowed again. There is nothing to end first, the state is gone. To **keep the state for the user's return**, give each user a key of their own, `createIntentStore(config, { persist: localStorageAdapter(`oracular:${userId}`) })` at sign-in, and at sign-out `store.endEpisode()`, `await store.flush()` and `await store.dispose()`: the session is over, so the signals that did not lead to the outcome get their miss, the state is saved, and the store writes nothing more. To wipe the storage yourself, `await store.dispose()` first, which cancels the pending save and stops further writes, resolving once nothing is in flight; `flush()` before it if the last state should be kept.

Do it **wherever a session ends**, not only in the sign-out button: an expired session, a 401 that sends the user to the login page, a forced sign-out. And do it in every tab. `clear()` in one tab does not stop another that is still open: that tab takes in the removal and starts from a fresh state, but it writes the key again at its next event, and what it leaves there is where the next person to sign in starts. [One state per user](/guide/persistence#one-state-per-user) has the choice in full.

**Rendering less.** `useIntent` re-renders on every change, including events no intent declares, because every event extends the episode. `usePrediction(store, intent, opts?)` re-renders only when that intent's state changes, `useIntentSelector(store, selector, isEqual?)` only when its selection does, and `useIntentStore()` returns the provider's store without subscribing:

```tsx
function Badge() {
  const store = useIntentStore(); // from the nearest IntentProvider, no subscription
  const { p, suppressedUntil } = usePrediction(store, 'upgrade');
  return <span>{suppressedUntil === null ? p.toFixed(2) : 'later'}</span>;
}
```

A prediction is as of the last change or render: a cooldown ending on its own does not re-render, so schedule a check on `suppressedUntil` where the screen must react to it.

::: details Without the package
The same loop over `useState`, persisting to `localStorage` on every change. It is what the package replaces: reads here see the state of the last render, so a `track` followed by a `reveal` in the same handler misses the event.

```tsx
import { useCallback, useEffect, useState } from 'react';
import {
  createState, deserialize, markRevealed, observe, serialize, shouldReveal,
  type EngineState,
} from 'oracular';
import { config } from './intent-config';

const KEY = 'oracular';

function load(): EngineState {
  try {
    const saved = localStorage.getItem(KEY);
    return saved ? deserialize(saved, { config }) : createState(config);
  } catch {
    return createState(config); // corrupt or incompatible: start fresh
  }
}

export function useIntent() {
  const [state, setState] = useState<EngineState>(load);

  useEffect(() => {
    localStorage.setItem(KEY, serialize(state));
  }, [state]);

  const track = useCallback((name: string) => {
    setState((s) => observe(s, { name, at: Date.now() }));
  }, []);

  const reveal = useCallback((intent: string): boolean => {
    const now = Date.now();
    if (!shouldReveal(state, intent, now)) return false;
    setState((s) => markRevealed(s, intent, now));
    return true;
  }, [state]);

  return { state, track, reveal };
}

// In a component:
// const { track, reveal } = useIntent();
// <button onClick={() => { track('pricing.viewed'); if (reveal('upgrade')) openOffer(); }}>
```
:::

## Vue

A composable with a `shallowRef` (the state is immutable, so deep reactivity is wasted) and a `watch` that persists.

```ts
import { onMounted, shallowRef, watch } from 'vue';
import {
  createState, deserialize, endEpisode, markRevealed, observe, serialize, shouldReveal,
  type EngineState,
} from 'oracular';
import { config } from './intent-config';

const KEY = 'oracular';

export function useIntent() {
  const state = shallowRef<EngineState>(createState(config));

  onMounted(() => {
    const saved = localStorage.getItem(KEY);
    if (saved) {
      try { state.value = deserialize(saved, { config }); } catch { /* keep the fresh state */ }
    }
  });

  watch(state, (s) => localStorage.setItem(KEY, serialize(s)));

  // For sign-out. Not for `pagehide` or a hidden tab: `episodeTimeout` closes idle sessions.
  function end() {
    state.value = endEpisode(state.value, Date.now());
  }
  function track(name: string) {
    state.value = observe(state.value, { name, at: Date.now() });
  }
  function reveal(intent: string): boolean {
    const now = Date.now();
    if (!shouldReveal(state.value, intent, now)) return false;
    state.value = markRevealed(state.value, intent, now);
    return true;
  }

  return { state, track, reveal, end };
}
```

## React Native

Three things differ from the web version, and all three come from a real integration:

- **Do not end the episode on backgrounding.** A twenty-second app switch would split a session: the signals seen so far would get a miss, and the outcome a minute later would have nothing to credit. Set `episodeTimeout` (30 minutes here) and let idle gaps close episodes; on background, only flush the pending save.
- **Queue events that arrive before the saved state has loaded.** `AsyncStorage` is asynchronous, and your first screens emit events immediately. Events observed before the load resolves are queued and applied once it has.
- **Debounce the save.** Serialize on every change but write a couple of seconds later, and flush at once when the app leaves the foreground.

The engine itself is plain ES2020 with no globals, so it runs unchanged on Hermes and through Metro, including Expo (verified with Expo SDK 54 and 57; SDK 54 on an Android emulator and a physical Android phone). No polyfills, no native module.

- **Hold `observe` until the clock is trusted.** A device that boots in 1970 and syncs its clock later makes one monotone jump that the engine cannot tell from a long absence ([Decay → Clocks](/guide/concepts/decay#clocks)): the evidence decays away and the session closes. Queue events while the clock is implausible and release them once it is, the way the load queue below holds them; events the device stamped in 1970 are better dropped than replayed:

  ```ts
  const CLOCK_SANE_AFTER = Date.UTC(2024, 0, 1); // any date after the build is proof enough
  const clockTrusted = () => Date.now() > CLOCK_SANE_AFTER; // or your own time-sync signal

  function track(name: string) {
    if (!clockTrusted()) return; // or queue { name } and stamp it when the clock syncs
    commit(observe(stateRef.current!, { name, at: Date.now() }));
  }
  ```

With `@oracular/react` all three come built in: `createIntentStore(config, { persist: asyncStorageAdapter('oracular', AsyncStorage) })` (or `mmkvAdapter(key, mmkv)`), `useIntent(store)` in screens, and `flushOnBackground(store, AppState)` once, with React Native's `AppState`, since `pagehide` and `visibilitychange` do not exist there and the hook alone would only flush on unmount. The store replays events tracked before the read settled onto the loaded state, never writes before that read, debounces saves, and never ends an episode on its own; the helper flushes when the app leaves `active` and retries a failed read when it returns. On a cold start, `await store.load()` before hiding the splash screen if the first screen reveals a nudge: until the read settles, `reveal` decides on the state in memory.

Two things to know when the app is more than one bundle target:

- **A web target needs `localStorageAdapter`.** AsyncStorage on the web sits on `localStorage`, which every tab shares, but `asyncStorageAdapter` reads through a promise and so cannot be treated as shared: two tabs each write what they hold, and the last one wins. With three events tracked in one store and one in a second, the key ended up with one of the four. Pick the adapter by platform: `Platform.OS === 'web' ? localStorageAdapter('oracular') : asyncStorageAdapter('oracular', AsyncStorage)`.
- **One build on iOS and Android.** Metro picks a build per statement, the ESM one for `import` and the CommonJS one for `require`, and an app that wrote both would bundle both: two copies, and for `@oracular/react` two contexts, a provider from one invisible to the hooks of the other. Since `oracular` 1.0.0 and `@oracular/react` 0.6.0 both packages carry a `react-native` export condition that sends every statement to the CommonJS build: for Metro on iOS and Android, for Jest's React Native environment and for TypeScript under Expo's tsconfig. A web target built by Metro does not assert that condition, so use `import` throughout there.

The same loop by hand:

```tsx
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  createState, deserialize, type EngineState, type IntentEvent, markRevealed, observe,
  serialize, shouldReveal,
} from 'oracular';
import { config } from './intent-config'; // must set episodeTimeout, e.g. 30 * 60 * 1000

const KEY = 'oracular';
const SAVE_DELAY = 2_000;

export function useIntent() {
  const [, rerender] = useState(0);
  const stateRef = useRef<EngineState | null>(null); // source of truth; React re-renders from it
  const queue = useRef<IntentEvent[]>([]); // events seen before the load resolved
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (stateRef.current) void AsyncStorage.setItem(KEY, serialize(stateRef.current));
  }, []);

  const commit = useCallback((next: EngineState) => {
    stateRef.current = next;
    rerender((n) => n + 1);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY); // debounced save
  }, [flush]);

  // Load with the config the app ships now, then drain the pre-load queue.
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(KEY).then((saved) => {
      if (cancelled) return;
      let s: EngineState;
      try {
        s = saved ? deserialize(saved, { config }) : createState(config);
      } catch {
        s = createState(config); // corrupt or incompatible: start fresh
      }
      for (const event of queue.current) s = observe(s, event);
      queue.current = [];
      commit(s);
    });
    return () => {
      cancelled = true;
    };
  }, [commit]);

  // Background: flush the save. Do not endEpisode here; episodeTimeout closes idle sessions.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') flush();
    });
    return () => sub.remove();
  }, [flush]);

  const track = useCallback(
    (name: string) => {
      const event: IntentEvent = { name, at: Date.now() };
      if (!stateRef.current) {
        queue.current.push(event);
        return;
      }
      commit(observe(stateRef.current, event));
    },
    [commit],
  );

  const reveal = useCallback(
    (intent: string): boolean => {
      const s = stateRef.current;
      const now = Date.now();
      if (!s || !shouldReveal(s, intent, now)) return false;
      commit(markRevealed(s, intent, now));
      return true;
    },
    [commit],
  );

  return { ready: stateRef.current !== null, track, reveal };
}
```

The outcome is an ordinary event: `track('ride.started')` with the name you put in `outcome`.

### Trials on real devices

A dev-only panel (a debug screen that prints `explain` output) does not exist in standalone builds, and a trial on a real device is exactly where you want to see what the engine learned. Plan for an in-app export: a hidden gesture or settings row that opens the system Share sheet with `serialize(state)` and your own decision log (each `shouldReveal` that fired, when, and what you showed). That is enough to reproduce the user's state on a laptop with `deserialize` and read it with `explain` or the [Playground](/playground). On Android, `adb` access to the app's storage (`AsyncStorage` lives under the app's data directory) is the alternative when you can attach the device.

## Node

On a server, the "device" is the per-user record in your own store, and the clock is whatever timestamp the client sent. The library still does no I/O; you load, call, and save around it.

```ts
import {
  createState, deserialize, endEpisode, markRevealed, observe, serialize, shouldReveal,
  type EngineState,
} from 'oracular';
import { config } from './intent-config';
import { kv } from './your-kv-store'; // get(key): Promise<string | null>, set(key, value): Promise<void>

async function load(userId: string): Promise<EngineState> {
  const saved = await kv.get(`oracular:${userId}`);
  try {
    return saved ? deserialize(saved, { config }) : createState(config);
  } catch {
    return createState(config);
  }
}

async function save(userId: string, state: EngineState): Promise<void> {
  await kv.set(`oracular:${userId}`, serialize(state));
}

export async function handleEvent(userId: string, name: string, at: number): Promise<{ reveal: boolean }> {
  let state = await load(userId);
  state = observe(state, { name, at });
  const reveal = shouldReveal(state, 'upgrade', at);
  if (reveal) state = markRevealed(state, 'upgrade', at);
  await save(userId, state);
  return { reveal };
}

export async function handleSessionEnd(userId: string, at: number): Promise<void> {
  await save(userId, endEpisode(await load(userId), at));
}
```

Run the per-user sequence under a lock or a single writer; `observe` is pure, so two concurrent loads that both save would lose one update.

## Shipped wrappers

[`@oracular/react`](https://www.npmjs.com/package/@oracular/react) is the React binding, versioned on its own. A Vue composable will follow the same store (`createIntentStore` is framework-free); until then the Vue snippet above is the recommended shape.
