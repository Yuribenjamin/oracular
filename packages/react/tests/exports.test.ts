import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as api from '../src';

// A path, not a URL object: under the jsdom environment `URL` is jsdom's, which fs rejects.
const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
);

describe('@oracular/react packaging', () => {
  it('exports exactly the documented surface', () => {
    expect(Object.keys(api).sort()).toStrictEqual([
      'IntentProvider',
      'asyncStorageAdapter',
      'createIntentStore',
      'flushOnBackground',
      'localStorageAdapter',
      'mmkvAdapter',
      'useIntent',
      'useIntentContext',
      'useIntentSelector',
      'useIntentStore',
      'usePrediction',
    ]);
  });

  it('mirrors the root exports map condition for condition, and declares only peers', () => {
    expect(Object.keys(pkg.exports)).toStrictEqual(['.', './package.json']);
    expect(pkg.exports['.']).toStrictEqual({
      'react-native': { types: './dist/index.d.cts', default: './dist/index.cjs' },
      import: { types: './dist/index.d.ts', default: './dist/index.js' },
      require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
      default: './dist/index.cjs',
    });
    // Key order is the contract: react-native first, so that Metro lands every statement of a
    // React Native app on one build, and with it one context.
    expect(Object.keys(pkg.exports['.'])).toStrictEqual([
      'react-native',
      'import',
      'require',
      'default',
    ]);
    expect(pkg.dependencies).toBeUndefined();
    // The second alternative is for the 1.0 release candidates: a range without a prerelease in it
    // does not match `1.0.0-rc.0`, and npm then refuses to install this package next to one.
    expect(pkg.peerDependencies).toStrictEqual({
      oracular: '>=0.18.0 <2 || ^1.0.0-rc.0',
      react: '>=18',
    });
    expect(pkg.files).toStrictEqual(['dist', 'README.md', 'CHANGELOG.md', 'LICENSE']);
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.publishConfig).toStrictEqual({ access: 'public' });
  });
});
