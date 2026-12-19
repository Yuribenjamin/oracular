# Episodes & learning

The weights you write in the config are guesses. oracular corrects them with the only data that is both relevant and available on the device: whether, for *this* user, a signal tends to be followed by the intent's outcome.

## Episodes

An **episode** is a session. Any event opens one if none is open and extends it otherwise. An episode ends when:

- your app calls [`endEpisode`](/api/functions/endEpisode) (sign-out), or
- `config.episodeTimeout` is set and the next event arrives after a longer idle gap. The old episode is then closed at the moment it timed out, before the new event is applied.

One episode is open at a time, shared by all intents. Within it, every intent remembers which of its signals it has **seen**, and how many times, so that [repeats within the episode add less](/guide/concepts/signals-and-weights#repeats-within-an-episode). Learning counts each seen signal once per episode, however often it occurred.

## Hits and misses

Each intent may name an `outcome` event, the thing it predicts:

```ts
upgrade: { signals: { 'pricing.viewed': 3, 'limit.hit': 2 }, outcome: 'upgrade.completed', /* … */ }
```

- When the outcome arrives, every signal seen in the episode gets a **hit**, the intent counts one episode *with* the outcome toward its **base rate**, the seen list is cleared and the intent is marked resolved for this episode. By default the intent's evidence is also reset; see [Outcomes & cooldowns](/guide/concepts/outcomes-and-cooldowns).
- When the episode ends without the outcome, every seen signal gets a **miss** and the intent counts one episode *without* the outcome. Episodes in which the intent saw no signal at all still count toward the base rate, because they are sessions in which the outcome did not happen. With `attribution` set, the episode waits for the outcome instead; see [Credit across episodes](#credit-across-episodes).
- Signals seen *after* an outcome in the same episode are neutral at episode end: they get a hit if a second outcome arrives, nothing otherwise.

An outcome event that no episode preceded still counts toward the base rate. Within one episode, the signals seen after an outcome earn a hit only if another outcome follows them, and stay neutral at the close; a repeated outcome with nothing seen since is a duplicate and counts nothing. An event that is both a signal and the outcome of the same intent is never remembered as seen, so it cannot learn from itself; `validateConfig` refuses that pairing unless `resetOnOutcome` is `false`, since the reset would wipe the evidence the signal just added.

### Attempts rather than sessions

For an intent shaped as attempts, an upload that fails, then completes, then completes again in the same session, the session is the wrong unit. The second completion, with no failure before it, is the contrast the failure signal needs (an outcome without the signal), and a second attempt that fails and never completes should be a miss, not neutral. Set `episodePerOutcome: true` on the intent and each outcome is an episode of its own:

- a later outcome in the same session counts as another episode even with nothing seen since, with its hit and no signal record;
- signals seen after an outcome take a miss at the session's close, or wait under `attribution` when it is set;
- the rest is as before: the outcome gives the signals seen since the last one their hit, credits waiting episodes, records `lastOutcomeAt`, and resets the evidence unless `resetOnOutcome` is `false`.

What it costs: a genuinely duplicated outcome event (one completion reported twice) counts twice, where the default counts it once; dedupe such events in the app for these intents. The option is per intent because the session is shared by every intent: calling `endEpisode` on an outcome instead would give every other intent's signals a miss and restart every saturation count, and in shadow mode would need an `end` record after every outcome. `tune` reads the engine's counts, so it follows the option.

## Credit across episodes

By default a signal earns a hit only when the outcome arrives in the same episode. For an intent that builds over days, the sessions that built it take misses and the session where the user finally acts gets all the credit ([What oracular can and cannot learn](/guide/can-and-cannot-learn#credit-stays-inside-the-episode)). `IntentConfig.attribution`, a duration, changes the verdict on a closed episode from "a miss, now" to "wait and see":

- When an episode ends without the outcome, the intent **holds** it (`IntentState.pending`: when it closed and which signals it saw) instead of counting it.
- When the outcome arrives, the current episode's signals get a full hit as before, and every held episode gets a **share** of a hit, `c = 2^(−age / halfLife)` with `age` counted from its close, and `1 − c` of a miss. The base rate gets the same shares. The list is then empty.
- When a held episode's window passes without the outcome, it is a **miss**, recorded at the moment the window ended. With `learning.halfLife` set, that miss is decayed from that moment, as a timed-out episode's miss is decayed from the timeout.
- At most 32 episodes wait per intent; past that the oldest is a miss at once.

The share is the intent's own evidence decay: the credit a Monday signal gets for a Thursday upgrade equals the fraction of its weight the engine still counts toward p on Thursday. Prediction and learning run on one clock, and there is no second knob to tune. `hits + misses` still counts each episode once, so everything in the next section holds unchanged.

The quickstart `upgrade` intent (half-life one week) with `attribution` of two weeks. Monday 10:00, a session with `pricing.viewed` and `limit.hit` ends at 10:10; the upgrade arrives later, in a session of its own. What Monday's signals and the base rate record, generated from the engine:

<!-- generated:attribution-credit-table -->
| the upgrade arrives | age of Monday's session | share of a hit | `pricing.viewed` hits / misses | episodes with / without the outcome |
| ------------------- | ----------------------- | -------------- | ------------------------------ | ----------------------------------- |
| Tuesday 10:10 | 1 day | 0.906 | 0.906 / 0.094 | 1.906 / 0.094 |
| Thursday 10:10 | 3 days | 0.743 | 0.743 / 0.257 | 1.743 / 0.257 |
| next Monday 10:10 | 7 days | 0.500 | 0.500 / 0.500 | 1.500 / 0.500 |
| two Mondays later | 14 days | 0.250 | 0.250 / 0.750 | 1.250 / 0.750 |
| never: the window passes | – | – | 0.000 / 1.000 | 0.000 / 1.000 |
<!-- /generated:attribution-credit-table -->

Resolved episodes are untouched: signals seen after an outcome in the same episode stay neutral at the close, as before. Reads (`explain`, `evaluate`, `predict`) settle episodes whose window has passed in what they show, and store nothing; the next `observe` stores the same verdict. `attribution` is off unless set. A natural first value is the intent's `halfLife`, where the smallest share inside the window is one half; leave it unset for intents measured in minutes, whose sessions rightly end as misses.

## From hits and misses to a weight

For a signal with initial weight `w₀`, `hits` and `misses`, inside an intent that has seen `episodes` episodes of which `outcomes` ended with the outcome:

```
nWith     = hits + misses                                       episodes in which the signal was seen
nWithout  = episodes − nWith                                    episodes in which it was not
q₀        = outcomes / episodes                                 the intent's own base rate
qWith     = (hits + 2 × q₀) / (nWith + 2)                       outcome rate with the signal
qWithout  = (outcomes − hits + 2 × q₀) / (nWithout + 2)         outcome rate without it
lift      = (qWith − qWithout) / (1 − qWithout)   if qWith ≥ qWithout
          = (qWith − qWithout) / qWithout         otherwise      → in [−1, 1]
learned   = gain × |w₀| × lift                                  0 while nWith = 0
nEff      = (nWith × nWithout) / (nWith + nWithout)             0 if either side is 0
effective = (k × w₀ + nEff × learned) / (k + nEff)              k = learning.priorEpisodes
```

Both rates are shrunk toward the intent's own base rate by two pseudo-episodes, rather than toward 0.5 as Laplace smoothing would: a signal whose outcome rate equals the base rate learns nothing, whatever the sample sizes, and before the first outcome every rate is 0, so no weight moves. The lift shown, the normalized difference, is the engine's one association measure. Learning options live under `config.learning`:

- **`gain`** (default 2) caps the learned estimate: `learned` lives in [−gain·|w₀|, gain·|w₀|]. The effective weight blends this estimate with your initial weight, so when `gain < 1` it can initially exceed the learned cap while it moves away from the prior.
- **`priorEpisodes`** (default 10) is how much contrast it takes for the user's history to weigh as much as your initial weight. The signal's strength (`w₀`) and your confidence in it (`k`) are deliberately separate things.

## Other lift formulas {#choosing-a-lift-formula}

There is one formula, the normalized difference above. From 0.9 to 0.18, `learning.lift` also accepted `'absolute-difference'`, `'relative-lift'`, `'risk-ratio'`, `'log-lift'`, `'odds-ratio'` and `'association-rule'`. A sweep of all seven on the [clickstream case study](/guide/case-study-clickstream) found none that beats the normalized difference on either split, so 0.17 deprecated the six and 0.19 removed them. The option stays and accepts `'normalized-difference'`, so a measure can come back in a minor when an integration shows it should.

For an app that set one of the six:

- **The config.** `createState`, `validateConfig` and `deserialize` with a `config` throw a `TypeError` that names the value. Omit `learning.lift`.
- **Stored states.** A state saved under one of the six keeps loading, with the config the app ships now or with none, and keeps every number it stored: the hit and miss counts do not depend on the measure. From the first read, a learned weight is the normalized difference of those counts, so `explain` shows other learned and effective weights than it did, and what a signal adds from then on follows them. Evidence already gathered under the old measure stays until it decays or an outcome resets it; it is not recomputed. The test suite keeps a state that 0.18.0 saved under each of the six and checks all of this on it.
- **`oracular tune`.** The JSON report keeps both `lift` and `score`. They are now always the same number, and the text table has the one column.

## Learning needs contrast

A signal is judged by comparing the sessions it appeared in with the sessions it did not appear in. Does the outcome happen more often when the signal is present than when it is absent? That is the only question the signal can answer, and both halves of it have to exist before the answer means anything.

`nEff` is how much of both halves has been seen. It is the harmonic-mean-style count `(nWith × nWithout) / (nWith + nWithout)`: with 10 sessions on each side it is 5; with 1 on one side and 5 on the other it is 0.83; with 0 on either side it is 0. The blend then mixes your weight and the learned one in proportion to `k` against `nEff`, so:

- A signal that has been **present but never absent** (it fired in every session so far) has no counterfactual. `nEff` is 0 and the developer's weight stands, exactly, no matter how many sessions there have been.
- A signal that has been **absent but never present** has nothing to learn from either; `learned` is 0 and `nEff` is 0.
- A signal seen in one session and absent from five has a little contrast, and moves a little.

The comparison is between two disjoint groups. Judging a signal against the overall base rate instead would judge it partly against its own sessions, so its baseline would move with its prevalence; comparing against a fixed 50% would wrongly read every signal of a rare outcome as negative.

## Worked example

Twenty sessions. In ten, signal `A` (weight 1) is seen and the outcome follows. In the other ten, signal `B` (weight 1) is seen and nothing follows.

```
A: hits 10, misses 0     qWith_A    = 11/12 = 0.917
   other 10 sessions, 0 outcomes      qWithout_A = 1/12  = 0.083
B: hits 0,  misses 10    qWith_B    = 1/12  = 0.083
   other 10 sessions, 10 outcomes     qWithout_B = 11/12 = 0.917

lift_A = (0.917 − 0.083) / (1 − 0.083) = +0.909    learned_A = 2 × 1 × 0.909 = +1.82
lift_B = (0.083 − 0.917) / 0.917       = −0.909    learned_B = −1.82

nEff = (10 × 10) / (10 + 10) = 5  for both

effective_A = (10 × 1 + 5 × 1.82) / 15 = +1.27
effective_B = (10 × 1 − 5 × 1.82) / 15 = +0.06
```

After twenty sessions, `A` counts 27% more than you said and `B` has all but vanished. With `priorEpisodes: 2` the same history gives `A` 1.58; with `50` it gives 1.07. These numbers are pinned by the test suite.

## Early-episode learning

The first confirmed episode does not move a signal's weight at all. After one session in which `A` was seen and the outcome followed, `A` has been present once and absent never: there is no session without it to compare against, `nEff` is 0, and `effective` equals `w₀` exactly. The same holds for the second and third confirmed sessions, and for however many it takes until a session happens without `A`.

Once there are sessions without it, the weight starts to move, and in the direction the contrast supports. One confirmed session with `A`, then five sessions with neither `A` nor the outcome: `qWith = 2/3`, `qWithout = 1/7`, `lift = 0.61`, `learned = 1.22 × w₀`, `nEff = (1 × 5) / 6 = 0.83`, and

```
effective = (10 × w₀ + 0.83 × 1.22 × w₀) / 10.83 = 1.017 × w₀
```

A small rise, because there is still only a little contrast; `priorEpisodes` sets how much contrast it takes before the user's history weighs as much as your guess. Nothing drifts after a single outcome, in either direction. (In 0.1.x the blend used the plain count of sessions with the signal, which let a single confirmed session pull the weight down by a factor `k / (k + 1)`; that is gone.)

## Signals present in every episode

A signal that fires in every session, like `app.opened`, keeps its initial weight exactly. Learning needs contrast, and a signal that has never been absent has no counterfactual: nothing in this user's history can say whether the outcome is more likely with it than without it. It still contributes its configured weight to p on every occurrence; it simply never learns. Give such signals a small weight, or none, and let the discriminating signals carry the intent.

## Forgetting

By default learned counts never decay: what the user did six months ago still counts as much as yesterday. Set `learning.halfLife` to let old hits and misses fade, typically with a half-life of months rather than days.

## Detecting an episode close

An episode closed between two states when the previous one had an episode open and the next one has a different one (or none):

```ts
prev.episode.startedAt !== null && next.episode.startedAt !== prev.episode.startedAt
```

[`episodeClosed(prev, next)`](/api/functions/episodeClosed) is that rule as a function. It is true across `endEpisode`, and across an `observe` whose event arrived after the idle gap of `episodeTimeout` (the old episode closes before the new event opens the next one). The misses an intent took from the close are `next.intents[x].episodes.misses - prev.intents[x].episodes.misses`, and the same difference on `next.intents[x].learned[signal].misses` tells you which signals took them; for an intent with `attribution` set the difference is 0 at the close, because its verdict waits. A natural use is to persist immediately when an episode closes, instead of waiting for a debounced save.

## What you have to do

Two things, and the first is the one people forget:

1. **Let episodes end.** Without `endEpisode` or `episodeTimeout`, nothing ever gets a miss, every seen signal looks perfectly predictive, and the base rate climbs to 100%. Set `episodeTimeout` and rely on it, on the web as on mobile, and call `endEpisode` on sign-out. Ending the episode on `pagehide` or on every app switch would split sessions (see [Using with frameworks](/guide/frameworks)).
2. **Emit the outcome event** with the exact name in `outcome`. It is an ordinary `observe()` call; nothing else is needed.

## Reference

- [`endEpisode`](/api/functions/endEpisode), [`episodeClosed`](/api/functions/episodeClosed), [`EngineConfig.episodeTimeout`](/api/interfaces/EngineConfig), [`IntentConfig.attribution`](/api/interfaces/IntentConfig), [`LearningConfig`](/api/interfaces/LearningConfig), [`SignalRecord`](/api/interfaces/SignalRecord), [`PendingEpisode`](/api/interfaces/PendingEpisode), [`EpisodeState`](/api/interfaces/EpisodeState).
