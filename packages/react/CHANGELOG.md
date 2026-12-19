# @oracular/react

## 0.6.0

### Minor Changes

- [#113](https://github.com/Yuribenjamin/oracular/pull/113) [`99c44d1`](https://github.com/Yuribenjamin/oracular/commit/99c44d136f728090ee10ed3497bea24b8610e760) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`onError` is called once for a run of failures, not once per attempt.** The store retries a failed read at the next save, and a storage that is blocked or full fails again every time. A custom `onError` was called on each of those attempts: in a trial in a production portal, one call per user action for as long as the browser's storage stayed unavailable, which is one error report per click for an app that sends `onError` to its error tracker. `'load'`, `'save'` and `'clear'` are now each reported at their first failure and again only after that phase has worked once. `'parse'` is unchanged: once per stored content that cannot be parsed. The built-in development warning follows the same rule; it used to fire once per phase for the life of the store.
  
  **What to do.** Nothing if `onError` logs or reports. An app that counted the calls to measure how often storage fails now counts runs of failures; `store.getStatus()` still says `'failed'` for as long as a read keeps failing.

### Patch Changes

- [#111](https://github.com/Yuribenjamin/oracular/pull/111) [`d9c460b`](https://github.com/Yuribenjamin/oracular/commit/d9c460b1f3b8b256c6097a402977dfac6ab392c1) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`clear()` rejects when a subscriber throws, instead of throwing.** `store.clear()` returns a promise, and a subscriber that threw when the fresh state was announced made the call itself throw before any promise existed: `store.clear().catch(report)` never reached its handler, and the caller had nothing to wait on for the removal that was still under way. The error now rejects the returned promise, once the removal has settled, as it already did for `load()`. The key is removed and the state is fresh either way, and a storage failure is still reported through `onError(error, 'clear')` without rejecting. Inside an `async` function with `await` nothing changes.

- [#116](https://github.com/Yuribenjamin/oracular/pull/116) [`cf93a9e`](https://github.com/Yuribenjamin/oracular/commit/cf93a9eaab11ed5935e5d5df7bd91fc215452738) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`useIntent` and `IntentProvider` no longer throw where `window` or `document` exists without events.** The lifecycle checked only that both names were defined before calling `addEventListener` on them. React Native as it is has no `document`, and mounted fine; with a polyfill that defines `document` as a plain object, the mount threw `TypeError: window.addEventListener is not a function`. Each of the two is now listened to only if it can be. The store still loads on mount and flushes on unmount, and on React Native `flushOnBackground` remains what saves when the app leaves the foreground.
  
  **What to do.** Nothing.

- [#118](https://github.com/Yuribenjamin/oracular/pull/118) [`88c9306`](https://github.com/Yuribenjamin/oracular/commit/88c9306d3b6111e75c2a9aa0b3cbca6c3a247fd0) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **React Native: one build, whatever the app writes.** The export maps of both packages gain a `react-native` condition that points at the CommonJS build. Metro chooses a build per statement: `import` took the ESM build and `require` the CommonJS one, so an app that used both bundled two copies of each package, and for `@oracular/react` two contexts, with a provider from one copy invisible to the hooks of the other. Seen in the Android export of a production app: one `require` next to the imports put four files in the bundle where there had been two. With the condition, Metro on iOS and Android, Jest's React Native environment and TypeScript under Expo's tsconfig all resolve the one build. Node and web bundlers do not assert the condition and resolve as before; so does a web target built by Metro.
  
  **What to do.** Nothing. On iOS and Android the bundle now holds the CommonJS build where it held the ESM one; both come from the same source.

- [#110](https://github.com/Yuribenjamin/oracular/pull/110) [`e21974f`](https://github.com/Yuribenjamin/oracular/commit/e21974f80e01f163d62c796a4d298fcfeefb57e9) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`usePrediction` honours `outcomeCooldown`.** The hook takes `RevealOptions` and passed four of its five options on to `predict`. `outcomeCooldown`, in the core since 0.14.0, was dropped, so `usePrediction(store, intent, { outcomeCooldown: 0 })` still reported the outcome's cooldown in `suppressedUntil`, exactly as with no options. It is passed on now, and a test holds every option of `RevealOptions` against `predict`, so an option the core adds later cannot be missed the same way. The store's `reveal` and the functions `useIntent` returns always passed the options through whole.

## 0.6.0-rc.1

### Patch Changes

- [#116](https://github.com/Yuribenjamin/oracular/pull/116) [`cf93a9e`](https://github.com/Yuribenjamin/oracular/commit/cf93a9eaab11ed5935e5d5df7bd91fc215452738) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`useIntent` and `IntentProvider` no longer throw where `window` or `document` exists without events.** The lifecycle checked only that both names were defined before calling `addEventListener` on them. React Native as it is has no `document`, and mounted fine; with a polyfill that defines `document` as a plain object, the mount threw `TypeError: window.addEventListener is not a function`. Each of the two is now listened to only if it can be. The store still loads on mount and flushes on unmount, and on React Native `flushOnBackground` remains what saves when the app leaves the foreground.
  
  **What to do.** Nothing.

- [#118](https://github.com/Yuribenjamin/oracular/pull/118) [`88c9306`](https://github.com/Yuribenjamin/oracular/commit/88c9306d3b6111e75c2a9aa0b3cbca6c3a247fd0) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **React Native: one build, whatever the app writes.** The export maps of both packages gain a `react-native` condition that points at the CommonJS build. Metro chooses a build per statement: `import` took the ESM build and `require` the CommonJS one, so an app that used both bundled two copies of each package, and for `@oracular/react` two contexts, with a provider from one copy invisible to the hooks of the other. Seen in the Android export of a production app: one `require` next to the imports put four files in the bundle where there had been two. With the condition, Metro on iOS and Android, Jest's React Native environment and TypeScript under Expo's tsconfig all resolve the one build. Node and web bundlers do not assert the condition and resolve as before; so does a web target built by Metro.
  
  **What to do.** Nothing. On iOS and Android the bundle now holds the CommonJS build where it held the ESM one; both come from the same source.

## 0.6.0-rc.0

### Minor Changes

- [#113](https://github.com/Yuribenjamin/oracular/pull/113) [`99c44d1`](https://github.com/Yuribenjamin/oracular/commit/99c44d136f728090ee10ed3497bea24b8610e760) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`onError` is called once for a run of failures, not once per attempt.** The store retries a failed read at the next save, and a storage that is blocked or full fails again every time. A custom `onError` was called on each of those attempts: in a trial in a production portal, one call per user action for as long as the browser's storage stayed unavailable, which is one error report per click for an app that sends `onError` to its error tracker. `'load'`, `'save'` and `'clear'` are now each reported at their first failure and again only after that phase has worked once. `'parse'` is unchanged: once per stored content that cannot be parsed. The built-in development warning follows the same rule; it used to fire once per phase for the life of the store.
  
  **What to do.** Nothing if `onError` logs or reports. An app that counted the calls to measure how often storage fails now counts runs of failures; `store.getStatus()` still says `'failed'` for as long as a read keeps failing.

### Patch Changes

- [#111](https://github.com/Yuribenjamin/oracular/pull/111) [`d9c460b`](https://github.com/Yuribenjamin/oracular/commit/d9c460b1f3b8b256c6097a402977dfac6ab392c1) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`clear()` rejects when a subscriber throws, instead of throwing.** `store.clear()` returns a promise, and a subscriber that threw when the fresh state was announced made the call itself throw before any promise existed: `store.clear().catch(report)` never reached its handler, and the caller had nothing to wait on for the removal that was still under way. The error now rejects the returned promise, once the removal has settled, as it already did for `load()`. The key is removed and the state is fresh either way, and a storage failure is still reported through `onError(error, 'clear')` without rejecting. Inside an `async` function with `await` nothing changes.

- [#110](https://github.com/Yuribenjamin/oracular/pull/110) [`e21974f`](https://github.com/Yuribenjamin/oracular/commit/e21974f80e01f163d62c796a4d298fcfeefb57e9) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`usePrediction` honours `outcomeCooldown`.** The hook takes `RevealOptions` and passed four of its five options on to `predict`. `outcomeCooldown`, in the core since 0.14.0, was dropped, so `usePrediction(store, intent, { outcomeCooldown: 0 })` still reported the outcome's cooldown in `suppressedUntil`, exactly as with no options. It is passed on now, and a test holds every option of `RevealOptions` against `predict`, so an option the core adds later cannot be missed the same way. The store's `reveal` and the functions `useIntent` returns always passed the options through whole.

## 0.5.1

### Patch Changes

- [#103](https://github.com/Yuribenjamin/oracular/pull/103) [`6fa0907`](https://github.com/Yuribenjamin/oracular/commit/6fa09073c4c1ecec6e35eed530dde9f78ff8b899) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **The peer range admits release candidates of `oracular` 1.0.** It was `>=0.18.0 <2`, and a range written that way does not match a prerelease: `npm install oracular@1.0.0-rc.0 @oracular/react` stopped with `ERESOLVE`. It is now `>=0.18.0 <2 || ^1.0.0-rc.0`, which accepts the same releases as before and the 1.0 release candidates. Nothing else changes.

## 0.5.0

### Minor Changes

- [#99](https://github.com/Yuribenjamin/oracular/pull/99) [`4ecb2ec`](https://github.com/Yuribenjamin/oracular/commit/4ecb2ec39d02037bec3a6c724d5c3f5bddf91e28) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **The store's history clock is deprecated.** `clock: 'history'`, `monotonicNow` and `maxResumeGap` are marked `@deprecated` and go away in a later minor, with the `'steady'` and `'held'` values of `getClockStatus()`. Nothing changes at runtime in this release: a store that passes them works as before.
  
  The clock holds at the saved history after an absence longer than `maxResumeGap`, and stays held on every later launch; it follows `performance.now()`, which does not count device sleep on every platform; and it cannot tell a wrong date inside its bound from a real absence. The engine already absorbs a device clock that steps backwards, which leaves the history clock little to protect against.
  
  **What to do.** Remove the three options. The default is the device clock. If the device clock cannot be trusted where your app runs, pass `now` with a time source you trust more, a server-synced one for instance.

## 0.4.0

### Minor Changes

- [#97](https://github.com/Yuribenjamin/oracular/pull/97) [`38ffdfc`](https://github.com/Yuribenjamin/oracular/commit/38ffdfc052d398f938bc7c0c34e21d41f6990c46) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **Tabs that share a `localStorage` key no longer write over each other.** Every tab held its own copy of the state and saved it whole, so the last tab to save erased what the others had recorded since it loaded, and a nudge revealed in one tab was unknown to the next, which could show it again inside the cooldown. With `localStorageAdapter` the store now reads the key again before each write: if another tab wrote since, it takes that state in, replays its own unsaved operations on top, and writes the result, synchronously, the `pagehide` flush included. While it has subscribers it follows the browser's `storage` event, the hook reads once more when the page comes back into view, and `reveal` reads the key before it decides and writes the reveal at once.
  
  **What to do.** Nothing with `localStorageAdapter`. `asyncStorageAdapter` and `mmkvAdapter` are unchanged: no extra reads on React Native. A custom adapter opts in by implementing the new optional `PersistAdapter.subscribe(changed)` next to a synchronous `load`. On shared storage, `load()` on a store that has loaded now reads again and takes in what the others wrote, where it was a no-op.
  
  **What it does not cover.** Two tabs that write in the same instant can still lose the last events of one: `localStorage` has no compare-and-write. During a deploy, a tab on the old code and one on the new each save under their own config, so what only one declares is dropped when the other saves. Two stores on one key in the same page merge on write and do not follow each other; share one store.
  
  The size budgets go to 3.2 kB for the hook and adapter path and 3.9 kB for all exports (measured 2.93 and 3.60 kB minified and gzipped).

- [#94](https://github.com/Yuribenjamin/oracular/pull/94) [`d644b8d`](https://github.com/Yuribenjamin/oracular/commit/d644b8d6c37c13124c10e99533871a406cca7d56) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **The store's default clock is the device clock again.** 0.3.0 made a monotonic timer anchored to saved history the default. Two things followed for every app that did not pass `now`. A user who returned after more than `maxResumeGap` (30 days) was held at the saved history, and stayed held on every later launch, because history then advances only by the time the app is open: evidence did not decay, cooldowns did not end, and `episodeTimeout` did not close a session across launches. And within one run the clock followed `performance.now()`, which does not count device sleep on every platform, so a tab left open overnight could see no time pass. The default is now `Date.now`, read at each call, as in 0.2.x: time away counts as it passed.
  
  **What to do.** Nothing, for the default: remove a `now: Date.now` you added to work around 0.3.0 if you like. To keep the history clock, pass `clock: 'history'`; it is unchanged, limits included, and they are now written down in the README and on the Clocks page. `monotonicNow` and `maxResumeGap` belong to that clock and are a `TypeError` without `clock: 'history'`, so a store set up for it does not run on the other one without a word. `now`, when given, is still the clock whatever else is set.
  
  `getClockStatus()` returns `'wall'` for the default clock (new), `'custom'` when `now` was supplied, and `'steady'` or `'held'` under `clock: 'history'`. `ClockStatus` gains `'wall'`; a `switch` over it needs the new case. State saved under 0.3.0 loads as it is. A store that 0.3.0 had held resumes at the device time: the next event closes the session `episodeTimeout` should have closed, and `settleOnLoad` does the same at load.

### Patch Changes

- [#90](https://github.com/Yuribenjamin/oracular/pull/90) [`6f35dba`](https://github.com/Yuribenjamin/oracular/commit/6f35dba9ad2247e8a66253d72aaebd79271ad1a4) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **`observe(event)` replays the event as it was.** An event passed to `store.observe` before the stored state had finished loading was kept by reference for the replay, so a caller that reused or changed the object before the read settled replayed a different name or time onto the loaded state than the one the state in memory had received. The event's `name` and `at` are now read when the call is accepted, into an event of the store's own; `props`, which the engine checks and never reads, is carried as the object it was. `track` builds its own event and was never affected.

## 0.3.0

### Minor Changes

- [#82](https://github.com/Yuribenjamin/oracular/pull/82) [`846f18b`](https://github.com/Yuribenjamin/oracular/commit/846f18b000335d1b92b2cc8bc34d034e9e8c8aaf) Thanks [@omaremam](https://github.com/omaremam)! - Add `settleState(state, at)` to close expired sessions, settle expired attribution windows, and decay evidence and learned counts without recording an event. It advances the engine clock; the state format is unchanged.
  
  The React store now uses a monotonic runtime clock anchored to restored history. It estimates an absence from the device clock only when the gap is nonnegative and at most `maxResumeGap` (30 days by default). Otherwise it continues from the latest saved history time, reports `getClockStatus() === 'held'`, and skips startup settlement. No network requests are made. Queued store-stamped operations retain their elapsed spacing when restored history adjusts their time base; explicit timestamps and `now` overrides remain caller-controlled.
  
  Startup settlement is opt-in through `settleOnLoad: true` and uses the existing save debounce without making `load()` wait for a write. The default load/flush round trip writes nothing when state is unchanged. The React peer floor is `oracular >=0.18.0 <2`; the React release is a minor. A local development dependency keeps the unreleased workspace build usable. An isolated tarball smoke check rejects core 0.17 and exercises the minimum 0.18 candidate without source aliases.
  
  The React runtime-clock support raises its size budgets to 2.6 kB for the hook/adapter path and 3.4 kB for all exports (measured 2.37 and 3.03 kB minified and gzipped). Core remains within its existing ceiling.

## 0.2.2

### Patch Changes

- [#67](https://github.com/Yuribenjamin/oracular/pull/67) [`709d782`](https://github.com/Yuribenjamin/oracular/commit/709d782013941762dbd52e4f0e33639221bdf858) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **Hydration with a store that loaded first.** The hooks hydrated with the store's current state, so following the cold-start advice, `await store.load()` before the first screen renders, under server rendering made the client's first render disagree with the markup the server sent: React reported a hydration mismatch and rendered the tree again. `useIntent`'s `state`, `usePrediction` and `useIntentSelector` now hydrate with the fresh state the server rendered, `store.getInitialState()` (new: the state the store was created with, the same object for its life), and then show the loaded one; `usePrediction` is computed from that snapshot rather than read from the store, with the same re-rendering as before. The functions `useIntent` returns go to the current state, as documented, and belong in handlers in a server-rendered tree.
  
  **An adapter that returns `undefined` counts as an empty key.** An adapter written in JavaScript that answered `undefined` instead of `null` for a missing key was treated as unreadable data: reported as `'parse'`, writes blocked until `clear()`. It is now an empty key, as the shipped adapters already report.

## 0.2.1

### Patch Changes

- [#60](https://github.com/Yuribenjamin/oracular/pull/60) [`ac0b2bc`](https://github.com/Yuribenjamin/oracular/commit/ac0b2bc586cc76e3e6ac9db1831dddf5403cd6d4) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **A parse failure is reported once and stops the re-reads.** Stored data that `deserialize` rejects blocked writes, as it should, but every debounced save then read it again, parsed it again and reported `'parse'` again, for data that cannot parse any better the second time. Saves after a parse failure now read and write nothing; `load()` reads again and reports only when the stored data changed, and `clear()` starts over, which is the handling to pass: `onError: (error, phase) => { if (phase === 'parse') void store.clear(); }`. A read that throws is still retried by every save, since the next attempt may succeed.
  
  **An empty key counts as saved.** A store that found nothing stored wrote a fresh state on the first flush or unmount even when nothing had been tracked, and so did a store after `clear()`. An empty key holds what a fresh state holds, so those writes are gone; the first event writes as before.
  
  **Cold start, in the docs.** Before the read settles, `reveal` decides on the state in memory, not on the stored history. The README and the guide now say to `await store.load()` before the first screen renders where a nudge there must respect a stored cooldown.

## 0.2.0

### Minor Changes

- [#54](https://github.com/Yuribenjamin/oracular/pull/54) [`5811274`](https://github.com/Yuribenjamin/oracular/commit/58112748fe944286b81ebcca1083d84421feac47) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **The store never writes before it has read.** A production audit of 0.1.0 found that a `flush()` during the first read (React's StrictMode double effect, a component unmounting at once, an `AppState` flush at cold start, or the debounced save falling due before a slow read) wrote the fresh in-memory state over the stored history, and that a load whose write landed first then marked that fresh state as saved, so the history was gone for good. Now nothing is written until the read has settled: a flush during it waits, and then writes only if the merged state differs from what was read. Everything tracked before the read settles, including before `load()` is called, is replayed onto the loaded state, stamped at the time it happened rather than when the read finished. `load()` returns the same promise to every caller while a read is in flight, and a store that has loaded does not read again.
  
  **A failed read blocks writes and is retried.** A read that throws is reported as `onError(error, 'load')`, stored data that cannot be parsed as `onError(error, 'parse')` (the two were one phase before); either leaves the store working in memory, writes nothing, and is retried by the next save, `flush()`, `load()` or `flushOnBackground`'s return to the foreground, with everything tracked meanwhile replayed. `clear()` is the explicit way to start over. `PersistPhase` is `'load' | 'parse' | 'save' | 'clear'`; a callback that annotated the old two-member union needs the new type. Without `onError`, a development build warns once per phase through `console.warn`; production stays silent.
  
  **A lifecycle.** `store.clear()` resets the state, removes the stored key (adapters gained `remove`, using `removeItem` or `delete` when the storage has it) and allows writes again: sign-out, "forget me", an account switch. `store.dispose()` cancels the pending save and stops further reads and writes, resolving once no write is in flight, so wiping the storage afterwards cannot be undone by a late save. `store.getStatus()` reports `memory`, `idle`, `loading`, `loaded`, `failed` or `disposed`. Writes run one at a time, so a slow adapter cannot land them out of order. A subscriber that throws no longer stops the subscribers after it or the save: the save is scheduled first, every subscriber runs, and the first error is rethrown.
  
  **Rendering less.** `usePrediction(store, intent, opts?)` re-renders only when that intent's state changes, so an event no intent declares, or one for another intent, leaves the component alone; `useIntentSelector(store, selector, isEqual?)` does the same for any selection; `useIntentStore()` returns the provider's store without subscribing. `IntentProvider` now runs the store's lifecycle itself (load on mount, flush on page hide and unmount), so a tree that only uses these hooks still loads and saves.
  
  **React Native.** `flushOnBackground(store, AppState)` flushes when the app leaves the foreground and retries a failed read when it returns; `pagehide` and `visibilitychange` never fire there, so the hook alone only flushed on unmount.
  
  **Size.** `{ useIntent, localStorageAdapter }` goes from 1.09 kB to 1.81 kB minified and gzipped (react and oracular external) and its budget from 1.5 kB to 2 kB; a second entry budgets the whole package at 2.7 kB (2.44 kB shipped).

## 0.1.0

### Minor Changes

- [#49](https://github.com/Yuribenjamin/oracular/pull/49) [`59da0c2`](https://github.com/Yuribenjamin/oracular/commit/59da0c226a1cba2570cbdb261efbc1d2b3f3fb0f) Thanks [@Yuribenjamin](https://github.com/Yuribenjamin)! - **React bindings.** `@oracular/react` is the React binding for oracular, built on a framework-free store. `createIntentStore(config, { persist, now, saveDelay, onError })` holds one engine state with a clock, subscribers and persistence: `track`, `observe`, `endEpisode`, `markRevealed`, `reveal` (check and mark in one step), `load` and `flush`. Saves are debounced and skipped when the string has not changed, written at once when an episode closes, and a load replays whatever was tracked while it was pending, so the first screens' events are never lost. `useIntent(store)` binds a component through `useSyncExternalStore`, with reads going to the current state rather than a render-time copy, so `track` then `reveal` in one click sees the event; `IntentProvider` and `useIntentContext()` share a store through context; `useIntent(config, options)` gives one component its own. The hook loads on mount and flushes on `pagehide`, when the page becomes hidden, and on unmount, and never ends an episode on those events: a short switch away is not a session boundary. The adapters `localStorageAdapter`, `asyncStorageAdapter` and `mmkvAdapter` take the storage object in, so the package has no dependencies beyond its peers, `oracular >=0.8.0 <2` and `react >=18`. Tested on React 18 and 19.
