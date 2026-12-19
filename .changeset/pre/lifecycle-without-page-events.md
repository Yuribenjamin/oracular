---
"@oracular/react": patch
---

**`useIntent` and `IntentProvider` no longer throw where `window` or `document` exists without events.** The lifecycle checked only that both names were defined before calling `addEventListener` on them. React Native as it is has no `document`, and mounted fine; with a polyfill that defines `document` as a plain object, the mount threw `TypeError: window.addEventListener is not a function`. Each of the two is now listened to only if it can be. The store still loads on mount and flushes on unmount, and on React Native `flushOnBackground` remains what saves when the app leaves the foreground.

**What to do.** Nothing.
