'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { analyze, footprint, integrationLedger, enforceReleaseBudget, verifyTitle, PERMISSION_FILE_COUNT } = require('./check-personalize-hooks.cjs');

test('the mandatory base embeds the complete pinned permissions patch', () => {
  const dir = path.resolve(__dirname, '../../patches');
  const names = ['FinalPERSONALIZE.patch', 'FinalPersonalizeX.patch', 'FinalPersonalizeS.patch', 'FinalPersonalizeR.patch'];
  const patches = Object.fromEntries(names.map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]));
  const permissions = readFileSync(path.join(dir, 'HarnessPermissions.base.patch'), 'utf8');
  for (const patch of Object.values(patches))
    assert.doesNotMatch(patch, /^diff --git a\/packages\/(?:app|desktop)\//m, 'CLI builds must not patch desktop code');
  assert.doesNotMatch(permissions, /^diff --git a\/packages\/core\/test\/(?:session-cwd|shell-restart)\.test\.ts /m);
  assert.doesNotMatch(permissions, /^- +(?:function request\(|const create = \(request: Request|const blocked = \()/m,
    'stock permission request construction, cancellation and blocked errors stay upstream');
  // CI ships the pinned checker and patches, not the local generator's receipt.
  assert.equal(analyze(patches, undefined, permissions).permissionFiles, PERMISSION_FILE_COUNT);
  const stripped = Object.fromEntries(Object.entries(patches).map(([name, patch]) => [
    name, patch.split(/(?=^diff --git )/m).filter((section) =>
      !section.startsWith('diff --git a/packages/cli/script/build.ts b/packages/cli/script/build.ts\n')).join(''),
  ]));
  assert.throws(() => analyze(stripped, undefined, permissions), /does not load the owned module boundaries/);
  assert.throws(
    () => analyze({ ...patches, 'FinalPERSONALIZE.patch': patches['FinalPERSONALIZE.patch'].slice(0, -1) }, undefined, permissions),
    /permissions are missing or altered/,
  );
  assert.throws(() => analyze(patches, undefined, permissions + '\n'), /permissions patch checksum mismatch/);
});

test('mandatory additions cannot also be delivered by an ordinary owned patch', () => {
  const dir = path.resolve(__dirname, '../../patches');
  const base = readFileSync(path.join(dir, 'FinalPERSONALIZE.patch'), 'utf8');
  const permissions = readFileSync(path.join(dir, 'HarnessPermissions.base.patch'), 'utf8');
  const section = permissions.split(/(?=^diff --git )/m).find((entry) => entry.includes('\n--- /dev/null\n'));
  assert.ok(section);
  assert.throws(() => analyze({ 'FinalPERSONALIZE.patch': base, extra: section }, undefined, permissions),
    /Duplicate owned file across mandatory permissions:/);
});

test('the full footprint cannot hide permission and title edits behind the bootstrap budget', () => {
  const dir = path.resolve(__dirname, '../../patches');
  const names = ['FinalPERSONALIZE.patch', 'FinalPersonalizeX.patch', 'FinalPersonalizeS.patch',
    'FinalPersonalizeR.patch', 'SessionTitleNaming.patch'];
  const patches = Object.fromEntries(names.map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]));
  const actual = footprint(patches);
  assert.ok(actual.files > 1);
  assert.ok(actual.hunks > 3);
  const cli = spawnSync(process.execPath, [path.join(__dirname, 'check-personalize-hooks.cjs')], { encoding: 'utf8' });
  assert.ifError(cli.error);
  assert.match(cli.stdout, /FULL release upstream footprint/);
  assert.doesNotThrow(() => enforceReleaseBudget(patches));
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /every upstream file has at most 3/);
  // Always exercise rejection, including after the real stack becomes compliant.
  const offending = { ...patches, fixture: hook('packages/core/test/session-title.test.ts', 4) };
  assert.throws(() => enforceReleaseBudget(offending), /packages\/core\/test\/session-title.test.ts/);
});

