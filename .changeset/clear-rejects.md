---
"@oracular/react": patch
---

**`clear()` rejects when a subscriber throws, instead of throwing.** `store.clear()` returns a promise, and a subscriber that threw when the fresh state was announced made the call itself throw before any promise existed: `store.clear().catch(report)` never reached its handler, and the caller had nothing to wait on for the removal that was still under way. The error now rejects the returned promise, once the removal has settled, as it already did for `load()`. The key is removed and the state is fresh either way, and a storage failure is still reported through `onError(error, 'clear')` without rejecting. Inside an `async` function with `await` nothing changes.
