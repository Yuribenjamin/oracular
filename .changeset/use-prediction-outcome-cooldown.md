---
"@oracular/react": patch
---

**`usePrediction` honours `outcomeCooldown`.** The hook takes `RevealOptions` and passed four of its five options on to `predict`. `outcomeCooldown`, in the core since 0.14.0, was dropped, so `usePrediction(store, intent, { outcomeCooldown: 0 })` still reported the outcome's cooldown in `suppressedUntil`, exactly as with no options. It is passed on now, and a test holds every option of `RevealOptions` against `predict`, so an option the core adds later cannot be missed the same way. The store's `reveal` and the functions `useIntent` returns always passed the options through whole.