test('mandatory title integrity and both title targets are protected', () => {
  const source = readFileSync(path.resolve(__dirname, '../../patches/SessionTitleNaming.patch'), 'utf8');
  verifyTitle(source);
  assert.throws(() => verifyTitle(source + '\n'), /title patch checksum/);
  const removed = source.split(/(?=^diff --git )/m).slice(0, 1).join('');
  assert.throws(() => verifyTitle(removed), /title patch checksum/);
  const hash = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
  assert.throws(() => verifyTitle(removed, undefined, hash(removed)), /Missing mandatory title target/);
  const unrelated = source + hook('packages/core/src/unrelated.ts', 1);
  assert.throws(() => verifyTitle(unrelated, undefined, hash(unrelated)), /Unexpected mandatory title target/);
});

const ALLOWED = 'packages/cli/script/build.ts';
const MANIFEST = JSON.stringify({ modules: [] });
const SHIM = 'export {}';

const hook = (file, count) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n` +
  Array.from({ length: count }, (_, i) => `@@ -${i + 1},1 +${i + 1},1 @@\n-old\n+new\n`).join('');
const hookWith = (file, body) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n context\n-old\n+${body}\n`;
const owned = (file, body) => `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,1 @@\n+${body}\n`;
const ownedLines = (file, lines) =>
  `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n` +
  lines.map((line) => `+${line}`).join('\n') + '\n';
const manifestSection = () => owned('.personalize/manifest.json', MANIFEST);
const shimSection = () => owned('.personalize/build.mjs', SHIM);

test('only the small CLI build integration may touch upstream', () => {
  assert.deepEqual(analyze({ core: hook(ALLOWED, 2) }), { files: 1, hunks: 2, owned: 0 });
  assert.throws(() => analyze({ core: hook('packages/core/src/session/model-request.ts', 1) }), /Forbidden upstream edit/);
});

test('hook points are counted across every patch, not per patch', () => {
  assert.throws(() => analyze({ core: hook(ALLOWED, 3), extra: hook(ALLOWED, 1) }), /Maximum three/);
});

test('many files may each use three points, including permissions, titles and upstream tests', () => {
  const base = hook(ALLOWED, 1) + hook('packages/core/src/permission.ts', 1);
  const title = hook('packages/core/src/session/title.ts', 1);
  assert.deepEqual(enforceReleaseBudget({ base, title }), { files: 3, hunks: 3 });
  for (const file of ['packages/core/test/permission.test.ts', 'packages/core/test/session-title.test.ts',
    'packages/schema/src/permission.ts']) {
    assert.deepEqual(enforceReleaseBudget({ base, title, extra: hook(file, 3) }), { files: 4, hunks: 6 });
    assert.throws(() => enforceReleaseBudget({ base, title, extra: hook(file, 4) }), (error) =>
      error.message.includes(`${file}: 4 points (4 edit hunks + 0 module boundary)`));
  }
  assert.throws(() => enforceReleaseBudget({ base: hook(ALLOWED, 4) }),
    /packages\/cli\/script\/build.ts: 4 points/);
  const many = Array.from({ length: 20 }, (_, i) => hook(`upstream/file-${i}.ts`, 3)).join('');
  assert.deepEqual(enforceReleaseBudget({ many }), { files: 20, hunks: 60 });
});

test('points in one file accumulate across patches, including mandatory segments', () => {
  assert.throws(() => enforceReleaseBudget({
    'FinalPERSONALIZE.patch': hook(ALLOWED, 3) + hook('packages/core/src/permission.ts', 3),
    extra: hook('packages/core/src/permission.ts', 1),
    'SessionTitleNaming.patch': owned('packages/core/test/personalize-title.test.ts', 'export {}'),
  }), /packages\/core\/src\/permission.ts: 4 points/);
});

