# Persistence & migration

The state is plain JSON. oracular never stores anything itself; your app does, wherever it likes.

## Save

```ts
import { serialize } from 'oracular';

localStorage.setItem('oracular', serialize(state));
```

[`serialize`](/api/functions/serialize) is `JSON.stringify` after a shape check. The output contains your config snapshot, α and β per intent, per-signal contributions and hit/miss counts, the episodes waiting under `attribution`, the open episode, and the reveal and outcome timestamps. It never contains event `props`. For a handful of intents it is a few kilobytes. Loading a state and saving it again produces the same string, so a save can be skipped when the string has not changed.

Persist after every `observe` if writes are cheap (localStorage, an in-memory store flushed later), or debounce; always persist after `endEpisode`, and persist at once whenever [`episodeClosed(prev, next)`](/api/functions/episodeClosed) is true, since a close is where misses are recorded. On mobile, flush the pending save when the app goes to the background; see [Using with frameworks](/guide/frameworks#react-native).

## Load: pass your current config

```ts
import { createState, deserialize, settleState } from 'oracular';

const saved = localStorage.getItem('oracular');
let state = saved
  ? settleState(deserialize(saved, { config }), Date.now())
  : createState(config);
```

`settleState(state, at)` brings restored state up to startup time before the first prediction. It
closes an expired session at its original timeout, records its unresolved outcomes as misses (or
holds them for attribution), settles attribution windows that have expired, and decays evidence
and learned counts to `at`. Sessions and attribution windows still within their time limits stay
open. It records no event and does not extend the session. Without `episodeTimeout`, sessions
still need an explicit `endEpisode`.

Save the settled state so the next startup resumes from it. Repeated settlement never counts the
same session twice. `deserialize` alone remains a lossless restore; time advances only when the
app supplies it. Use a trusted time for explicit core settlement: the core does not read a clock
or request time from the network. The `@oracular/react` store offers `settleOnLoad: true`, disabled
by default. It settles after replay at the store's clock, the device clock unless you supply `now`,
and saves changes through the normal debounce; `load()` does not wait for the write. Under the
store's deprecated history clock (`clock: 'history'`), a backwards device-clock gap, or one over
`maxResumeGap` (30 days by default), continues from saved history with no startup settlement.
See the [Clocks guide](./concepts/decay#clocks).

`createState` stores a snapshot of the config inside the state, so a saved state remembers the weights it was built with. **That snapshot is for migrations, not for running.** When you ship a new version with different weights, a new signal or a removed intent, the saved state must follow your code, so pass the config your app ships *now* to [`deserialize`](/api/functions/deserialize). It then:

- validates the new config exactly as `createState` would,
- replaces the stored snapshot, which is then not read at all: a key or value that a newer release wrote into it, an option this release does not have, is no obstacle to a rollback. Without a config passed in, the stored snapshot runs the engine: it is read without the checks that refuse a config that cannot work, so a state saved by an older release with, say, a reveal `threshold` of 0 still loads, but a key the library does not know is an error, since the engine would otherwise run without an option the state was built under,
- drops intents you no longer declare, together with their episode records,
- starts newly declared intents at their prior,
- drops contributions, learned counts and episode `seen` entries for signals an intent no longer declares, and prunes the `seen` lists of the episodes an intent holds under `attribution` the same way,
- settles, on the next touch, every episode an intent held under `attribution` when the new config no longer sets it (each a miss at once), and drops an intent's waiting episodes with the intent when it is no longer declared: their verdicts are never recorded, which is what dropping the intent means,
- recomputes α and β as the (possibly new) prior plus the kept contributions, so a changed `prior` or `priorStrength` applies immediately while the evidence stays.

Everything learned about signals that still exist is kept. Loading **without** `config` restores the old snapshot and silently runs your old weights; it is the one mistake these docs most want you to avoid.

::: tip In `@oracular/react`
The store does this for you, with the rules a hand-written loop tends to get wrong: nothing is written before the stored state has been read, a flush during the read waits for it, events tracked meanwhile are replayed onto the loaded state, and a read that fails blocks writes until a later one succeeds. See [Using with frameworks](/guide/frameworks#react).
:::

## Migrating the state shape

The stored state carries [`STATE_VERSION`](/api/variables/STATE_VERSION). A release that changes the shape of the state ships the migration with it, and `deserialize` applies it on its own. Version 1 (0.1.0 to 0.2.x) became version 2 in 0.3.0, when the open episode started counting how often each signal occurred (each signal seen before the upgrade counts once); version 2 (0.3.0 to 0.5.x) became version 3 in 0.6.0, which adds the list of episodes waiting under `attribution` (empty for an upgraded state); version 3 (0.6.0 to 0.11.x) becomes version 4 in 0.12.0, which adds the engine's clock (for an upgraded state, the latest time its anchors were written at, with no stamp held). Every estimate is exactly what it was before the upgrade. The test suite keeps a state saved by every published version and checks that each one loads and migrates. The same goes for a value the library no longer accepts in a config: 0.19 removed six values of `learning.lift`, and a state saved under one of them still loads, with the config you ship now or with none, every stored number kept ([what changes for it](/guide/concepts/episodes-and-learning#choosing-a-lift-formula)).

`migrate` is only for a version the library does not know, such as a state written by a newer oracular and read after a rollback. It receives the parsed JSON and its version and returns a current state; without it, such a state throws a `RangeError`. What may still change in the state format before 1.0, and what 1.0 promises about it, is on [Stability and 1.0](/guide/stability).

**Rolling back.** From 0.7, a release reads a state one version newer than its own as its own, ignoring the fields that version added: roll back by one release and every user keeps their history. From 0.13 the same holds for the config snapshot: when the app passes its current config, the snapshot is not read, so a config key or value the newer release wrote (`bound` in 0.8, `learning.lift` in 0.9, whose changelogs asked for the key to be removed from the saved config before rolling back) no longer stops the load. What is lost is whatever the ignored fields held; the changelog entry of every version bump says what that is for that bump, because an ignored field can hold state that then never settles. A version bump only ever adds fields, which is what makes the rest safe ([Stability and 1.0](/guide/stability#the-state-format)). Two versions ahead, or any release before 0.7 reading a newer state, throws a `RangeError`. If you might roll back further, or simply want a launch never to fail on stored data, catch and start fresh:

```ts
let state: EngineState;
try {
  state = saved ? deserialize(saved, { config }) : createState(config);
} catch {
  state = createState(config); // unreadable, tampered, or from a newer oracular
}
```

## Validation and errors

`deserialize` validates everything: the config, every number (finite, in range), every key (undeclared signals and intents are pruned, prototype-polluting keys are ignored), the episode. It never returns a state that violates the engine's invariants; it throws instead:

| Error         | When                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `SyntaxError` | the string is not valid JSON                                                                           |
| `RangeError`  | the stored `version` is one this library does not know and no `migrate` was given; `migrate` did not return the current version; a stored number is out of range (a negative count, a fractional `revealCount`, a config weight beyond ±1e6); stored numbers that are each finite but too large to compute with, which would make the estimates NaN |
| `TypeError`   | the state is malformed: no numeric `version`, a missing or wrongly typed field, an invalid `config`, invalid options |

The same three types are used everywhere in the library (`createState`, `observe`, the options of `predict`, `explain` and `evaluate`), with the offending path in the message. A fuzz test feeds `deserialize` truncated, corrupted and tampered versions of stored states and checks that it only ever throws one of these three or returns a state whose estimates stay finite. The checks refuse what cannot work (a `prior` or `threshold` of 0 or 1, a `z` past 10, a weight of 0, an outcome that is also a signal under the reset) and accept everything that can be meant: a `halfLife` is any positive finite number, however short or long, a `threshold` of 1e-12 is a threshold, and any non-empty name except `__proto__` is a name, `constructor` included, since every lookup is an own-property check. If you store state where users can edit it, catch and fall back to `createState(config)`; the `@oracular/react` store reports such a state as `onError(error, 'parse')`, keeps working in memory without overwriting it or reading it again, and starts fresh on `store.clear()`. To run the config checks on their own, without a state, call [`validateConfig`](/api/functions/validateConfig).

## One state per user

Learning is per user. Give each account its own state and never share one across users or devices unless you want them to learn from each other. A signed-out visitor can have an anonymous state that you drop or merge on sign-in, as you see fit; the engine has no opinion.

Where more than one person signs in on the same device, pick one of two ways and apply it everywhere a session ends:

- **A key per user.** Store the state under a key that carries the user's id, such as `oracular:${userId}`, and open it at sign-in. At sign-out, end the episode, save, and stop writing; with `@oracular/react` that is `store.endEpisode()`, `await store.flush()` and `await store.dispose()`. The next person gets a key of their own, and this user finds their history when they come back.
- **One key, discarded.** Keep one key and throw the state away when the user leaves; with `@oracular/react`, `await store.clear()`, which removes the key and starts fresh (to wipe the storage yourself, `await store.dispose()` first, so the store writes nothing after it). Nothing carries over from one sign-in to the next, the same user's included.

"Everywhere a session ends" is more than the sign-out button: an expired session, a 401 that sends the user to the login page, a forced sign-out. With one key it matters most, because whatever is left under it is where the next person starts. It also holds per tab. Clearing in one tab does not stop another that is still open: that tab takes in the removal and starts from a fresh state, but it writes the key again at its next event, so it has to clear as well when its own session ends.

One user can still have the app open more than once. In a browser every tab holds its own copy of the state and all of them save under one key, so a tab that writes what it holds writes over what the others recorded since it last read. The `@oracular/react` store handles this for `localStorageAdapter`: it reads the key before each write, applies its unsaved operations to what another tab wrote, and follows the `storage` event. In an integration of your own, do the same: before a write, read the key, and if it is not what you last read or wrote, `deserialize` it and `observe` the events you have not saved onto it.

## Reference

- [`serialize`](/api/functions/serialize), [`deserialize`](/api/functions/deserialize), [`DeserializeOptions`](/api/interfaces/DeserializeOptions), [`Migrate`](/api/type-aliases/Migrate), [`EngineState`](/api/interfaces/EngineState).
