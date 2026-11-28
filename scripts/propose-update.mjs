import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const mutation = `mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid signature { isValid } } }
}`;

export function proposeUpdate({ cwd, repository, base, branch, title, body, paths, updateOpen = false }) {
  const run = (command, args, input) => execFileSync(command, args, { cwd, input, encoding: 'utf8' }).trimEnd();
  const git = (...args) => run('git', args);
  const gh = (...args) => run('gh', args);
  const ref = 'refs/heads/' + branch;
  const previous = git('ls-remote', '--heads', 'origin', ref).split(/\s/)[0];
  const [open] = JSON.parse(gh('pr', 'list', '--repo', repository, '--base', base,
    '--head', branch, '--state', 'open', '--json', 'url,headRefOid,isCrossRepository'));
  if (open && (!updateOpen || open.isCrossRepository)) {
    console.log('Preserving pending update ' + open.url);
    return;
  }

  let parent = git('rev-parse', 'HEAD');
  if (open) {
    if (open.headRefOid !== previous) throw new Error('Update branch changed during lookup');
    git('fetch', '--no-tags', 'origin', ref);
    parent = git('rev-parse', 'FETCH_HEAD');
    if (parent !== previous) throw new Error('Update branch changed during fetch');
  }
  // Both generators modify tracked text files in place.
  const changed = git('diff', '--name-only', '-z', parent, '--', ...paths).split('\0').filter(Boolean);
  if (!changed.length) return;
  if (!open && previous !== parent) {
    git('push', `--force-with-lease=${ref}:${previous}`, 'origin', `${parent}:${ref}`);
  }
  const input = {
    branch: { repositoryNameWithOwner: repository, branchName: branch },
    expectedHeadOid: parent,
    message: { headline: title },
    fileChanges: { additions: changed.map(path => ({ path, contents: readFileSync(join(cwd, path)).toString('base64') })) },
  };
  const response = run('gh', ['api', 'graphql', '--input', '-'], JSON.stringify({ query: mutation, variables: { input } }));
  const { commit } = JSON.parse(response).data.createCommitOnBranch;
  if (!commit.signature?.isValid) throw new Error('GitHub did not verify commit ' + commit.oid);
  console.log('Verified commit ' + commit.oid);
  if (!open) console.log(gh('pr', 'create', '--repo', repository, '--base', base, '--head', branch, '--title', title, '--body', body));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  proposeUpdate({
    cwd: process.cwd(), repository: process.env.GITHUB_REPOSITORY, base: process.env.BASE_BRANCH,
    branch: 'ci/update-runtimes', title: 'ci: update shared tool versions',
    body: 'Update the centrally maintained Node, pnpm, Trivy and Cosign releases.',
    paths: ['runtime-versions.json'], updateOpen: true,
  });
}
