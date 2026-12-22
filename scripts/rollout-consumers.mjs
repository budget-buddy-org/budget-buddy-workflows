import { execFileSync } from 'node:child_process';
import { writeFileSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consumers, library, stableTag, checkConsumer, updateConsumer } from './consumer-policy.mjs';

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
const api = path => JSON.parse(gh('api', `repos/${library}/${path}`));

export function validatedRevision(sha, get = api) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid library revision');
  const { workflow_runs: [run] } = get(`actions/workflows/validate.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`);
  if (run?.head_sha !== sha || run.head_branch !== 'main' || run.event !== 'push' || run.conclusion !== 'success') {
    throw new Error(`Missing successful main push validation for ${sha}`);
  }
  return sha;
}

export function releaseCandidate(get = api) {
  if (get('immutable-releases').enabled !== true) throw new Error('Enable immutable releases before publishing');
  return validatedRevision(get('commits/main').sha, get);
}

export function latestRelease(get = api) {
  const { tag_name: tag, immutable, draft, prerelease } = get('releases/latest');
  if (immutable !== true || draft !== false || prerelease !== false || !stableTag.test(tag)) {
    throw new Error('Expected an immutable, published vMAJOR.MINOR.PATCH release');
  }
  // target_commitish can be a moving branch. Resolve the actual tag, including annotated tags.
  const { sha } = get(`commits/refs/tags/${tag}`);
  return { tag, sha: validatedRevision(sha, get) };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === 'candidate') {
    console.log(releaseCandidate());
  } else if (mode === 'select') {
    let target;
    try {
      target = latestRelease();
    } catch (error) {
      console.error('Cannot select a workflow release. Check the latest immutable GitHub release and its main push validation.', error.message);
      process.exit(1);
    }
    const { tag, sha } = target;
    appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nrevision=${sha}\nconsumers=${JSON.stringify(consumers)}\n`);
    console.log(`Validated library release: ${tag} (${sha})`);
  } else if (mode === 'update') {
    const name = process.env.CONSUMER;
    if (!consumers.includes(name)) throw new Error('Unknown consumer');
    const root = resolve('consumer');
    const revision = process.env.LIBRARY_REVISION;
    const tag = process.env.LIBRARY_TAG;
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const branch = 'codex/update-shared-ci';
    const fullName = `budget-buddy-org/${name}`;
    const existing = JSON.parse(gh('pr', 'list', '--repo', fullName, '--head', branch, '--state', 'open', '--json', 'number'));
    // Never overwrite human edits or a rollout still under review.
    if (existing.length) { console.log(`Pending rollout: ${fullName}#${existing[0].number}; finish it before advancing`); process.exit(0); }
    updateConsumer(root, revision, tag);
    console.log(JSON.stringify(checkConsumer(root, revision)));
    if (!git('diff', '--name-only', '--', '.github/workflows')) { console.log(`${name} is aligned`); process.exit(0); }
    git('switch', '-c', branch);
    git('config', 'user.name', 'github-actions[bot]');
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
    git('add', '-u', '--', '.github/workflows');
    const title = `ci: update shared workflows to ${tag}`;
    git('commit', '-m', title);
    const previous = git('ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
    git('push', `--force-with-lease=refs/heads/${branch}:${previous}`, 'origin', branch);
    const body = resolve('rollout-pr.md');
    writeFileSync(body, `Pin shared workflows and actions to [${tag}](https://github.com/${library}/releases/tag/${tag}) at ${revision}. Application runtime pins and lockfiles are unchanged.\n`);
    gh('pr', 'create', '--repo', fullName, '--base', 'main', '--head', branch, '--title', title, '--body-file', body);
  } else throw new Error('Unknown rollout operation');
}
