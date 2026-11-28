import { execFileSync } from 'node:child_process';
import { publishCommit, signedCommit } from '../scripts/signed-commit.mjs';

export function prepare({ assets }, { cwd, branch, nextRelease }) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('add', '-A', '--', ...assets);
  if (git('write-tree') === git('rev-parse', 'HEAD^{tree}')) return;
  const message = `chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}`;
  const commit = signedCommit(cwd, process.env.GITHUB_REPOSITORY, message);
  publishCommit(process.env.GITHUB_REPOSITORY, branch.name, commit, git('rev-parse', 'HEAD'));
  git('fetch', '--no-tags', 'origin', commit);
  // semantic-release reads local HEAD after prepare to select the tag target.
  git('reset', '--soft', commit);
}
