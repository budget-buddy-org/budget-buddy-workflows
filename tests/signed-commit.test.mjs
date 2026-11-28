import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signedCommit } from '../scripts/signed-commit.mjs';

test('the signing request binds the parent and exact staged tree, and requires verification', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'signed-commit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.org');
  git('config', 'user.name', 'fixture');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(cwd, 'old'), 'remove');
  git('add', 'old');
  git('commit', '-qm', 'base');
  const parent = git('rev-parse', 'HEAD');
  const baseTree = git('rev-parse', 'HEAD^{tree}');
  unlinkSync(join(cwd, 'old'));
  const bytes = Buffer.from([0, 1, 255]);
  writeFileSync(join(cwd, 'new file'), bytes);
  git('add', '-A');
  const tree = git('write-tree');
  const blob = git('rev-parse', ':new file');
  writeFileSync(join(cwd, 'new file'), 'unstaged');
  const oid = git('commit-tree', tree, '-p', parent, '-m', 'fixture');
  let verified = true;
  const api = (endpoint, body) => {
    switch (endpoint) {
      case 'repos/org/repo/git/blobs':
        assert.deepEqual(body, { content: bytes.toString('base64'), encoding: 'base64' });
        return { sha: blob };
      case 'repos/org/repo/git/trees':
        assert.deepEqual(body, { base_tree: baseTree, tree: [
          { path: 'new file', mode: '100644', type: 'blob', sha: blob },
          { path: 'old', mode: '100644', type: 'blob', sha: null },
        ] });
        return { sha: tree };
      case 'repos/org/repo/git/commits':
        assert.deepEqual(body, { parents: [parent], tree, message: 'fixture' });
        return { sha: oid, verification: { verified, reason: verified ? 'valid' : 'unsigned' } };
      default: assert.fail(endpoint);
    }
  };
  assert.equal(signedCommit(cwd, 'org/repo', 'fixture', api), oid);
  verified = false;
  assert.throws(() => signedCommit(cwd, 'org/repo', 'fixture', api), /did not verify/);
  assert.equal(git('rev-parse', 'HEAD'), parent);
});