test('manifest boundaries count alongside textual edits to the same upstream file', () => {
  const targets = ['permission', 'shell', 'title', 'ui'];
  const manifest = owned('.personalize/manifest.json', JSON.stringify({
    modules: targets.map((name) => ({ target: `upstream/${name}.ts`, factory: `owned/${name}.ts`, exports: ['node'] })),
  }));
  assert.doesNotThrow(() => enforceReleaseBudget({ base: manifest }));
  const one = owned('.personalize/R.json', JSON.stringify({
    modules: [{ target: 'upstream/permission.ts', factory: 'owned/permission.ts', exports: ['node'] }],
  }));
  assert.doesNotThrow(() => enforceReleaseBudget({ base: hook(ALLOWED, 3), extra: one }));
  assert.doesNotThrow(() => enforceReleaseBudget({ base: hook('upstream/permission.ts', 2), extra: one }));
  assert.throws(() => enforceReleaseBudget({ base: hook('upstream/permission.ts', 3), extra: one }),
    /upstream\/permission.ts: 4 points \(3 edit hunks \+ 1 module boundary\)/);
  assert.deepEqual(integrationLedger({ base: manifest, extra: one }).find((entry) => entry.file === 'upstream/permission.ts'),
    { file: 'upstream/permission.ts', hunks: 0, injections: 1, points: 1 });
});

test('one registration per target per manifest, at most three across the stack', () => {
  const target = 'packages/core/src/plugin/internal.ts';
  const manifest = (name, ...factories) => owned(`.personalize/${name}.json`,
    JSON.stringify({ modules: factories.map((factory) => ({ target, factory, exports: ['list'] })) }));
  assert.throws(() => enforceReleaseBudget({ base: manifest('manifest', 'skill.ts', 'websearch.ts') }), /duplicate target/);
  const stack = { base: manifest('manifest', 'skill.ts'), r: manifest('R', 'tools.ts'), s: manifest('S', 'science.ts') };
  assert.doesNotThrow(() => enforceReleaseBudget(stack));
  assert.throws(() => enforceReleaseBudget({ ...stack, x: manifest('X', 'extra.ts') }), /more than 3 manifest registrations/);
});

