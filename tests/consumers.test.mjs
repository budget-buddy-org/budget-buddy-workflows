import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consumers, checkConsumer, updateConsumer } from '../scripts/consumer-policy.mjs';
import { latestRelease, releaseCandidate, validatedRevision } from '../scripts/rollout-consumers.mjs';
const sha = 'a'.repeat(40), next = 'b'.repeat(40);
const versions = { node: '26.13.1', pnpm: '12.21.0' };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ci-policy-'));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  writeFileSync(join(root, '.github/workflows/ci.yml'), `jobs:\n  ci:\n    uses: budget-buddy-org/budget-buddy-workflows/.github/workflows/web-ci.yml@${sha}\n`);
  writeFileSync(join(root, '.node-version'), versions.node + '\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@12.21.0', scripts: { test: 'do-not-change' } }, null, 2));
  writeFileSync(join(root, 'pnpm-lock.yaml'), '    packageManagerDependencies:\n      pnpm:\n        specifier: 12.21.0\n        version: 12.21.0\n');
  writeFileSync(join(root, 'Dockerfile'), 'ARG NODE_VERSION=26.13.1\nFROM node:${NODE_VERSION}-alpine\n');
  return root;
}
test('consistency rejects mixed refs, floating refs and mismatched runtime metadata', () => {
  const root = fixture();
  try {
    assert.equal(checkConsumer(root, sha).references, 1);
    for (const ref of [next, 'main']) {
      writeFileSync(join(root, '.github/workflows/other.yml'), `uses: budget-buddy-org/budget-buddy-workflows/.github/actions/setup-node@${ref}\n`);
      assert.throws(() => checkConsumer(root, sha), /same library/);
    }
    rmSync(join(root, '.github/workflows/other.yml'));
    const app = checkConsumer(root, sha);
    assert.equal(app.node, versions.node);
    assert.equal(app.pnpm, versions.pnpm);
    writeFileSync(join(root, 'Dockerfile'), 'ARG NODE_VERSION=latest\n');
    assert.throws(() => checkConsumer(root, sha), /Docker/);
    rmSync(join(root, 'Dockerfile'));
    writeFileSync(join(root, 'pnpm-lock.yaml'), '');
    assert.throws(() => checkConsumer(root, sha), /lockfile/);
  } finally { rmSync(root, { recursive: true }); }
});
test('comments cannot satisfy the policy or cause an update to rewrite examples', t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, '.github/workflows/ci.yml');
  const ref = 'budget-buddy-org/budget-buddy-workflows/.github/actions/setup-node@';
  const example = `  # - uses: ${ref}${sha}\r\n`;
  writeFileSync(file, example);
  assert.throws(() => checkConsumer(root, sha), /no shared references/);

  const note = ` # previously ${ref}v2.0.0`;
  const step = revision => `  - uses: "${ref}${revision}"${note}\r\n`;
  writeFileSync(file, example + step(sha));
  assert.equal(checkConsumer(root, sha).references, 1);
  updateConsumer(root, next, 'v3.0.1');
  assert.equal(readFileSync(file, 'utf8'), example + step(next));
  assert.equal(checkConsumer(root, next).references, 1);
  assert.throws(() => checkConsumer(root, sha), /same library revision/);
});

