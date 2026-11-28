import { commitAnalyzer } from './policy.mjs';

export default {
  branches: ['main'],
  tagFormat: 'v${version}',
  plugins: [
    commitAnalyzer,
    ['@semantic-release/release-notes-generator', {
      config: new URL('./release-notes-preset.mjs', import.meta.url).pathname,
    }],
    ['@semantic-release/changelog', {
      changelogFile: 'CHANGELOG.md',
    }],
    ['@semantic-release/exec', {
      prepareCmd: "sed -i 's/^version=.*/version=${nextRelease.version}/' gradle.properties",
    }],
    ['./signed-release.mjs', {
      assets: ['CHANGELOG.md', 'gradle.properties'],
    }],
    '@semantic-release/github',
  ],
};
