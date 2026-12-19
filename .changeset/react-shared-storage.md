---
"@oracular/react": minor
---

**Tabs that share a `localStorage` key no longer write over each other.** Every tab held its own copy of the state and saved it whole, so the last tab to save erased what the others had recorded since it loaded, and a nudge revealed in one tab was unknown to the next, which could show it again inside the cooldown. With `localStorageAdapter` the store now reads the key again before each write: if another tab wrote since, it takes that state in, replays its own unsaved operations on top, and writes the result, synchronously, the `pagehide` flush included. While it has subscribers it follows the browser's `storage` event, the hook reads once more when the page comes back into view, and `reveal` reads the key before it decides and writes the reveal at once.

**What to do.** Nothing with `localStorageAdapter`. `asyncStorageAdapter` and `mmkvAdapter` are unchanged: no extra reads on React Native. A custom adapter opts in by implementing the new optional `PersistAdapter.subscribe(changed)` next to a synchronous `load`. On shared storage, `load()` on a store that has loaded now reads again and takes in what the others wrote, where it was a no-op.

**What it does not cover.** Two tabs that write in the same instant can still lose the last events of one: `localStorage` has no compare-and-write. During a deploy, a tab on the old code and one on the new each save under their own config, so what only one declares is dropped when the other saves. Two stores on one key in the same page merge on write and do not follow each other; share one store.

The size budgets go to 3.2 kB for the hook and adapter path and 3.9 kB for all exports (measured 2.93 and 3.60 kB minified and gzipped).
