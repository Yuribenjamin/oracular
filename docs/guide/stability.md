# Stability and 1.0

What you can rely on. `oracular` is at 1.0: its API and its state format are commitments, and a breaking change to either needs a major. The short version: every state oracular has ever written still loads, nothing public is taken away within a major, and the list of things that had to be true for 1.0 is on this page with its status.

## What is public API

- **Every export of `oracular`** and of `oracular/presets`, with the behaviour its documentation describes: the functions, the types, `STATE_VERSION` and `RECORD_VERSION`. The exports test in the repository pins the list; adding to it is an API decision, removing from it follows the deprecation rule below. The `DeepReadonly` helper type that `oracular/presets` exports beside the presets is a utility, not a commitment.
- **`@oracular/react`** is a separate package with its own 0.x version and changelog. Its exports are API under the rules of [While a package is 0.x](#while-a-package-is-0-x), with `oracular` as a peer dependency; its size budget lives in its own budget file (3.2 kB for the hook and the localStorage adapter, 3.9 kB for the whole package, both raised in 0.4.0 for storage shared between tabs).
- **`oracular/inspect` is experimental.** `inspect` in the main entry is API like any other export; the renderer and the mount helper in the subpath may change their markup, styles and options in a minor without the deprecation rule, until this page says otherwise.
- **The serialized state.** The shape `serialize` writes and `deserialize` reads, versioned by `STATE_VERSION`.
- **The recorder format**, versioned by `RECORD_VERSION`: the lines `createRecord` and `createEndRecord` write, which `oracular replay` and `oracular tune` read.
- **The config JSON Schema** at `oracular/config.schema.json`.
- **Errors.** The three types the library throws, `TypeError`, `RangeError` and `SyntaxError`, which situations throw which, and the `oracular:` prefix on every message. The wording after the prefix may change.
- **The CLI.** The commands, their options, their exit codes, and the shape of the `--json` reports, which may gain fields but not lose or rename them: a field another supersedes (`windowIsCooldown`, superseded by `windowSource` in 0.10) stays, marked deprecated in its documentation. The text reports are for people and may change at any time.

Not API: anything under `src/` that `index.ts` does not export, the `cli/` modules, the internal order of keys in a serialized state, and the exact floating-point result of a computation beyond what the tests pin.

## From 1.0

`oracular` is here. Within a major, nothing that was public is taken away or changed in meaning: an export, option, field, report field or CLI flag that is going away is marked `@deprecated` in its declaration and named in the changelog of the minor that deprecates it, keeps working unchanged for the rest of the major, and is removed only in the next major. A deprecated option keeps its behaviour when set. There is no runtime warning. The state format changes only in a major: `STATE_VERSION` stays 4 for all of 1.x, a minor adds no state field, and a feature that needs one waits for 2.0. The recorder format gains fields in a minor and changes the meaning of a field only in a major, and every additive bump's changeset says what an older reader loses. A config key added in a minor is ignored by an older reader of a stored state whenever the app passes its current config. A minor may add; a patch fixes and never asks anything of you.

## While a package is 0.x

`@oracular/react` is here, and `oracular` was until 0.19: its changelog up to that release reads this way. Semantic versioning, read the way the 0.x convention reads it:

- A **minor** (0.5 to 0.6) may change behaviour in a way an integration has to react to, and add features. Before 1.0 a minor of `oracular` could also change the state format. Every such change is in the changelog with what to do about it.
- A **patch** fixes and never asks anything of you.
- **Deprecation.** An export or option that is going away is marked `@deprecated` in its documentation and named in the changelog for at least one minor before it is removed. The library has no console, so there is no runtime warning; the type checker shows the mark. The rule has been used twice: six values of `learning.lift` were deprecated in 0.17 and removed in 0.19, and a state saved under one of them still loads; and in `@oracular/react`, the store's history clock (`clock`, `monotonicNow`, `maxResumeGap`) is deprecated since 0.5.

## The state format

Three rules hold today and are tested on every release:

1. **Every version ever written loads.** `deserialize` upgrades a state saved by any published release on its own: version 1 (0.1.0 to 0.2.x), version 2 (0.3.0 to 0.5.x) and version 3 (0.6.0 to 0.11.x) become version 4. The test suite keeps a state written by each published release, produced from the real tarball, and checks that it loads, that every stored number survives, and that the estimate read after the upgrade is the one read before it.
2. **A migration changes no estimate.** A version bump adds what the new shape needs and leaves α, β, every learned count and every timestamp exactly as they were.
3. **A bump is deliberate.** The version changes only when the shape changes, each bump ships its migration in the same release, and the changelog says so.

The other direction is the rollback hazard: a release that cannot read a newer state throws a `RangeError`, and rolling back a deploy means starting those users from `createState(config)`. Four versions in twelve minors is more churn than a stored format should see. Two rules address it, one in force from 0.7 and one from 1.0:

4. **A version bump only adds fields.** It never changes the meaning of an existing field or removes one. All three bumps so far were of that kind: version 2 added the occurrence counts of the open episode, version 3 the episodes waiting under `attribution`, version 4 the engine's clock.
5. **A release reads the next state version.** Because of rule 4, `deserialize` reads a state one version newer than its own as its own, ignoring the fields it does not know. Roll back by one release and every user keeps their history; the next upgrade migrates forward as always. What the rollback loses is whatever the ignored fields held, and an ignored field can hold unsettled state: had 0.5 read a version 3 state this way, the episodes waiting under `attribution` would have been dropped, and their misses never recorded. So every additive bump's changeset must say, in one line, what an older reader silently loses. The cap at one version ahead is a deliberate margin, not a gap in the rule: it covers the rollback a deploy actually makes, and keeps a reader from guessing across two bumps of fields it has never seen. Two versions ahead throws, and `migrate` is still consulted for it. The config snapshot inside the state is covered too, from 0.13: when the app passes its current config to `deserialize`, the snapshot is not read, so a config key or value that a newer release wrote is no obstacle either. Before 0.13 it threw a `TypeError`, which is why the 0.8 and 0.9 changelogs asked for `bound` or `learning.lift` to be removed from a saved config before rolling back.
6. **From 1.0, the state format changes only in a major.** `STATE_VERSION` stays 4 for all of 1.x: a minor adds no state field, and a feature that needs one waits for 2.0, as a feature that does not fit the size ceiling does. So within a major a state moves between any two releases in both directions: its fields as they are, and its config snapshot whenever the app passes its current config to `deserialize`, as rule 5 says. Rules 4 and 5 then cover the one step a major takes. A release reads one version ahead and no further, so a second bump inside a major would break this rule; the exports test fails if the version moves without the major.

## What 1.0 means

1.0 means the API and the state format are commitments under the rules above: a breaking change to either needs a major. It was never a schedule; it was this list being true. Status at 1.0.0:

| criterion | status |
| --- | --- |
| The stability policy, written down | this page |
| Property-based tests for purity, monotone decay, the α/β invariant, serialize/deserialize identity, and `shouldReveal ⇒ lower ≥ threshold` | done: [tests/property.test.ts](https://github.com/Yuribenjamin/oracular/blob/main/tests/property.test.ts) |
| A framework-free debug overlay showing `predict` and `explain` live | done: [Inspect](/guide/inspect) |
| The tolerant state reader: a release reads the next version, so states move both ways one step at a time | done in 0.7 |
| A size ceiling for the core, meaning the whole `oracular` entry alone: under 9 kB minified and gzipped (8.1 kB today). Each release's budget is the shipped size plus about 10% and stops at this number, and from 1.0 the number is not raised within a major: a feature that does not fit waits for 2.0. The ceiling was 7 kB until 0.8, when the exact lower bound added 0.54 kB, and 7.9 kB until 0.12, when the clock rule and its state version added 0.37 kB; both times it was raised to the shipped size plus about 10%, each raise a line in the changelog, and 0.17 set the 1.0 number. Subpaths have their own rows in the budget file and their own ceilings, 1 kB for `oracular/presets` and 1.2 kB for `oracular/inspect`; adapters live in their own packages | holding |
| Housekeeping green: pinned actions, CodeQL, Scorecard, publish only from CI | holding |

Every criterion on the list is met or holding at 1.0.0, and the two that say holding are checked on every release. Until 0.19 the list had one more: a public case study produced by `replay` on a production shadow log, with two production users referenced. It was dropped as a condition of 1.0: 1.0 promises that the API and the state format hold still; a case study says what the predictions are worth in a product, and the first promise does not depend on the second. The case study is still wanted and sits on the roadmap after 1.0; a [reproducible one on a public clickstream](/guide/case-study-clickstream) exists today.

The [roadmap](/guide/roadmap) carries the same list with the reasoning behind each item.

### The release candidates

1.0 was published first as three release candidates under the npm tag `rc`, so that apps could run it before the number was final. The first, `1.0.0-rc.0`, was the code of 0.19.0 with nothing added or removed, under the rules of [From 1.0](#from-1-0). A trial in a production web portal and a production React Native app then found two things in how `oracular` is published, and each fix went out as the next candidate: the published manifest no longer carries a `workspaces` field, which made Yarn 1 warn on every install, and the export map gained a `react-native` condition, so that Metro bundles one build whatever the app writes. Neither touched the engine: the built JavaScript of the last candidate is byte for byte that of 0.19.0, and 1.0.0 is that candidate under its final number. What the trial found in the React binding is in the changelog of `@oracular/react` 0.6.0.

To move from 0.19, change a `^0.19.0` range in `package.json` to `^1.0.0`; nothing changes in code. `@oracular/react` accepts `oracular` 1.x from 0.5.1 on, and stays on its own 0.x version.

## Reference

- [`STATE_VERSION`](/api/variables/STATE_VERSION), [`RECORD_VERSION`](/api/variables/RECORD_VERSION), [`deserialize`](/api/functions/deserialize), [Persistence & migration](/guide/persistence), [Changelog](/changelog).
