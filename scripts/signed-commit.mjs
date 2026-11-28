import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function githubApi(endpoint, body) {
  return JSON.parse(execFileSync('gh', ['api', endpoint, '--input', '-'], {
    input: JSON.stringify(body), encoding: 'utf8',
    // Responses for Git trees can be large even when only one file changed.
    maxBuffer: 32 * 1024 * 1024,
  }));
}

// Build a GitHub-signed commit from the exact staged tree, without publishing a ref.
export function signedCommit(cwd, repository, message, api = githubApi) {
  const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 });
  const oid = (...args) => git(...args).toString().trim();
  const parent = oid('rev-parse', 'HEAD');
  const baseTree = oid('rev-parse', 'HEAD^{tree}');
  const stagedTree = oid('write-tree');
  if (baseTree === stagedTree) throw new Error('No staged changes to sign');
  const changes = git('diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames').toString().split('\0');
  const tree = [];
  for (let i = 0; i < changes.length - 1; i += 2) {
    const [oldMode, newMode, , blob, status] = changes[i].slice(1).split(' ');
    const path = changes[i + 1];
    if (status === 'D') {
      tree.push({ path, mode: oldMode, type: 'blob', sha: null });
    } else {
      const content = git('cat-file', 'blob', blob).toString('base64');
      const uploaded = api(`repos/${repository}/git/blobs`, { content, encoding: 'base64' });
      if (uploaded.sha !== blob) throw new Error('Uploaded blob differs from the index');
      tree.push({ path, mode: newMode, type: 'blob', sha: blob });
    }
  }
  const prefix = `repos/${repository}/git`;
  const uploaded = api(prefix + '/trees', { base_tree: baseTree, tree });
  if (uploaded.sha !== stagedTree) throw new Error('Uploaded tree differs from the index');
  // Omitting author, committer and signature lets GitHub sign as the authenticated App.
  const commit = api(prefix + '/commits', { parents: [parent], tree: stagedTree, message });
  if (!commit.verification?.verified || commit.verification.reason !== 'valid') {
    throw new Error('GitHub did not verify the App commit: ' + commit.verification?.reason);
  }
  return commit.sha;
}

// A single compare-and-swap publishes an already verified object. The object need
// not be fetchable by Git while it is still unreachable from any branch.
export function publishCommit(repository, branch, commit, previous, force = false) {
  const repositoryId = execFileSync('gh', ['api', `repos/${repository}`, '--jq', '.node_id'], { encoding: 'utf8' }).trim();
  githubApi('graphql', {
    query: 'mutation($input: UpdateRefsInput!) { updateRefs(input: $input) { clientMutationId } }',
    variables: { input: { repositoryId, refUpdates: [{
      name: `refs/heads/${branch}`, beforeOid: previous || '0'.repeat(40), afterOid: commit, force,
    }] } },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [message, branch, previous] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY;
  publishCommit(repository, branch, signedCommit(process.cwd(), repository, message), previous, true);
}
