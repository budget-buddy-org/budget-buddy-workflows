import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';

const require = createRequire(resolve('tests/fixtures/node/package.json'));
const { load } = require('js-yaml');
const workflow = name => load(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));

test('release and dependency write privileges cannot run automatically for PRs', () => {
  const release = workflow('release');
  const expression = release.jobs.release.if.replaceAll('inputs.dry-run', "inputs['dry-run']");
  const allowed = new Function('github', 'inputs', `return (${expression});`);
  for (const event of ['pull_request', 'pull_request_target', 'issue_comment']) {
    for (const dry of [true, false]) assert.equal(allowed({ event_name: event, ref: 'refs/heads/main' }, { 'dry-run': dry }), false);
  }
  assert.equal(allowed({ event_name: 'push', ref: 'refs/heads/main' }, { 'dry-run': false }), true);
  assert.equal(allowed({ event_name: 'push', ref: 'refs/heads/feature' }, { 'dry-run': false }), false);
  assert.equal(allowed({ event_name: 'workflow_dispatch', ref: 'refs/heads/feature' }, { 'dry-run': true }), true);
  assert.equal(allowed({ event_name: 'workflow_dispatch', ref: 'refs/heads/main' }, { 'dry-run': false }), false);
  assert.deepEqual(release.permissions, { contents: 'read', packages: 'read' });
  assert.deepEqual(Object.keys(release.on.workflow_call.secrets).sort(), ['RELEASE_BOT_ID', 'RELEASE_BOT_PRIVATE_KEY']);
  const dependency = workflow('gradle-dependency-submission');
  const submit = new Function('github', `return (${dependency.jobs['dependency-submission'].if});`);
  assert.equal(submit({ event_name: 'pull_request', ref: 'refs/heads/main' }), false);
  assert.equal(submit({ event_name: 'push', ref: 'refs/heads/main' }), true);
});

test('application profile uses shared tooling while preserving legacy setup and previews', () => {
  const release = workflow('release');
  assert.equal(release.on.workflow_call.inputs.profile.default, '');
  const steps = release.jobs.release.steps;
  assert.equal(steps.find(step => step.uses === '$/.github/actions/setup-java').if,
    "inputs.profile == '' || inputs.profile == 'contracts' || inputs.profile == 'gradle-app'");
  assert.equal(steps.find(step => step.uses === '$/.github/actions/setup-node').if,
    "inputs.profile == '' || inputs.profile == 'contracts' || inputs.profile == 'web-app'");
  assert.equal(steps.find(step => step.name === 'Repository release checks').if,
    "inputs.profile == '' || inputs.profile == 'contracts' || inputs.profile == 'web-app'");
  assert.equal(steps.find(step => step.name === 'Managed release').with.profile, '${{ inputs.profile }}');
  assert.equal(steps.find(step => step.name === 'Managed release').with['dry-run'], '${{ inputs.dry-run }}');
  assert.equal(steps.find(step => step.name === 'Release or preview').if, "inputs.profile == ''");

  const action = load(readFileSync('.github/actions/release/action.yml', 'utf8'));
  assert.match(action.inputs.profile.description, /application/);
  const run = action.runs.steps.find(step => step.name === 'Run managed release');
  assert.equal(run.env.RELEASE_PROFILE, '${{ inputs.profile }}');
  assert.equal(run.env.DRY_RUN, '${{ inputs.dry-run }}');
  assert.equal(run.env.PREVIEW_BRANCH, '${{ github.ref_name }}');
  assert.equal(run.env.PROJECT_PATH, '${{ steps.project.outputs.path }}');
});

