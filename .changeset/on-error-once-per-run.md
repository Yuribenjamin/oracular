---
"@oracular/react": minor
---

**`onError` is called once for a run of failures, not once per attempt.** The store retries a failed read at the next save, and a storage that is blocked or full fails again every time. A custom `onError` was called on each of those attempts: in a trial in a production portal, one call per user action for as long as the browser's storage stayed unavailable, which is one error report per click for an app that sends `onError` to its error tracker. `'load'`, `'save'` and `'clear'` are now each reported at their first failure and again only after that phase has worked once. `'parse'` is unchanged: once per stored content that cannot be parsed. The built-in development warning follows the same rule; it used to fire once per phase for the life of the store.

**What to do.** Nothing if `onError` logs or reports. An app that counted the calls to measure how often storage fails now counts runs of failures; `store.getStatus()` still says `'failed'` for as long as a read keeps failing.
