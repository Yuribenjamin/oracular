---
"oracular": minor
---

**The six deprecated lift measures are removed.** `learning.lift` accepts `'normalized-difference'`, the default, and nothing else: `'absolute-difference'`, `'relative-lift'`, `'risk-ratio'`, `'log-lift'`, `'odds-ratio'` and `'association-rule'`, added in 0.9 and deprecated in 0.17, are gone. A sweep of all seven on the clickstream case study found none that beats the default on either split. 0.17 announced the removal for 1.0; it lands here, two minors after the deprecation, so that 1.0 starts from the list it commits to.

What to do: if your config sets `learning.lift` to one of the six, remove the key. `createState`, `validateConfig` and `deserialize` with a `config` now throw a `TypeError` that names the value. If you never set `learning.lift`, or set the default, nothing changes: the default's arithmetic is untouched, and no state format moves.

Stored states keep loading. A state saved under one of the six loads with the config you ship now, and also with no config: the removed name is dropped from the stored snapshot instead of refused, and every stored number is kept. From the first read its learned weights are the normalized difference of the same hit and miss counts, so `explain` shows other learned and effective weights than before and what a signal adds from then on follows them; evidence already gathered under the old measure stays until it decays or an outcome resets it. The test suite keeps a state the 0.18.0 tarball saved under each of the six and checks this on it.

`oracular tune --json` keeps both `lift` and `score` on every signal; they are now always the same number, and `score` is marked deprecated in its documentation. The text table loses its conditional score column. The JSON Schema's `lift` enum has the one value. `LiftType` stays as a type, and `learning.lift` stays as an option, so a measure an integration shows to be better can come back in a minor.
