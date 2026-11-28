import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRecords, scanFindings, validateIndex, versionFrom, metadataVersion, immutableImage, promotionTags, validateLatestSource } from '../scripts/images.mjs';
import { signingIdentity } from '../scripts/signing-identity.mjs';

const repo = 'budget-buddy-org/budget-buddy-web-app';
const sha = 'a'.repeat(40), digest = 'sha256:' + 'b'.repeat(64);
const record = { image: 'ghcr.io/' + repo, version: '1.2.3', sourceSha: sha, sourceRef: 'refs/heads/main', platform: 'linux/amd64', digest };
test('digest handoff rejects mixed commits, versions, repositories, and duplicate platforms', () => {
  const records = [record, { ...record, platform: 'linux/arm64' }];
  assert.equal(validateRecords(records, repo, '1.2.3', sha).length, 2);
  for (const change of [{ sourceSha: 'c'.repeat(40) }, { version: '1.2.4' }, { image: 'ghcr.io/other/repo' }, { platform: 'linux/amd64' }, { digest: 'latest' }]) {
    assert.throws(() => validateRecords([record, { ...records[1], ...change }], repo, '1.2.3', sha));
  }
  assert.throws(() => validateRecords([record], repo, '1.2.3', sha));
  assert.equal(validateRecords([record], repo, '1.2.3', sha, 'linux/amd64').length, 1);
  assert.equal(versionFrom('version=1.2.3\n', 'gradle.properties'), '1.2.3');
  assert.throws(() => versionFrom('{"version":"1.2.3; echo unsafe"}', 'package.json'));
  assert.equal(immutableImage(record.image + '@' + digest), record.image + '@' + digest);
  assert.throws(() => immutableImage(record.image + ':latest'));
});
test('production metadata uses the release tag and candidates retain file-based versions', () => {
  assert.equal(metadataVersion({
    sourceRef: 'refs/tags/v2.3.4',
    versionFile: 'package.json',
    publish: true,
  }), '2.3.4');
  assert.equal(metadataVersion({
    sourceRef: 'main',
    versionFile: 'package.json',
    versionContents: '{"version":"4.19.2"}',
    publish: false,
  }), '4.19.2');
  assert.equal(metadataVersion({
    sourceRef: 'v1.16.0',
    versionFile: 'gradle.properties',
    versionContents: 'version=1.15.0\n',
    publish: true,
  }), '1.16.0');
  assert.throws(() => metadataVersion({
    sourceRef: 'main',
    versionFile: 'gradle.properties',
    publish: true,
  }), /matching release tag/);
});
test('one vulnerability gate applies to both apps and both architectures', () => {
  const report = severity => ({ SchemaVersion: 2, Results: [{ Vulnerabilities: [{ VulnerabilityID: 'CVE-fixture', Severity: severity, FixedVersion: '2.0' }] }] });
  for (const target of ['linux/amd64', 'linux/arm64']) {
    assert.equal(scanFindings(report('HIGH'), target).vulnerabilities.length, 1);
    assert.equal(scanFindings(report('CRITICAL'), target).vulnerabilities.length, 1);
    const unfixed = report('CRITICAL'); delete unfixed.Results[0].Vulnerabilities[0].FixedVersion;
    assert.equal(scanFindings(unfixed, target).vulnerabilities.length, 0);
    assert.equal(scanFindings({ SchemaVersion: 2, Results: [{ Secrets: [{ RuleID: 'fixture', Severity: 'CRITICAL' }] }] }, target).secrets.length, 1);
  }
  assert.throws(() => scanFindings({}, 'linux/amd64'));
  assert.throws(() => scanFindings(report('HIGH'), 'windows/amd64'));
});
test('index validation requires both real Linux platforms and binds source/version', () => {
  const index = { manifests: ['amd64', 'arm64'].map(architecture => ({ platform: { os: 'linux', architecture } })), annotations: { 'org.opencontainers.image.revision': sha, 'org.opencontainers.image.version': '1.2.3', 'com.github.actions.source-ref': 'refs/heads/main' } };
  validateIndex(index, sha, '1.2.3', 'refs/heads/main');
  assert.throws(() => validateIndex({ ...index, manifests: index.manifests.slice(1) }, sha, '1.2.3', 'refs/heads/main'));
  assert.throws(() => validateIndex(index, 'c'.repeat(40), '1.2.3', 'refs/heads/main'));
  assert.throws(() => validateIndex(index, sha, '1.2.3', 'refs/heads/other'));
  assert.throws(() => validateRecords([{ ...record, sourceRef: 'refs/heads/other' }], repo, '1.2.3', sha, 'linux/amd64', 'refs/heads/main'));
});
test('signature verification binds the reusable signer identity and the caller repository', () => {
  const claims = { iss: 'https://token.actions.githubusercontent.com', aud: 'sigstore', repository: repo, job_workflow_ref: 'budget-buddy-org/budget-buddy-workflows/.github/workflows/publish-image.yml@' + sha };
  assert.equal(signingIdentity(claims, repo), 'https://github.com/' + claims.job_workflow_ref);
  const legacyClaims = { ...claims, job_workflow_ref: 'budget-buddy-org/ci-workflows/.github/workflows/publish-image.yml@' + sha };
  assert.equal(signingIdentity(legacyClaims, repo), 'https://github.com/' + legacyClaims.job_workflow_ref);
  assert.throws(() => signingIdentity(claims, 'other/repository'));
  assert.throws(() => signingIdentity({ ...claims, job_workflow_ref: 'budget-buddy-org/other-workflows/.github/workflows/publish-image.yml@' + sha }, repo));
  assert.throws(() => signingIdentity({ ...claims, iss: 'https://untrusted.example' }, repo));
  assert.throws(() => signingIdentity({ ...claims, aud: 'other-audience' }, repo));
});
test('promotion is immutable, retries are idempotent, and old releases cannot roll aliases back', () => {
  assert.deepEqual(promotionTags(repo, '1.2.3', 'v1.2.3', '', digest), ['ghcr.io/' + repo + ':1.2.3', 'ghcr.io/' + repo + ':1.2', 'ghcr.io/' + repo + ':latest']);
  assert.equal(promotionTags(repo, '1.2.3', 'v1.2.3', digest, digest).length, 3);
  assert.deepEqual(promotionTags(repo, '1.2.3', 'v1.3.0', digest, digest), ['ghcr.io/' + repo + ':1.2.3']);
  assert.throws(() => promotionTags(repo, '1.2.3', 'v1.2.3', 'sha256:' + 'c'.repeat(64), digest));
});
test('latest metadata is restricted to the exact default-branch push commit', () => {
  const context = {
    eventName: 'push',
    ref: 'refs/heads/main',
    defaultBranch: 'main',
    sourceSha: sha,
    eventSha: sha,
    currentSha: sha,
    currentSha: sha,
  };
  assert.equal(validateLatestSource(context), undefined);
  for (const change of [
    { eventName: 'pull_request' },
    { eventName: 'push', ref: 'refs/heads/feature' },
    { eventName: 'push', ref: 'refs/tags/v1.2.3' },
    { eventName: 'push', defaultBranch: 'trunk' },
    { eventName: 'push', eventSha: 'c'.repeat(40) },
    { eventName: 'push', currentSha: 'c'.repeat(40) },
    { eventName: 'push', currentSha: 'c'.repeat(40) },
  ]) {
    assert.throws(() => validateLatestSource({ ...context, ...change }));
  }
});
