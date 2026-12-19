---
"@oracular/react": minor
---

**The store's default clock is the device clock again.** 0.3.0 made a monotonic timer anchored to saved history the default. Two things followed for every app that did not pass `now`. A user who returned after more than `maxResumeGap` (30 days) was held at the saved history, and stayed held on every later launch, because history then advances only by the time the app is open: evidence did not decay, cooldowns did not end, and `episodeTimeout` did not close a session across launches. And within one run the clock followed `performance.now()`, which does not count device sleep on every platform, so a tab left open overnight could see no time pass. The default is now `Date.now`, read at each call, as in 0.2.x: time away counts as it passed.

**What to do.** Nothing, for the default: remove a `now: Date.now` you added to work around 0.3.0 if you like. To keep the history clock, pass `clock: 'history'`; it is unchanged, limits included, and they are now written down in the README and on the Clocks page. `monotonicNow` and `maxResumeGap` belong to that clock and are a `TypeError` without `clock: 'history'`, so a store set up for it does not run on the other one without a word. `now`, when given, is still the clock whatever else is set.

`getClockStatus()` returns `'wall'` for the default clock (new), `'custom'` when `now` was supplied, and `'steady'` or `'held'` under `clock: 'history'`. `ClockStatus` gains `'wall'`; a `switch` over it needs the new case. State saved under 0.3.0 loads as it is. A store that 0.3.0 had held resumes at the device time: the next event closes the session `episodeTimeout` should have closed, and `settleOnLoad` does the same at load.
