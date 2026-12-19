---
"@oracular/react": patch
---

**`observe(event)` replays the event as it was.** An event passed to `store.observe` before the stored state had finished loading was kept by reference for the replay, so a caller that reused or changed the object before the read settled replayed a different name or time onto the loaded state than the one the state in memory had received. The event's `name` and `at` are now read when the call is accepted, into an event of the store's own; `props`, which the engine checks and never reads, is carried as the object it was. `track` builds its own event and was never affected.
