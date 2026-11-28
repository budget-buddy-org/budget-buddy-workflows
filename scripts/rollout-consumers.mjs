import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consumers, library, checkConsumer, updateConsumer } from './consumer-policy.mjs';
import { publishCommit, signedCommit } from './signed-commit.mjs';

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
export function selectValidatedRevision(head, runs) {
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Invalid main revision');
  const run = runs.find(run => run.head_sha === head && run.head_branch === 'main' && run.event === 'push' && run.conclusion === 'success');
  if (!run) throw new Error('Current library main has not passed validation; retry after its checks complete');
  return head;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === 'select') {
    const head = JSON.parse(gh('api', `repos/${library}/commits/main`)).sha;
    const runs = JSON.parse(gh('api', `repos/${library}/actions/workflows/validate.yml/runs?branch=main&event=push&per_page=30`)).workflow_runs;
    const sha = selectValidatedRevision(head, runs);
    appendFileSync(process.env.GITHUB_OUTPUT, `revision=${sha}\nconsumers=${JSON.stringify(consumers)}\n`);
    console.log(`Validated rollout target: ${sha}`);
  } else if (mode === 'update') {
    const name = process.env.CONSUMER;
    if (!consumers.includes(name)) throw new Error('Unknown consumer');
    const root = resolve('consumer');
    const revision = process.env.LIBRARY_REVISION;
    const versions = JSON.parse(readFileSync(new URL('../runtime-versions.json', import.meta.url), 'utf8'));
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const branch = 'codex/update-shared-ci';
    const fullName = `budget-buddy-org/${name}`;
    const message = 'ci: align shared workflows and runtime metadata';
    const ref = `refs/heads/${branch}`;
    const previous = git('ls-remote', '--heads', 'origin', ref).split(/\s/)[0];
    const [existing] = JSON.parse(gh('pr', 'list', '--repo', fullName, '--head', branch, '--base', 'main',
      '--state', 'open', '--json', 'number,author,headRefOid,isCrossRepository,body'));
    let target = revision;
    if (existing) {
      // Reproduce the original proposal before signing. Preserve signed PRs and human edits.
      const [commit, ...others] = JSON.parse(gh('api', `repos/${fullName}/pulls/${existing.number}/commits`));
      const pin = existing.body.match(/^Adopt validated shared CI commit ([0-9a-f]{40}) /)?.[1];
      if (!pin || existing.isCrossRepository || existing.author.login !== 'app/budget-buddy-release-bot'
          || others.length || !commit || commit.sha !== previous || commit.sha !== existing.headRefOid
          || commit.commit.verification.reason !== 'unsigned' || commit.commit.message !== message
          || commit.parents.length !== 1 || commit.parents[0].sha !== git('rev-parse', 'HEAD')) {
        console.log(`Preserving pending rollout ${fullName}#${existing.number}`); process.exit(0);
      }
      const endpoint = `repos/${library}/actions/workflows/validate.yml/runs?event=push&branch=main&head_sha=${pin}`;
      const runs = JSON.parse(execFileSync('gh', ['api', endpoint], {
        env: { ...process.env, GH_TOKEN: process.env.LIBRARY_READ_TOKEN }, encoding: 'utf8',
      })).workflow_runs;
      target = selectValidatedRevision(pin, runs);
    }
    const managerChanged = updateConsumer(root, target, versions);
    if (managerChanged) {
      execFileSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], { cwd: root, stdio: 'inherit' });
    }
    console.log(JSON.stringify(checkConsumer(root, target, versions)));
    git('add', '-u');
    if (name === 'budget-buddy-web-app') git('add', 'Dockerfile');
    if (git('write-tree') === git('rev-parse', 'HEAD^{tree}')) { console.log(`${name} is aligned`); process.exit(0); }
    if (existing) {
      const original = JSON.parse(gh('api', `repos/${fullName}/git/commits/${previous}`));
      if (git('write-tree') !== original.tree.sha) {
        console.log(`Preserving modified rollout ${fullName}#${existing.number}`); process.exit(0);
      }
    }
    const signed = signedCommit(root, fullName, message);
    publishCommit(fullName, branch, signed, previous, true);
    if (existing) { console.log(`Signed existing rollout ${fullName}#${existing.number}`); process.exit(0); }
    const body = resolve('rollout-pr.md');
    writeFileSync(body, `Adopt validated shared CI commit ${revision} in all workflow/action references, with Node ${versions.node} and pnpm ${versions.pnpm}. Refresh package-manager lock metadata when needed.\n\nThis is one coordinated rollout across contracts, API and web. Required consumer CI/policy checks and automatic image checks must pass before merge.\n\nLibrary: https://github.com/${library}/commit/${revision}\n`);
    gh('pr', 'create', '--repo', fullName, '--base', 'main', '--head', branch, '--title', 'ci: align shared workflows and runtime metadata', '--body-file', body);
  } else throw new Error('Unknown rollout operation');
}
