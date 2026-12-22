import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const exact = /^\d+\.\d+\.\d+$/;

export function nodeVersions(root) {
  const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const pin = /^pnpm@(\d+\.\d+\.\d+)(?:\+[^\s]+)?$/.exec(packageManager);
  if (!pin) throw new Error('Expected an exact pnpm version in packageManager');
  const node = readFileSync(join(root, '.node-version'), 'utf8').trim();
  if (!exact.test(node)) throw new Error('Expected an exact Node version in .node-version');
  return { node, pnpm: pin[1] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const versions = JSON.parse(readFileSync(new URL('../runtime-versions.json', import.meta.url), 'utf8'));
  const root = process.env.PROJECT_DIRECTORY;
  // Release tooling, test fixtures and Gradle-only projects use library tools.
  if (root && existsSync(join(root, '.node-version'))) Object.assign(versions, nodeVersions(root));
  for (const [name, value] of Object.entries(versions)) {
    if (!exact.test(value)) throw new Error('Invalid ' + name + ' version');
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}
