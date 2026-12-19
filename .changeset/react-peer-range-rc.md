---
"@oracular/react": patch
---

**The peer range admits release candidates of `oracular` 1.0.** It was `>=0.18.0 <2`, and a range written that way does not match a prerelease: `npm install oracular@1.0.0-rc.0 @oracular/react` stopped with `ERESOLVE`. It is now `>=0.18.0 <2 || ^1.0.0-rc.0`, which accepts the same releases as before and the 1.0 release candidates. Nothing else changes.
