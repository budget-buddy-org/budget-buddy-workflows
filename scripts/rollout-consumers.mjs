import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consumers, library, checkConsumer, updateConsumer } from './consumer-policy.mjs';
import { proposeUpdate } from './propose-update.mjs';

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
    const managerChanged = updateConsumer(root, revision, versions);
    if (managerChanged) {
      execFileSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], { cwd: root, stdio: 'inherit' });
    }
    console.log(JSON.stringify(checkConsumer(root, revision, versions)));
    proposeUpdate({
      cwd: root, repository: `budget-buddy-org/${name}`, base: 'main', branch: 'ci/update-shared-ci',
      title: 'ci: align shared workflows and runtime metadata',
      body: `Adopt validated shared CI commit https://github.com/${library}/commit/${revision} with Node ${versions.node} and pnpm ${versions.pnpm}.`,
      paths: ['.github/workflows', 'package.json', 'pnpm-lock.yaml', 'Dockerfile'],
    });
  } else throw new Error('Unknown rollout operation');
}
