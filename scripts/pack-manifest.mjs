// The manifest npm packs for `oracular`, without the field only this repository needs.
//
// The repository root is both the `oracular` package and the npm workspace root, so its
// package.json carries `workspaces`. Packed as it is, that field lands in the tarball, and Yarn 1
// reads it from the installed package and prints "Workspaces can only be enabled in private
// projects" on every install of an app that depends on oracular.
//
// `prepack` runs this with `strip`: the field is removed for the moment npm packs the directory,
// and the file as it was is kept next to it. `postpack` runs it with `restore`, which puts that
// file back byte for byte. A pack that dies between the two leaves the copy behind; the next
// `strip` restores from it before it does anything else, so the repository heals on the next pack
// and a stripped manifest is never taken for the original.
//
// Nothing else is removed: scripts and devDependencies are inert in an installed package.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const manifest = fileURLToPath(new URL('../package.json', import.meta.url));
/** The manifest as it was before `strip`; it exists only while a pack is running. */
export const BACKUP = `${manifest}.orig`;

function restore() {
  if (existsSync(BACKUP)) renameSync(BACKUP, manifest);
}

function strip() {
  restore();
  const original = readFileSync(manifest, 'utf8');
  const { workspaces, ...packed } = JSON.parse(original);
  if (workspaces === undefined) return;
  writeFileSync(BACKUP, original);
  writeFileSync(manifest, `${JSON.stringify(packed, null, 2)}\n`);
}

const mode = process.argv[2];
if (mode === 'strip') strip();
else if (mode === 'restore') restore();
else {
  console.error('pack-manifest: expected "strip" or "restore"');
  process.exit(1);
}
