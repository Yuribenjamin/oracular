// The manifest npm packs for `oracular`, without the field only this repository needs.
//
// The repository root is both the `oracular` package and the npm workspace root, so its
// package.json carries `workspaces`. Packed as it is, that field lands in the tarball, and Yarn 1
// reads it from the installed package and prints "Workspaces can only be enabled in private
// projects" on every install of an app that depends on oracular.
//
// `prepack` runs this with `strip`: the field is removed for the moment npm packs the directory,
// and the file as it was is kept next to it as package.json.orig. `postpack` runs it with
// `restore`, which puts that file back byte for byte.
//
// npm does not run `postpack` when the pack fails, so a failed pack leaves the stripped manifest
// and the copy behind. `node scripts/pack-manifest.mjs restore` puts the repository right, and
// the next `strip` does the same before it does anything else. Either one only replaces the
// manifest `strip` itself wrote: if package.json was edited in between, it stops and leaves both
// files for a person to choose from.
//
// One pack at a time: two packs of the root overlapping in one checkout share the copy, and the
// second could pack the field. Nothing here does that; the check, the publish rehearsal and the
// publish run one after another.
//
// Nothing else is removed: scripts and devDependencies are inert in an installed package.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const manifest = fileURLToPath(new URL('../package.json', import.meta.url));
/** The manifest as it was before `strip`; it exists only while a pack is running. */
export const BACKUP = `${manifest}.orig`;

/** The text npm packs: `original` without `workspaces`, or null when it declares none. */
function withoutWorkspaces(original) {
  const { workspaces, ...packed } = JSON.parse(original);
  return workspaces === undefined ? null : `${JSON.stringify(packed, null, 2)}\n`;
}

/** Writes through a temporary file, so a write that fails halfway leaves `path` as it was. */
function writeWhole(path, text) {
  const partial = `${path}.tmp`;
  try {
    writeFileSync(partial, text);
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

/** Puts the manifest back from the copy `strip` kept. Does nothing when there is no copy. */
export function restore() {
  if (!existsSync(BACKUP)) return;
  if (readFileSync(manifest, 'utf8') !== withoutWorkspaces(readFileSync(BACKUP, 'utf8'))) {
    throw new Error(
      'package.json was edited after a pack that did not finish, and package.json.orig holds the manifest from before that pack. Keep the one you want as package.json, with its workspaces field, and delete the other.',
    );
  }
  renameSync(BACKUP, manifest);
}

/** Keeps the manifest as package.json.orig and writes it without `workspaces`. */
export function strip() {
  restore();
  const original = readFileSync(manifest, 'utf8');
  const packed = withoutWorkspaces(original);
  if (packed === null) return;
  writeWhole(BACKUP, original);
  writeWhole(manifest, packed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  try {
    if (mode === 'strip') strip();
    else if (mode === 'restore') restore();
    else throw new Error('expected "strip" or "restore"');
  } catch (error) {
    console.error(`pack-manifest: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