test('PR validation stays read-only and runtime updates are trusted-event-only', () => {
  assert.deepEqual(workflow('validate').on.pull_request.types, ['opened', 'synchronize', 'reopened', 'edited']);
  for (const name of ['validate', 'commitlint', 'web-ci', 'gradle-ci']) {
    assert.deepEqual(workflow(name).permissions, { contents: 'read', packages: 'read' });
    assert.equal(workflow(name).on.pull_request_target, undefined);
  }
  const update = workflow('update-runtimes');
  assert.deepEqual(Object.keys(update.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(update.permissions, { contents: 'read' });
  const app = update.jobs.update.steps.find(step => step.id === 'app-token');
  assert.equal(app.with['permission-contents'], 'write');
  assert.equal(app.with['permission-pull-requests'], 'write');
  assert.equal(app.with.repositories, '${{ github.event.repository.name }}');
  const checkout = update.jobs.update.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ github.event.repository.default_branch }}');
});

test('all third-party action dependencies are immutable commits', () => {
  function inspect(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) inspect(path);
      else if (/\.ya?ml$/.test(path)) {
        const document = load(readFileSync(path, 'utf8'));
        function visit(value) {
          if (!value || typeof value !== 'object') return;
          if (typeof value.uses === 'string' && !value.uses.startsWith('./') && !value.uses.startsWith('$/')) {
            assert.match(value.uses, /^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/, path);
          }
          for (const child of Object.values(value)) visit(child);
        }
        visit(document);
      }
    }
  }
  inspect('.github/workflows');
  inspect('.github/actions');
  const scan = load(readFileSync('.github/actions/scan-image/action.yml', 'utf8'));
  const upload = scan.runs.steps.find(step => step.uses?.startsWith('github/codeql-action'));
  assert.match(upload.uses, /^github\/codeql-action\/upload-sarif@[a-f0-9]{40}$/);
});

test('container publication allows latest only for the exact default-branch push', () => {
  const publish = workflow('publish-image');
  for (const job of Object.values(publish.jobs)) {
    const allowed = new Function('github', 'inputs', `return (${job.if});`);
    const defaultPush = {
      event_name: 'push',
      ref: 'refs/heads/main',
      ref_type: 'branch',
      ref_name: 'main',
      sha: 'a'.repeat(40),
      event: { repository: { default_branch: 'main' } },
    };
    for (const event of ['pull_request', 'pull_request_target', 'issue_comment']) {
      assert.equal(allowed({ ...defaultPush, event_name: event }, { 'promote-latest': true, publish: false, 'source-sha': defaultPush.sha }), false);
    }
    assert.equal(allowed(defaultPush, { 'promote-latest': true, publish: false, 'source-sha': defaultPush.sha }), true);
    assert.equal(allowed(defaultPush, { 'promote-latest': true, publish: false, 'source-sha': 'b'.repeat(40) }), false);
    assert.equal(allowed({ ...defaultPush, ref: 'refs/heads/feature', ref_name: 'feature' }, { 'promote-latest': true, publish: false, 'source-sha': defaultPush.sha }), false);
    assert.equal(allowed({ ...defaultPush, event: { repository: { default_branch: 'trunk' } } }, { 'promote-latest': true, publish: false, 'source-sha': defaultPush.sha }), false);
    assert.equal(allowed(defaultPush, { 'promote-latest': true, publish: true, 'source-sha': defaultPush.sha }), false);
    assert.equal(allowed({ event_name: 'release', event: { action: 'published' } }, { 'promote-latest': false }), true);
    assert.equal(allowed({ event_name: 'release', event: { action: 'created' } }, { 'promote-latest': false }), false);
    assert.equal(allowed({ event_name: 'release', event: { action: 'published' } }, { 'promote-latest': true }), false);
    assert.equal(allowed({ event_name: 'workflow_dispatch' }, { 'promote-latest': false }), true);
    assert.equal(allowed({ event_name: 'workflow_dispatch' }, { 'promote-latest': true }), false);
  }
  assert.deepEqual(publish.jobs.publish.permissions, { contents: 'read', packages: 'write', 'id-token': 'write' });
  const action = load(readFileSync('.github/actions/publish-image/action.yml', 'utf8'));
  const steps = action.runs.steps;
  const sign = steps.findIndex(step => step.uses === '$/.github/actions/sign-image');
  const promote = steps.findIndex(step => step.name?.startsWith('Promote production'));
  assert.ok(sign >= 0 && sign < promote, 'promotion must follow successful signature verification');
  assert.equal(steps[promote].if, "inputs.publish == 'true'");
  const latest = steps.find(step => step.name?.startsWith('Promote latest'));
  assert.equal(latest.if, "inputs.promote-latest == 'true'");
  assert.ok(steps.indexOf(latest) > sign, 'latest promotion must follow successful signature verification');
  assert.ok(latest.run.indexOf('gh api') < latest.run.indexOf('docker buildx imagetools create'));
  assert.equal(latest.env.GH_TOKEN, '${{ github.token }}');
  assert.deepEqual(Object.keys(workflow('container-smoke').on).sort(), ['workflow_call', 'workflow_dispatch']);
  for (const job of Object.values(workflow('container-smoke').jobs)) {
    assert.equal(job.if, "github.event_name == 'workflow_dispatch'");
  }
  const trigger = workflow('validate').jobs.containers.if;
  const enabled = new Function('github', 'inputs', `return (${trigger});`);
  assert.equal(enabled({ event_name: 'pull_request' }, { containers: true }), false);
  assert.equal(enabled({ event_name: 'workflow_dispatch' }, { containers: true }), true);
  assert.equal(enabled({ event_name: 'workflow_dispatch' }, { containers: false }), false);
});

