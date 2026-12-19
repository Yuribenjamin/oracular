---
"@oracular/react": minor
---

**The store's history clock is deprecated.** `clock: 'history'`, `monotonicNow` and `maxResumeGap` are marked `@deprecated` and go away in a later minor, with the `'steady'` and `'held'` values of `getClockStatus()`. Nothing changes at runtime in this release: a store that passes them works as before.

The clock holds at the saved history after an absence longer than `maxResumeGap`, and stays held on every later launch; it follows `performance.now()`, which does not count device sleep on every platform; and it cannot tell a wrong date inside its bound from a real absence. The engine already absorbs a device clock that steps backwards, which leaves the history clock little to protect against.

**What to do.** Remove the three options. The default is the device clock. If the device clock cannot be trusted where your app runs, pass `now` with a time source you trust more, a server-synced one for instance.
