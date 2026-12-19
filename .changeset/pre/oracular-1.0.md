---
"oracular": major
---

**1.0: the API and the state format are commitments.** From this release a breaking change to an export, an option, the serialized state, the recorder format, the config schema, an error type or a `--json` report of the CLI needs a major, and nothing public is removed within one: [Stability and 1.0](https://yuribenjamin.github.io/oracular/guide/stability) has the rules. The state format changes only in a major: `STATE_VERSION` stays 4 for all of 1.x, so a state moves between any two 1.x releases in both directions. The size ceiling of 9 kB for the `oracular` entry is not raised within the major.

The API is the one 0.19.0 has. No export, option or report field is added or removed, `STATE_VERSION` stays 4 and `RECORD_VERSION` stays 1, and a state saved by any release since 0.1.0 loads as before. The engine's code is the code of 0.19.0: the two fixes under Patch Changes, which the release candidates brought, are in the published manifest.

**What to do.** Nothing in code. Move a `^0.19.0` range in `package.json` to `^1.0.0`. `@oracular/react` 0.5.1 and later accept `oracular` 1.x.