test('widened diff context cannot disguise separate integration points', () => {
  const file = 'upstream/widened.ts';
  const changes = Array.from({ length: 4 }, () => '-old\n+new\n').join(' context\n'.repeat(7));
  const patch = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,25 +1,25 @@\n${changes}`;
  assert.throws(() => enforceReleaseBudget({ patch }), /upstream\/widened.ts: 4 points/);
});

test('owned modules do not consume upstream hook points', () => {
  assert.deepEqual(analyze({ core: hook(ALLOWED, 2), r: owned('packages/core/src/personalize/tools.ts', 'export const tools = []') }),
    { files: 1, hunks: 2, owned: 1 });
});

test('duplicate owned files cannot disguise overlapping modifications', () => {
  const addition = owned('.personalize/example.ts', 'export {}');
  assert.throws(() => analyze({ core: addition, extra: addition }), /Duplicate owned file/);
});

test('manifest factories must actually be delivered by the patch set', () => {
  const manifest = JSON.stringify({ modules: [{ target: 'stock.ts', factory: 'missing.ts', exports: ['value'] }] });
  assert.throws(() => analyze({ core: owned('.personalize/manifest.json', manifest) }), /Missing owned runtime module/);
});

test('path traversal is never accepted as an owned module', () => {
  assert.throws(() => analyze({ core: owned('../outside.ts', 'export {}') }), /unsafe path/);
});

test('renames and backslash paths are rejected before any rule applies', () => {
  assert.throws(() => analyze({ core: 'diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b\n' }),
    /renames are not allowed/);
  assert.throws(() => analyze({ core: owned('evil\\path.ts', 'export {}') }), /unsafe path/);
});

test('malformed new-file sections fail loudly instead of yielding a partial body', () => {
  const malformed =
    `diff --git a/bad.ts b/bad.ts\nnew file mode 100644\n--- /dev/null\n+++ b/bad.ts\n@@ -0,0 +1,2 @@\n+export {}\n context line\n`;
  assert.throws(() => analyze({ core: malformed }), /malformed new-file diff/);
});

test('invalid manifest JSON reports the manifest, not a raw SyntaxError', () => {
  assert.throws(() => analyze({ r: owned('.personalize/R.json', '{oops') }), /Invalid JSON in \.personalize\/R\.json/);
  assert.throws(() => analyze({ core: owned('.personalize/manifest.json', 'not json') }), /Invalid JSON/);
});

test('a delivered manifest requires the build shim that loads it', () => {
  assert.throws(() => analyze({ core: manifestSection() }), /Missing owned build shim/);
  assert.throws(() => analyze({ core: manifestSection() + shimSection() }), /does not load the owned module boundaries/);
});

test('the allowed build hook must load the owned module boundaries', () => {
  const base = manifestSection() + shimSection();
  assert.throws(() => analyze({ core: base + hookWith(ALLOWED, 'unrelated edit') }), /does not load the owned module boundaries/);
  assert.deepEqual(
    analyze({ core: base + hookWith(ALLOWED, 'import { PersonalizeBuild } from "../../../.personalize/build.mjs"') }),
    { files: 1, hunks: 1, owned: 2 }
  );
});

test('new-file body lines starting with "++" survive extraction and still get checked', () => {
  const root = path.join(tmpdir(), 'opencode');
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'personalize-check-'));
  try {
    writeFileSync(path.join(directory, 'stock.ts'), 'export const visible = 1\n');
    const manifest = owned('.personalize/manifest.json',
      JSON.stringify({ modules: [{ target: 'stock.ts', factory: 'owned.ts', exports: [] }] }));
    // '++ ' body lines encode to '+++ ' in the diff; a naive header filter drops them.
    const broken = ownedLines('owned.ts', ['export const decorate = (stock) => ({})', '++ stock.hidden']);
    assert.throws(() => analyze({ core: manifest + broken }, directory), /non-public export: stock\.ts#hidden/);
    const good = ownedLines('owned.ts', ['export const decorate = (stock) => ({})', '++ stock.visible']);
    assert.deepEqual(analyze({ core: manifest + good + shimSection() + hookWith(ALLOWED, 'PersonalizeBuild') }, directory), { files: 1, hunks: 1, owned: 3 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the CLI refuses to silently pass when the mandatory patch is missing', () => {
  const root = path.join(tmpdir(), 'opencode');
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'personalize-check-'));
  try {
    const result = spawnSync(process.execPath,
      [path.join(__dirname, 'check-personalize-hooks.cjs'), '--patches', directory],
      { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing mandatory patch/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('context-provider destructuring exports the alias, including multiline bindings', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'opencode', 'personalize-exports-'));
  try {
    writeFileSync(path.join(directory, 'stock.ts'), 'export const {\n  use: useClient,\n  provider: ClientProvider,\n} = context()\n');
    const fixture = (name) => owned('.personalize/manifest.json', JSON.stringify({ modules: [
      { target: 'stock.ts', factory: 'owned.ts', exports: [name] },
    ] })) + owned('owned.ts', `export const decorate = (stock) => ({ ${name}: stock.${name} })`) + shimSection() + hookWith(ALLOWED, 'PersonalizeBuild');
    assert.doesNotThrow(() => analyze({ core: fixture('ClientProvider') }, directory));
    assert.doesNotThrow(() => analyze({ core: fixture('useClient') }, directory));
    assert.throws(() => analyze({ core: fixture('provider') }, directory), /Public export changed/);
    assert.throws(() => analyze({ core: fixture('missing') }, directory), /Public export changed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
