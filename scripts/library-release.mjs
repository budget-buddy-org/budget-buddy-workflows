import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const library = 'budget-buddy-org/budget-buddy-workflows';
const stableTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${library}/${path}`], { encoding: 'utf8' }));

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
    const { tag, sha } = latestRelease();
    appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nrevision=${sha}\n`);
    console.log(`Validated library release: ${tag} (${sha})`);
  } else throw new Error('Expected candidate or select');
}