test('consumer policy rejects references to the retired repository name', () => {
  const root = fixture();
  try {
    writeFileSync(join(root, '.github/workflows/ci.yml'), `uses: budget-buddy-org/ci-workflows/.github/workflows/web-ci.yml@${sha}\n`);
    assert.throws(() => checkConsumer(root, sha), /Every shared action\/workflow/);
  } finally { rmSync(root, { recursive: true }); }
});
test('shared revision updates preserve app runtime declarations and locks', () => {
  const root = fixture();
  try {
    const files = ['.node-version', 'package.json', 'pnpm-lock.yaml', 'Dockerfile'];
    const before = files.map(file => readFileSync(join(root, file), 'utf8'));
    updateConsumer(root, next, 'v3.0.0');
    assert.equal(checkConsumer(root, next).revision, next);
    assert.deepEqual(files.map(file => readFileSync(join(root, file), 'utf8')), before);
    assert.throws(() => updateConsumer(root, 'main'), /Invalid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('only the exact release commit passing main push validation is eligible', () => {
  const good = { head_sha: sha, head_branch: 'main', event: 'push', conclusion: 'success' };
  const runs = (...workflow_runs) => () => ({ workflow_runs });
  assert.equal(validatedRevision(sha, runs(good)), sha);
  assert.throws(() => validatedRevision('main', runs(good)), /Invalid/);
  assert.throws(() => validatedRevision(sha, runs()), /validation/);
  for (const change of [{ head_sha: next }, { head_branch: 'feature' }, { event: 'pull_request' }, { conclusion: 'failure' }, { conclusion: null }]) {
    assert.throws(() => validatedRevision(sha, runs({ ...good, ...change }, good)), /validation/);
  }
});

const release = { tag_name: 'v3.0.0', immutable: true, draft: false, prerelease: false, target_commitish: 'main' };
test('preflight requires immutability and validates main independently of the deployed version', () => {
  assert.throws(() => releaseCandidate(() => ({ enabled: false })), /Enable immutable/);
  const get = path => {
    if (path === 'immutable-releases') return { enabled: true };
    if (path === 'commits/main') return { sha: next };
    assert.ok(path.includes(`head_sha=${next}`));
    return { workflow_runs: [{ head_sha: next, head_branch: 'main', event: 'push', conclusion: 'success' }] };
  };
  assert.equal(releaseCandidate(get), next);
});

test('rollout and audit resolve the release tag even when main advances', () => {
  const get = path => {
    if (path === 'releases/latest') return release;
    if (path === 'commits/refs/tags/v3.0.0') return { sha };
    assert.equal(path, `actions/workflows/validate.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`);
    return { workflow_runs: [{ head_sha: sha, head_branch: 'main', event: 'push', conclusion: 'success' }] };
  };
  assert.deepEqual(latestRelease(get), { tag: 'v3.0.0', sha });
});

test('never fall back to main when the latest release is missing, mutable, or not stable', () => {
  assert.throws(() => latestRelease(() => { throw new Error('404'); }), /404/);
  for (const change of [
    { draft: true }, { prerelease: true }, { immutable: false }, { immutable: undefined },
    ...['main', 'v3', 'v3.1', 'v03.0.0', 'v3.1.0-beta.1', 'v3.0.0\nrevision=bad'].map(tag_name => ({ tag_name })),
  ]) {
    assert.throws(() => latestRelease(() => ({ ...release, ...change })), /immutable/);
  }
});

test('pin updates label new versions and preserve quotes, notes and already aligned pins', t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, '.github/workflows/ci.yml');
  const ref = 'budget-buddy-org/budget-buddy-workflows/.github/workflows/web-ci.yml@';
  writeFileSync(file, [
    `uses: ${ref}${sha}`,
    `uses: "${ref}${sha}" # v2.0.0`,
    `uses: ${ref}${sha} # keep this note`,
    `uses: ${ref}${next}`,
  ].join('\n'));
  assert.throws(() => updateConsumer(root, next, 'latest'), /stable/);
  updateConsumer(root, next, 'v3.0.0');
  const expected = [
    `uses: ${ref}${next} # v3.0.0`,
    `uses: "${ref}${next}" # v3.0.0`,
    `uses: ${ref}${next} # keep this note`,
    `uses: ${ref}${next}`,
  ].join('\n');
  assert.equal(readFileSync(file, 'utf8'), expected);
  updateConsumer(root, next, 'v3.0.0');
  assert.equal(readFileSync(file, 'utf8'), expected);
  assert.equal(checkConsumer(root, next).references, 4);
});

test('Gradle consumers can remove Node tooling without breaking coordinated updates', () => {
  const root = fixture();
  try {
    rmSync(join(root, '.node-version'));
    rmSync(join(root, 'package.json'));
    rmSync(join(root, 'pnpm-lock.yaml'));
    rmSync(join(root, 'Dockerfile'));
    assert.throws(() => checkConsumer(root, sha), /Only Gradle/);
    writeFileSync(join(root, 'build.gradle.kts'), '');
    writeFileSync(join(root, '.java-version'), 'latest');
    assert.throws(() => checkConsumer(root, sha), /JDK major/);
    writeFileSync(join(root, '.java-version'), '25\n');
    updateConsumer(root, next, 'v3.0.0');
    assert.deepEqual(checkConsumer(root, next), { revision: next, references: 1, java: '25' });
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'stale');
    assert.throws(() => checkConsumer(root, next), /obsolete lockfile/);
  } finally { rmSync(root, { recursive: true }); }
});

test('verification records keep literal library pins in dated historical sections', () => {
  const document = readFileSync(new URL('../docs/verification.md', import.meta.url), 'utf8');
  assert.ok(document.includes('/actions/workflows/audit-consumers.yml'));
  let historical = false;
  for (const line of document.split('\n')) {
    if (/^#{1,2} /.test(line)) historical = /^## Historical verification — \d{4}-\d{2}-\d{2}$/.test(line);
    if (!historical) assert.doesNotMatch(line, /\b[0-9a-f]{40}\b/i, 'Put immutable pins in dated Historical sections');
  }
});

test('audit checks out and checks every rollout consumer', () => {
  const audit = readFileSync(new URL('../.github/workflows/audit-consumers.yml', import.meta.url), 'utf8');
  const paths = audit.match(/for consumer in (.+); do/)[1].split(' ');
  for (const consumer of consumers) {
    const checkout = audit.split('repository: budget-buddy-org/' + consumer + '\n')[1];
    assert.ok(paths.includes(checkout.match(/path: (\S+)/)[1]));
  }
});

test('runtime resolution keeps application and shared tools independent', t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shared = JSON.parse(readFileSync('runtime-versions.json', 'utf8'));
  function resolveTools(dir) {
    const output = join(root, 'outputs');
    writeFileSync(output, '');
    execFileSync(process.execPath, ['scripts/tool-versions.mjs'], {
      env: { ...process.env, PROJECT_DIRECTORY: dir, GITHUB_OUTPUT: output },
    });
    return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
  }
  assert.deepEqual(resolveTools(root), { ...shared, ...versions });
  for (const dir of ['', 'release', 'tests/fixtures/node']) {
    assert.deepEqual(resolveTools(dir), shared);
  }
  // Contracts uses both toolchains and has no Dockerfile.
  rmSync(join(root, 'Dockerfile'));
  writeFileSync(join(root, 'build.gradle.kts'), '');
  writeFileSync(join(root, '.java-version'), '25');
  writeFileSync(join(root, '.node-version'), '24.18.0');
  writeFileSync(join(root, 'package.json'), '{"packageManager":"pnpm@12.21.0+sha512.abc"}');
  const app = checkConsumer(root, sha);
  assert.deepEqual(app, { revision: sha, references: 1, java: '25', node: '24.18.0', pnpm: versions.pnpm });
  assert.deepEqual(resolveTools(root), { ...shared, node: app.node, pnpm: app.pnpm });
});

test('project versions must be exact and match the local lock and Docker defaults', t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.node-version'), '26');
  assert.throws(() => checkConsumer(root, sha), /exact Node/);
  writeFileSync(join(root, '.node-version'), '26.15.1');
  assert.throws(() => checkConsumer(root, sha), /Docker/);
  writeFileSync(join(root, '.node-version'), versions.node);
  writeFileSync(join(root, 'package.json'), '{"packageManager":"pnpm@latest"}');
  assert.throws(() => checkConsumer(root, sha), /exact pnpm/);
  writeFileSync(join(root, 'package.json'), '{"packageManager":"pnpm@12.22.0"}');
  assert.throws(() => checkConsumer(root, sha), /lockfile/);
});
