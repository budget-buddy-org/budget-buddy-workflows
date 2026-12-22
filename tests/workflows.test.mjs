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

test('image builds accept published releases and manual candidates only', () => {
  const image = workflow('build-image');
  const { prepare, build, publish } = image.jobs;
  assert.deepEqual(Object.keys(image.on), ['workflow_call']);
  assert.equal(image.on.workflow_call.inputs.publish.default, false);
  assert.deepEqual(image.permissions, { contents: 'read' });
  assert.deepEqual(build.permissions, { contents: 'read', packages: 'write' });
  assert.equal(build.needs, 'prepare');
  assert.deepEqual(publish.needs, ['prepare', 'build']);
  assert.equal(publish.uses, './.github/workflows/publish-image.yml');
  const allowed = new Function('github', `return (${prepare.if});`);
  for (const event_name of ['pull_request', 'pull_request_target', 'push', 'workflow_call']) {
    assert.equal(allowed({ event_name }), false);
  }
  const release = { event_name: 'release', event: { action: 'published', release: { tag_name: 'v1.2.3' } } };
  const manual = { event_name: 'workflow_dispatch', event: { release: {} }, ref: 'refs/heads/main' };
  assert.equal(allowed({ event_name: 'release', event: { action: 'created' } }), false);
  assert.equal(allowed(release), true);
  assert.equal(allowed(manual), true);
  const metadata = prepare.steps.find(step => step.id === 'metadata').with;
  const evaluate = expression => new Function('github', 'inputs', `return (${expression.slice(3, -2)});`);
  const ref = evaluate(prepare.env.SOURCE_REF);
  assert.equal(ref(release, { ref: 'other' }), 'v1.2.3');
  assert.equal(ref(manual, {}), manual.ref);
  assert.equal(ref(manual, { ref: 'test' }), 'test');
  assert.equal(metadata.ref, prepare.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref);
  assert.equal(metadata.publish, publish.with.publish);
  const promote = evaluate(metadata.publish);
  assert.equal(promote(release, { publish: false }), true);
  for (const publish of [false, true]) assert.equal(promote(manual, { publish }), publish);
});

test('each native builder sends one source-bound digest to the same publisher', () => {
  const { prepare, build, publish } = workflow('build-image').jobs;
  const reject = new Function('inputs', `return (${prepare.steps[0].if});`);
  assert.equal(reject({ builder: 'unknown' }), true);
  const versionFile = prepare.steps.find(step => step.id === 'metadata').with['version-file'];
  const select = new Function('inputs', `return (${versionFile.slice(3, -2)});`);
  assert.deepEqual(build.strategy.matrix.include, workflow('gradle-image-check').jobs.image.strategy.matrix.include);
  const { steps } = build;
  const record = steps.find(step => step.uses === '$/.github/actions/image-record').with;
  assert.equal(record['source-sha'], steps[0].with.ref);
  assert.equal(record['source-sha'], publish.with['source-sha']);
  assert.equal(record.version, publish.with.version);
  assert.equal(record.digest, '${{ steps.gradle.outputs.digest || steps.web.outputs.digest }}');
  for (const [builder, file] of [['gradle', 'gradle.properties'], ['web', 'package.json']]) {
    assert.equal(reject({ builder }), false);
    assert.equal(select({ builder }), file);
    const active = steps.filter(step => !step.if || new Function('inputs', `return (${step.if});`)({ builder }));
    assert.deepEqual(active.map(step => step.id).filter(Boolean), [builder]);
    assert.equal(active.some(step => step.uses === '$/.github/actions/setup-gradle'), builder === 'gradle');
    assert.equal(active.some(step => step.run === 'sh docker/smoke-test.sh'), builder === 'web');
    assert.equal(active.at(-1).with, record);
  }
  const web = steps.find(step => step.id === 'web').with;
  assert.equal(web.sbom, true);
  assert.equal(web.provenance, 'mode=max');
  assert.match(steps.find(step => step.id === 'gradle').run, /oci-mediatypes=true/);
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

test('the alignment audit reads all four default branches without an App token', () => {
  const audit = workflow('audit-consumers');
  assert.deepEqual(Object.keys(audit.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(audit.permissions, { contents: 'read', actions: 'read' });
  assert.doesNotMatch(JSON.stringify(audit), /secrets\.|create-github-app-token|"write"/);
  const steps = audit.jobs.audit.steps;
  assert.equal(steps.find(step => step.id === 'target').run, 'node scripts/library-release.mjs select');
  const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  assert.ok(checkouts.every(step => step.with['persist-credentials'] === false));
  assert.equal(checkouts[1].with.ref, '${{ steps.target.outputs.revision }}');
  const consumers = checkouts.filter(step => step.with.repository);
  assert.deepEqual(consumers.map(step => step.with.repository).sort(),
    ['api', 'contracts', 'mcp-server', 'web-app'].map(name => 'budget-buddy-org/budget-buddy-' + name));
  const check = steps.at(-1);
  assert.equal(check.env.LIBRARY_REVISION, '${{ steps.target.outputs.revision }}');
  assert.ok(consumers.every(step => step.with.ref === 'main'));
  const paths = check.run.match(/for consumer in (.+); do/)[1].split(' ');
  assert.deepEqual(paths.sort(), consumers.map(step => step.with.path).sort());
});

test('App tokens request explicit permissions in the caller repository only', () => {
  for (const file of readdirSync('.github/workflows').filter(name => /\.ya?ml$/.test(name))) {
    const config = load(readFileSync(join('.github/workflows', file), 'utf8'));
    for (const { steps = [] } of Object.values(config.jobs)) {
      for (const step of steps.filter(s => s.uses?.startsWith('actions/create-github-app-token@'))) {
        assert.equal(step.with.owner, '${{ github.repository_owner }}', file);
        assert.equal(step.with.repositories, '${{ github.event.repository.name }}', file);
        assert.equal(step.with['permission-contents'], 'write', file);
        assert.equal(step.with['permission-workflows'], undefined, file);
      }
    }
  }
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
