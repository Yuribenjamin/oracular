---
"oracular": patch
---

**Installing with Yarn 1 no longer warns about workspaces.** The repository root is both the `oracular` package and its npm workspace root, so the published `package.json` declared `workspaces`. Yarn 1 reads that field in an installed package and printed `warning Workspaces can only be enabled in private projects.` on every install of an app that depends on oracular, several times per install. Found by installing `1.0.0-rc.0` in a production app with Yarn 1.22; 0.19.0 does the same. The tarball's `package.json` is now the repository's without that field, and nothing else in the package changes.

**What to do.** Nothing: the warning goes away with the upgrade.
