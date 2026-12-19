// Which build each entry point resolves to through the package's own `exports` map, by the
// conditions a runtime asserts. Run from the package's directory with the specifiers to check:
//
//   node scripts/smoke-conditions.mjs oracular oracular/presets oracular/inspect
//
// Node and web bundlers assert `import` or `require` and get the ESM or the CommonJS build.
// React Native's tools also assert `react-native`: Metro on iOS and Android (which picks
// `import` or `require` per statement, so an app that writes both would otherwise bundle both
// builds), Jest's React Native environment, and TypeScript under Expo's tsconfig. There, every
// statement must land on the one CommonJS build. Node's own resolver stands in for them here:
// it reads the same map, with the condition given by `--conditions`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const specifiers = process.argv.slice(2);
assert.ok(specifiers.length > 0, 'usage: node smoke-conditions.mjs <specifier>...');

/** Resolves `specifier` in a child Node, as an `import` or a `require`, under extra conditions. */
function resolve(specifier, kind, conditions) {
  const flags = conditions.map((c) => `--conditions=${c}`);
  const name = JSON.stringify(specifier);
  const args =
    kind === 'import'
      ? [
          ...flags,
          '--input-type=module',
          '-e',
          `console.log(typeof import.meta.resolve === 'function' ? import.meta.resolve(${name}) : 'unavailable')`,
        ]
      : [...flags, '-p', `require.resolve(${name})`];
  return execFileSync(process.execPath, args, { encoding: 'utf8' }).trim();
}

const expected = [
  // conditions, the statement, the build it must land on
  [[], 'import', '.js'],
  [[], 'require', '.cjs'],
  [['react-native'], 'import', '.cjs'],
  [['react-native'], 'require', '.cjs'],
];

let skipped = false;
for (const specifier of specifiers) {
  for (const [conditions, kind, extension] of expected) {
    const resolved = resolve(specifier, kind, conditions);
    if (resolved === 'unavailable') {
      // import.meta.resolve: Node ≥ 18.19.
      skipped = true;
      continue;
    }
    const label = `${kind} of '${specifier}'${conditions.length > 0 ? ` under ${conditions.join(', ')}` : ''}`;
    assert.ok(/[\\/]dist[\\/][a-z]+\.c?js$/.test(resolved), `${label} → ${resolved}`);
    assert.ok(resolved.endsWith(extension), `${label} must be a ${extension} build → ${resolved}`);
  }
}
if (skipped) console.log('import.meta.resolve unavailable on this Node; skipped the import checks');
console.log(`smoke ok (conditions: ${specifiers.join(', ')}, node ${process.version})`);
