import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeVersions } from './tool-versions.mjs';

// Skip commented-out steps and keep each pin's trailing note with the pin.
const pin = /^[ \t]*#.*|budget-buddy-org\/budget-buddy-workflows\/[^\s@"']+@([^\s"'#]+)["']?(?:[ \t]*#.*)?/gm;
function workflowFiles(root) {
  return readdirSync(join(root, '.github/workflows')).filter(n => /\.ya?ml$/.test(n)).map(n => join(root, '.github/workflows', n));
}
export function checkConsumer(root, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected an immutable library revision');
  const refs = workflowFiles(root).flatMap(file =>
    [...readFileSync(file, 'utf8').matchAll(pin)].map(match => match[1]).filter(Boolean));
  if (!refs.length || refs.some(ref => ref !== revision)) {
    const observed = [...new Set(refs)].sort().join(', ') || 'no shared references';
    throw new Error(`Every shared action/workflow must use the same library revision: expected ${revision}, found ${observed}`);
  }
  const result = { revision, references: refs.length };
  const gradle = existsSync(join(root, 'build.gradle.kts'));
  if (gradle && existsSync(join(root, '.java-version'))) {
    const java = readFileSync(join(root, '.java-version'), 'utf8').trim();
    if (!/^[1-9]\d*$/.test(java)) throw new Error('Expected a JDK major in .java-version');
    result.java = java;
  }
  if (existsSync(join(root, 'package.json'))) {
    const { node, pnpm } = nodeVersions(root);
    const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
    const manager = lock.match(/^    packageManagerDependencies:\n      pnpm:\n        specifier: ([\d.]+)\n        version: ([\d.]+)$/m);
    if (!manager || manager[1] !== pnpm || manager[2] !== pnpm) throw new Error('Regenerate pnpm lockfile metadata with the app pnpm version');
    const docker = join(root, 'Dockerfile');
    if (existsSync(docker) && readFileSync(docker, 'utf8').match(/^ARG NODE_VERSION=(.+)$/m)?.[1] !== node) {
      throw new Error('Docker Node default must match .node-version');
    }
    Object.assign(result, { node, pnpm });
  } else if (!gradle || existsSync(join(root, 'pnpm-lock.yaml'))) {
    throw new Error('Only Gradle consumers may omit Node tooling; remove its obsolete lockfile too');
  }
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[3] ?? '.');
  const libraryRoot = fileURLToPath(new URL('../', import.meta.url));
  const revision = process.env.LIBRARY_REVISION || basename(libraryRoot.replace(/\/$/, ''));
  if (process.argv[2] !== 'check') throw new Error('Unknown consumer policy operation');
  console.log(JSON.stringify(checkConsumer(root, revision)));
}
