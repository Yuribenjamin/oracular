---
"oracular": patch
"@oracular/react": patch
---

**React Native: one build, whatever the app writes.** The export maps of both packages gain a `react-native` condition that points at the CommonJS build. Metro chooses a build per statement: `import` took the ESM build and `require` the CommonJS one, so an app that used both bundled two copies of each package, and for `@oracular/react` two contexts, with a provider from one copy invisible to the hooks of the other. Seen in the Android export of a production app: one `require` next to the imports put four files in the bundle where there had been two. With the condition, Metro on iOS and Android, Jest's React Native environment and TypeScript under Expo's tsconfig all resolve the one build. Node and web bundlers do not assert the condition and resolve as before; so does a web target built by Metro.

**What to do.** Nothing. On iOS and Android the bundle now holds the CommonJS build where it held the ESM one; both come from the same source.
