# @oracular/react

React bindings for [oracular](https://github.com/Yuribenjamin/oracular), the on-device intent engine: a framework-free store, the `useIntent` hook, a provider, selector hooks, and persistence adapters for `localStorage`, AsyncStorage and MMKV. Nothing leaves the device.

```sh
npm install oracular @oracular/react
```

```tsx
import { createIntentStore, localStorageAdapter, useIntent } from '@oracular/react';
import { presets } from 'oracular/presets';

const store = createIntentStore(
  { episodeTimeout: 30 * 60 * 1000, intents: { upgrade: presets.upgrade } },
  { persist: localStorageAdapter() },
);

function Pricing() {
  const { track, reveal } = useIntent(store);
  return (
    <button onClick={() => { track('pricing.viewed'); if (reveal('upgrade')) openOffer(); }}>
      See plans
    </button>
  );
}
```

`useIntent` returns `state` (the rendered snapshot), `track`, `shouldReveal`, `reveal` (check and mark in one step), `predict`, `explain`, `evaluate`, `endEpisode` and the `store`. Reads go to the store's current state, so `track` followed by `reveal` in the same click sees the event. The functions keep their identity across renders, so a memo that should follow the state depends on `state`, not on them. For the same reason, call `predict`, `explain`, `evaluate` and `shouldReveal` in handlers and effects, and render from `state`, `usePrediction` or `useIntentSelector`: the React Compiler caches a call made while rendering on the function's identity, which never changes, so `{predict('upgrade').p}` in JSX keeps showing its first value (seen with React 19.1 and compiler 1.0; the three snapshots follow every change with the compiler on). `useIntent(config, options)` gives one component a store of its own, created on the first render and kept whatever config later renders pass; `IntentProvider` and `useIntentContext()` share a store through context.

On mount the hook loads the persisted state and flushes the pending save on `pagehide`, when the page becomes hidden, and on unmount. It never ends an episode on those events: a short switch away is not a session boundary, and ending the episode there would give the signals seen so far a miss and leave the outcome a minute later with nothing to credit. Set `episodeTimeout` in the config and idle gaps close episodes on their own; call `endEpisode` yourself only where the app knows the session is over, which in practice is a sign-out that keeps the state for the user's return (see Sign-out below).

**Persistence rules.** The store never writes before the stored state has been read: a flush during the read waits for it, and anything tracked meanwhile is replayed onto the loaded state, stamped at the time it happened, and an event given to `observe` is replayed as it was when called, whatever the caller does with the object afterwards. A read that fails is reported through `onError(error, 'load')`, leaves the store working in memory, blocks writes so the stored history is never overwritten, and is retried by the next save, `flush()`, `load()` or return to the foreground. Stored data that cannot be parsed is reported once as `'parse'` and blocks writes the same way, but saves do not read it again, since the same bytes would fail the same way: `load()` reads again and reports only if the stored data changed, and `clear()` starts over, which is the usual handling: `onError: (error, phase) => { if (phase === 'parse') void store.clear(); }`. The other phases are `'save'` and `'clear'`. A read, a write or a clear that keeps failing is reported at its first failure and again only after that phase has worked once, so a storage that stays blocked or full is one call to `onError`, not one per user action. Without `onError`, a development build warns on the same occasions in the console. Saves are debounced (`saveDelay`, 250 ms), skipped when nothing changed, written at once when an episode closes, and run one at a time. `store.getStatus()` says where it stands.

**More than one tab.** `localStorage` is shared by every tab on the origin, and with `localStorageAdapter` the store treats it so. Before each write it reads the key again; if another tab wrote since, it takes that state in, replays its own unsaved operations on top, and writes the result, so a tab never writes over what another recorded. That happens inside the call, the `pagehide` flush included. While something is subscribed to the store, a mounted hook for one, it follows the browser's `storage` event, so what another tab saved shows here; a tab that comes back into view reads once more. `reveal` reads the key before it decides and writes the reveal at once, so two tabs do not both show a nudge inside one cooldown.

What it cannot do: `localStorage` has no compare-and-write, so two tabs that write in the same instant can still lose the last events of one. During a deploy, a tab on the old code and a tab on the new each save the state under their own config, so what only one of them declares (a new intent, a removed signal) is dropped when the other saves. And two stores on one key in the *same* page do not hear each other, since the browser sends `storage` events to other documents only: they still merge on write, but share one store instead, through `IntentProvider`. `asyncStorageAdapter` and `mmkvAdapter` are not shared and nothing changes for them. A custom adapter opts in with `subscribe(changed)` next to a synchronous `load`.

**Clock.** The store stamps events and reads with the device clock, `Date.now`, read at each call. Time away counts as it passed, whether the app was closed, in the background, or the device asleep: evidence decays, cooldowns end, and `episodeTimeout` closes a session across launches. The device clock is trusted as it is. A step backwards is absorbed by the engine's own clock rule (the stamp counts now and is held; a second one in a row confirms the correction); a single jump far forward cannot be told from a long absence. Pass `now` for a clock of your own: a server-synced time, or a test's. `store.getClockStatus()` returns `'wall'`, or `'custom'` when `now` was supplied.

Operations made while the stored state is loading are stamped at the time they were made. Caller-stamped `observe` events and explicit `endEpisode`/`markRevealed` times are left as supplied; use `store.now()` for timestamps that should share the store's clock.

**Startup settlement is optional.** Pass `settleOnLoad: true` to settle expired sessions and attribution and decay stored counts at `store.now()`, after queued operations are replayed. Changes are saved through the normal debounce, so `load()` does not wait for that write. Without the option, a load followed by a flush writes nothing if the restored state is unchanged. Normal prediction reads already calculate evidence decay; explicit settlement additionally updates the saved counters and episode view.

```ts
const store = createIntentStore(config, {
  persist: asyncStorageAdapter('intent', AsyncStorage), // or localStorageAdapter / mmkvAdapter
  settleOnLoad: true,
});
await store.load();
```

**History clock, deprecated.** `clock: 'history'`, with `monotonicNow` and `maxResumeGap`, is deprecated since 0.5.0 and goes away in a later minor. Nothing replaces it: the default clock is the device clock, and `now` takes a time source you trust more, a server-synced one for instance. Until then it works as before. `clock: 'history'` replaces the device clock with a monotonic timer (`performance.now()`, or `monotonicNow` in milliseconds on a native runtime) anchored to the saved history, so a change of the device date or timezone during a run does not move it. At restoration it estimates the absence from the device clock sampled when the store was created. A nonnegative gap up to `maxResumeGap` (30 days in milliseconds by default) is accepted, and `getClockStatus()` returns `'steady'`. A backwards, non-finite, or larger gap is refused: time starts at the latest saved clock/evidence/learning/pending-close anchor, the timer advances from there, startup settlement is skipped, and the status is `'held'`. Store-stamped operations queued during loading keep their elapsed spacing when history adjusts the time base.

Its limits, and the reason it goes:

- **A hold outlasts the launch.** Saved history then advances only by the time the app is open, so the gap to the device clock does not come back under the bound. A user who returns after more than `maxResumeGap` is held on every later launch: evidence does not decay, cooldowns do not end, and `episodeTimeout` does not close a session across launches. Set `maxResumeGap` to the longest absence the app should believe.
- **A wrong date inside the bound is believed.** It cannot be told from a real absence. `maxResumeGap: 0` refuses any positive absence.
- **Device sleep follows the platform timer.** `performance.now()` does not count sleep on every platform, so a tab left open overnight can see no time pass.
- **No timer, no fallback.** If the monotonic timer is missing or fails, time is held rather than taken from the device clock.

`monotonicNow` and `maxResumeGap` belong to this clock: without `clock: 'history'` they are a `TypeError`, not ignored. `now`, when given, is the clock whatever `clock` says. Neither clock makes a network request.

```ts
const store = createIntentStore(config, {
  persist,
  clock: 'history',
  maxResumeGap: 90 * 24 * 60 * 60 * 1000,
  settleOnLoad: true,
});
await store.load();
// 'held' means no absence was applied; new events still advance with the steady timer.
const clockStatus = store.getClockStatus();
```

**Cold start.** Before the read settles, `reveal` decides on the state in memory, not on the stored history, so a nudge on the first screen can show although the stored state has it in cooldown. Where that matters, `await store.load()` before the first screen renders (on React Native, before hiding the splash screen): the first `reveal` then sees the stored history.

**Server rendering.** The server renders the fresh state: it has no storage, and effects do not run there. The hooks hydrate with that same fresh state (`store.getInitialState()`, the state the store was created with) and then show the loaded one, so `await store.load()` before hydration is safe for `state`, `usePrediction` and `useIntentSelector`, which render from their snapshot. The functions the hook returns, `predict`, `explain`, `evaluate` and `shouldReveal`, read the state as it is now, which may already be the loaded one: in a tree the server rendered, keep them in handlers and render from `state` or `usePrediction`.

**Sign-out.** Two kinds. To forget the user, `await store.clear()`: a fresh state in memory, the stored key removed, and writes allowed again (it is also the way out after a failed read or parse); there is nothing to end first. To keep the state for the user's return, give each user a key of their own (`localStorageAdapter(`oracular:${userId}`)`, the store created at sign-in) and at sign-out `store.endEpisode()`, `await store.flush()`, `await store.dispose()`. Do it wherever a session ends, an expired session and a 401 included, and in every tab: `clear()` in one tab does not stop another that is still open, which starts from a fresh state and writes the key again at its next event. To wipe the storage yourself, `await store.dispose()` first: it cancels the pending save and stops further writes, resolving once nothing is in flight; `flush()` before it if the last state should be kept.

**Rendering less.** `useIntent` re-renders on every change, including events no intent declares. `usePrediction(store, intent, opts?)` re-renders only when that intent's state changes, and `useIntentSelector(store, selector, isEqual?)` only when its selection does; `useIntentStore()` returns the provider's store without subscribing, for a component that only tracks or reveals in handlers. A prediction is as of the last change or render: a cooldown ending on its own does not re-render, so schedule a check on `suppressedUntil` where that matters.

On React Native, use `asyncStorageAdapter(key, AsyncStorage)` or `mmkvAdapter(key, mmkv)` and add `flushOnBackground(store, AppState)` with React Native's `AppState`: `pagehide` and `visibilitychange` do not exist there, so without it the hook would only flush on unmount. It flushes when the app leaves the foreground and retries a failed read when it comes back. If the app also ships a web target, use `localStorageAdapter` there (`Platform.OS === 'web'`): AsyncStorage on the web sits on `localStorage`, which tabs share, and only `localStorageAdapter` keeps tabs from writing over each other. On iOS and Android a `react-native` export condition sends every `import` and `require` to one build. A web target built by Metro does not assert it: use `import` throughout there, since `require` gets the CommonJS build and `import` the ESM one, and two copies mean two contexts.

Outside React, the store has no `predict`, `explain`, `evaluate` or `shouldReveal`: call the core's on `store.getState()` with `store.now()`. In tests, `await store.dispose()` at the end of each one: a store with `persist` writes 250 ms after a change, into the next test.

Peer dependencies: `oracular >= 0.18.0 < 2`, the 1.0 release candidates included, and `react >= 18`. The full guide, with the lifecycle for Vue, React Native and Node, is at https://yuribenjamin.github.io/oracular/guide/frameworks.