test('candidate image workflows never receive registry write, OIDC, or release credentials', () => {
  for (const name of ['gradle-image-check', 'web-image-check']) {
    const candidate = workflow(name);
    assert.deepEqual(candidate.permissions, { contents: 'read', packages: 'read' });
    assert.deepEqual(Object.keys(candidate.on), ['workflow_call']);
    assert.equal(candidate.on.workflow_call?.secrets, undefined);
    for (const step of candidate.jobs.image.steps) {
      assert.doesNotMatch(step.uses ?? '', /sign-image|publish-image|setup-container/);
      if (step.uses?.startsWith('docker/build-push-action')) {
        assert.equal(step.with.push, false);
        assert.equal(step.with.load, true);
      }
    }
    assert.equal(candidate.jobs.image.steps.find(step => step.uses === '$/.github/actions/scan-image').with['upload-sarif'], 'false');
  }
});

test('only published releases and main retries can start rollout, never a library push', () => {
  const rollout = workflow('rollout-consumers');
  const allowed = new Function('github', `return (${rollout.jobs.select.if});`);
  assert.deepEqual(Object.keys(rollout.on).sort(), ['release', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(rollout.on.release.types, ['published']);
  const release = { tag_name: 'v3.0.0', prerelease: false };
  const github = { event_name: 'release', ref: 'refs/tags/v3.0.0', event: { release } };
  assert.equal(allowed(github), true);
  assert.equal(allowed({ ...github, event: { release: { ...release, prerelease: true } } }), false);
  for (const event_name of ['schedule', 'workflow_dispatch']) {
    assert.equal(allowed({ event_name, ref: 'refs/heads/main' }), true);
    assert.equal(allowed({ event_name, ref: 'refs/heads/feature' }), false);
  }
  for (const event_name of ['push', 'pull_request', 'workflow_run']) {
    assert.equal(allowed({ event_name, ref: 'refs/heads/main' }), false);
  }
  const update = new Function('github', 'needs', `return (${rollout.jobs.update.if});`);
  const selected = tag => ({ select: { outputs: { tag } } });
  assert.equal(update(github, selected('v3.0.0')), true);
  assert.equal(update(github, selected('v3.1.0')), false);
  assert.equal(rollout.jobs.select.steps[0].with.ref, 'main');
  assert.equal(rollout.jobs.update.steps[0].with.ref, '${{ needs.select.outputs.revision }}');
  assert.equal(rollout.jobs.update.steps.at(-1).env.LIBRARY_TAG, '${{ needs.select.outputs.tag }}');
  for (const job of [rollout.jobs.select, workflow('audit-consumers').jobs.audit]) {
    assert.ok(job.steps.some(step => step.run === 'node scripts/rollout-consumers.mjs select'));
  }
  assert.equal(rollout.permissions.contents, 'read');
  assert.equal(rollout.permissions.packages, undefined);
  assert.doesNotMatch(JSON.stringify(rollout.jobs.update), /NODE_AUTH_TOKEN|pnpm\/action-setup|actions\/setup-node/);
  const token = rollout.jobs.update.steps.find(step => step.id === 'app');
  assert.equal(token.with.repositories, '${{ matrix.consumer }}');
  assert.equal(token.with['permission-workflows'], 'write');
});

test('Gradle scans use only the OIDC token and skip untrusted pull requests', () => {
  const config = workflow('gradle-ci');
  assert.equal(config.on.workflow_call?.secrets, undefined);
  const job = config.jobs.ci;
  assert.deepEqual(job.permissions, { contents: 'read', packages: 'read', 'id-token': 'write' });
  assert.doesNotMatch(JSON.stringify(job), /secrets\.SONAR_TOKEN/);
  const scan = job.steps.find(step => step.name === 'Analyze with Sonar');
  const auth = job.steps.find(step => step.id === 'sonar-auth');
  assert.match(auth.uses, /^SonarSource\/sonarqube-auth-action@[a-f0-9]{40}$/);
  assert.equal(auth.with['export-env'], 'false');
  assert.equal(scan.env.SONAR_TOKEN, '${{ steps.sonar-auth.outputs.sonar-token }}');
  assert.equal(job.steps.indexOf(auth) + 1, job.steps.indexOf(scan));
  assert.equal(auth.if, "env.RUN_SONAR == 'true'");
  assert.equal(scan.if, auth.if);
  assert.equal(job.steps.find(step => step.run === './gradlew build').if, undefined);

  const eligible = new Function('github', 'return (' + job.env.RUN_SONAR.slice(3, -2) + ');');
  for (const event_name of ['push', 'workflow_dispatch']) assert.equal(eligible({ event_name }), true);
  assert.equal(eligible({ event_name: 'pull_request_target' }), false);
  const pr = (full_name, login) => eligible({
    event_name: 'pull_request', repository: 'org/api',
    event: { pull_request: { head: { repo: { full_name } }, user: { login } } },
  });
  assert.equal(pr('org/api', 'developer'), true);
  assert.equal(pr('fork/api', 'developer'), false);
  assert.equal(pr('org/api', 'dependabot[bot]'), false);
});

test('setup, web image checks and publication resolve runtimes from the checkout', () => {
  const action = name => load(readFileSync(`.github/actions/${name}/action.yml`, 'utf8')).runs.steps;
  const versions = steps => steps.find(step => step.uses === '$/.github/actions/tool-versions');
  assert.equal(action('setup-java')[0].with['java-version-file'], '.java-version');
  assert.equal(versions(action('setup-node')).with['working-directory'], '${{ steps.directory.outputs.path }}');
  assert.equal(versions(workflow('web-image-check').jobs.image.steps).with['working-directory'], '.');
  assert.equal(versions(action('image-metadata')).with['working-directory'], '.');
  for (const name of ['scan-image', 'sign-image']) assert.equal(versions(action(name)).with, undefined);
});

test('contracts release keeps the tooling Node but restores the project path for child processes', () => {
  const { runs } = load(readFileSync('.github/actions/release/action.yml', 'utf8'));
  const step = runs.steps.find(step => step.name === 'Run managed release');
  const env = { ...process.env, RELEASE_RUNNER: '-', PROJECT_PATH: '/project/bin' };
  const input = 'console.log(process.env.PATH)';
  for (const profile of ['contracts', 'application']) {
    const path = execFileSync('bash', ['-ec', step.run], {
      env: { ...env, RELEASE_PROFILE: profile }, input, encoding: 'utf8',
    }).trim();
    assert.equal(path, profile === 'contracts' ? env.PROJECT_PATH : env.PATH);
  }
});
