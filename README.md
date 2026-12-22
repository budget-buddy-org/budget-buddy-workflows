# Budget Buddy shared CI

Caller repositories own their triggers, application commands, and contracts. This repository owns common runtime setup, validation jobs, release policy and execution, container policy, and image publication.

## Components

| Component | Consumers | Responsibility |
| --- | --- | --- |
| `setup-node` action | Library tooling, contracts, web | Node/pnpm versions, frozen install, cache, GitHub Packages authentication |
| `setup-java`, `setup-gradle` actions | API, MCP, contracts | Project JDK and Gradle setup/cache policy |
| `pr-title.yml` | API, MCP, contracts, web | Validate the squash commit title |
| `gradle-ci.yml` | API, MCP server | Build/unit/integration tests, Sonar analysis, JAR artifact |
| `web-ci.yml` | Web | Lint, production build/type checks, tests |
| `release.yml` | API, MCP, contracts, web | Repository-scoped App authentication and serialized semantic-release |
| `gradle-dependency-submission.yml` | API, MCP | Dependency graph submission with package-read access |
| `build-image.yml` | API, MCP, web | Resolve the source commit, build native images and call `publish-image.yml` |
| `publish-image.yml` | Application builds and library fixtures | Validate and scan digests, sign the manifest and promote tags |

Each consumer pins all shared workflows and actions to one full release commit SHA. Reusable workflows are called as jobs. Composite actions are used where a repository keeps its own steps, such as contracts publishing. Internally, `$/` resolves actions from this library at the running workflow's commit, independent of the caller checkout. This requires GitHub.com support for [same-repository action references](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax).

## Runtime policy

Each application owns its build runtimes. Update them in the application repository.

- API, MCP and contracts use the JDK major in `.java-version` for both Gradle toolchains and CI. The Gradle Wrapper selects Gradle.
- Web and contracts pin Node in `.node-version` and pnpm in `package.json` (`packageManager`). Use exact versions and regenerate the lockfile when pnpm changes.
- Web keeps its Dockerfile's `ARG NODE_VERSION` default equal to `.node-version`. CI, native candidate builds and publication read the same project pins.

[Shared tool versions](runtime-versions.json) select Node and pnpm for release tooling and fixtures, plus Trivy and Cosign for all images. The scheduled updater only changes this file.

The Node action installs dependencies with a frozen lockfile and configures the organization package registry. Build/release jobs allow lifecycle scripts; tooling-only commitlint jobs pass `ignore-scripts: 'true'`.

The scheduled updater checks stable upstream releases and opens a PR using the repository-scoped release App. It requires `RELEASE_BOT_ID` and `RELEASE_BOT_PRIVATE_KEY`. Its normal `GITHUB_TOKEN` remains read-only, and workflow review approval stays disabled. The App token has only contents/PR write access for this repository. App-created PRs start validation normally.

## Caller example

Use the full commit SHA of a [published library release](https://github.com/budget-buddy-org/budget-buddy-workflows/releases) in place of `COMMIT_SHA`. Keep the same pin in every shared workflow and action reference in that repository. The version comment is for readers.

```yaml
name: PR title
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
permissions:
  contents: read
  packages: read
jobs:
  commitlint:
    uses: budget-buddy-org/budget-buddy-workflows/.github/workflows/pr-title.yml@COMMIT_SHA # v3.0.0
```

The shared PR title check uses the library's locked commitlint installation. Dependabot titles are exempt.

Release callers pass the two App secrets explicitly and depend on successful validation. Normal publication runs only for a main push. An explicitly requested manual dry run checks the candidate ref and overrides the branch allowlist only for `--dry-run`. Repository release plugins and optional `release:verify` scripts define domain-specific preparation.

## Image publication

Keep the `release.published` and `workflow_dispatch` triggers in each application. Call `build-image.yml` with `builder: gradle` for API and MCP or `builder: web` for web. Forward the optional manual inputs `ref` (string) and `publish` (boolean, default `false`). Published releases always use the event tag and enable promotion.

The calling job grants `contents: read`, `packages: write`, `security-events: write` and `id-token: write`. No application secrets are required. Only the nested publisher signs images. Pull requests use the separate read-only image checks.

Both builders use one resolved commit for native amd64 and arm64 builds. Gradle uses buildpacks followed by a Buildx OCI export to preserve index annotations. Web uses its Dockerfile with project Node and pnpm versions, SBOM, provenance, BuildKit secrets and separate platform caches. Each web image must pass `docker/smoke-test.sh` before its digest is recorded.

```mermaid
flowchart LR
  A[Validate ref/version and resolve source SHA] --> B[Native platform builds]
  B --> C[Validate digest records and scan both platforms]
  C --> D[Assemble annotated candidate index]
  D --> E[Sign and verify final digest]
  E --> F[Promote release or verified latest tags]
```

Platform records bind the repository, version, source ref, source SHA, architecture, and registry digest. Missing, duplicated, or mixed records fail publication. The assembled index carries and validates the exact source ref and SHA. Records are retained for three days and replaced on build reruns.

One [vulnerability policy](container-policy.json) applies to all applications on both architectures. Fixed HIGH and CRITICAL CVEs produce an Actions warning, and CRITICAL secret findings block publication. Unfixed CVEs are excluded. Callers cannot override this policy. Scan infrastructure failures fail the job. Available SARIF is uploaded before applying the vulnerability gate, including when a scan fails.

Manual image runs default to candidate mode and only create `ci-<run>-<attempt>` tags; candidate versions come from each caller's version file. Production versions come from the matching stable source release tag, independently of the caller's version file. Candidate validation pulls both architectures and verifies tag-copy digest preservation. The signed index is promoted to its exact version, with architecture aliases retained. Only the current GitHub latest release updates `latest` and the minor-series alias. An existing version tag with different content is rejected.

Trusted callers may opt into latest-only publication on a default-branch push. Both the metadata action and publisher require a push to the event repository's default branch and the exact event commit SHA; pull requests, tag pushes, other branches, release mode, and manual latest requests are rejected. Before promotion, the publisher also confirms the pushed SHA is still the branch tip, preventing delayed runs from rolling `latest` backward. The caller supplies its real version-file value (no synthetic release version), and the shared publisher promotes only the digest that passed both platform scans, index validation, signing, and signature verification. Existing release-tag validation and manual candidate behavior are unchanged.

Retry a failed publication job with its original digest artifacts. This preserves image content and supports idempotent tag promotion. Rebuilding an already published version with different content requires a new release version.

## Signing identity

Fulcio uses the reusable publisher's `job_workflow_ref` as the [certificate identity](https://docs.sigstore.dev/certificate_authority/oidc-in-fulcio/). Images now use this signer URI:

```
https://github.com/budget-buddy-org/budget-buddy-workflows/.github/workflows/publish-image.yml@SHARED_COMMIT_SHA
```

Verification checks the exact signer identity, `https://token.actions.githubusercontent.com` issuer, and the caller repository. Deployment policies should bind the caller and intended release context as well as the shared signer. The deployment repository currently has no signing-identity allowlist to migrate.

## Library releases

Publish a stable GitHub release when consumers should adopt a change. The library version is independent of the applications' semantic-release versions. Keep the existing signed tag convention and enable [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases).

| Change | Version bump |
| --- | --- |
| Compatible fix or tool update | Patch |
| Optional feature | Minor |
| New required input, secret or file, changed permissions, removed behavior or incompatible policy | Major |

Review the changes since the last release and prepare migration notes for breaking changes. From a clean checkout of this repository, fetch the tested commit and check the candidate before signing. Choose an unused version and confirm the printed SHA matches the reviewed main commit.

```sh
git fetch origin main --tags
sha=$(node scripts/library-release.mjs candidate) && echo "$sha"
```

The preflight requires repository access to read release settings, enabled immutability and successful push validation of the exact main commit. After reviewing the SHA, publish the signed tag and release using GitHub CLI. Replace the example version and supply the reviewed notes.

```sh
tag=v3.0.0
git tag -s "$tag" "${sha:?Run the candidate check first}" -m "Shared workflows $tag" &&
  git push origin "refs/tags/$tag" &&
  gh release create "$tag" --verify-tag --latest --title "$tag" --notes-file release-notes.md
```

Confirm the release is immutable and resolves to the intended SHA with `gh release verify "$tag"` and `gh api "repos/{owner}/{repo}/commits/refs/tags/$tag" --jq .sha`. Publishing locks the tag. To correct a release, publish a new version. To roll back a consumer, restore its previous full SHA and any matching project settings.

## Compatibility and updates

Dependabot checks each consumer weekly and groups shared actions and reusable workflows in one `shared-workflows` PR. Only `budget-buddy-org/budget-buddy-workflows` and its paths are exempt from the three-day GitHub Actions cooldown. For an immediate check, trigger the consumer's [GitHub Actions version update](https://docs.github.com/en/rest/dependabot/updates) for directory `/`.

Verify the Dependabot signature, compare every changed pin with the latest immutable release commit, and run consumer CI and a release preview before merging. `CI policy` rejects mixed or floating library references and inconsistent project runtime pins. Each repository can merge its update independently.

The weekly read-only `Audit consumer alignment` job checks all four default branches against the latest immutable release. It requires successful main validation of the tagged commit. Dispatch it after a rollout to verify adoption. The library needs no cross-repository write access to update consumers.

Treat changes to required inputs/secrets, outputs, check names, artifact formats, or release/security policy as breaking interface changes. Publish the library commit first, migrate callers in explicit PRs, run their real jobs and previews, then merge consumers. Compatible fixes still require library regression checks and relevant consumer validation. Credentials remain explicit and scoped to the caller.

Nested checks include `ci / ci`, `validate / validate`, and `commitlint / commitlint`. Review branch rules when migrating check names. Caller and called workflows use distinct concurrency groups; release and image publication serialize without canceling an in-flight release.

## Validation

```sh
pnpm --dir tests/fixtures/node install --frozen-lockfile --ignore-scripts
node --test tests/*.test.mjs
```

Normal PR validation runs actionlint and real CLI/event/security tests with read-only permissions. Actionlint 1.7.12 needs the narrowly scoped `$/` syntax suppression documented in `validate.yml`; GitHub execution of those references is tested live.

Run the manually gated container fixture against a candidate library branch:

```sh
gh workflow run validate.yml --ref BRANCH --field containers=true
```

It builds and pulls both architectures, reports scans, verifies the reusable signer and digest-preserving tag copy, and checks that scanning an intentionally old image succeeds with reported vulnerabilities. Deliberate vulnerable-fixture SARIF is not published to the Security tab. Privileged fixture jobs do not run on PR events.

See the [specialized-workflow audit](docs/workflow-audit.md) and [verification record](docs/verification.md).

## Automatic image validation

API, MCP and web use thin `container-check.yml` callers for stack-specific reusable checks. Relevant PR changes build on native amd64/arm64 runners and scan local image archives with the same CVE warning and secret policy as production. Web runs the same startup/config/routing smoke script used in publishing. Scan reports are retained as Actions artifacts on failure.

These checks use only contents/package read permissions, never registry writes, signing, release credentials or `pull_request_target`. PR caches have a separate prefix from release caches. Forks use their normal restricted token; private-package access remains subject to GitHub's package permissions. Full signing, registry handoff and tag promotion remain covered by trusted candidate/manual and genuine release runs.

For branch protection, require `policy / policy` in all four repositories. Image matrix checks are path-filtered and should not be required globally on unrelated PRs.


## Managed release profiles

The optional `profile` input on `release.yml` selects centrally managed
configuration. `application` publishes `v<version>` tags and GitHub release
notes without changing consumer source files. Both API and web select this profile.
The `contracts` profile retains its package preparation steps. The deprecated
`gradle-app` and `web-app` profiles remain available for rollback through the
first successful production web release and tagged image publication on
`application`. Once that evidence is in the [verification record](docs/verification.md),
verify both callers still select `application`, then remove the two profiles,
their setup branches and their compatibility test cases together. Omitting
the profile retains the existing consumer runner during migration. The managed
action installs `release/pnpm-lock.yaml` with lifecycle scripts disabled and
resolves plugins from that installation.

Application releases remain limited to pushes to `main`. Manual
`workflow_dispatch` previews run against the dispatched ref without publishing.
Contracts preserves its version files and changelog and regenerates and commits
Swift sources for tagged SPM consumers.

Rollout order:
1. Validate this library revision and publish its release.
2. Pin a consumer to that revision and select its profile.
3. Preview the release, then verify a real release and downstream publication.
4. Remove that consumer's release configs, presets, and release dependencies.
5. Migrate commitlint separately after configuring required PR-title checks and
   squash merges. Update consumer policy before removing the API Node manifest.

Keep source generation and application build dependencies in the consumer.
Legacy profiles and contracts retain their existing Java/Node setup and release
preparation; `application` uses only the library's locked release tooling.
Removing tracked version files or changelogs is a separate migration because
image metadata, web version reporting, and contracts publishing consume them.

Run `pnpm --dir release install --frozen-lockfile --ignore-scripts` before
`node --test tests/*.test.mjs`. Local tests cover plugin resolution and profile
invariants; GitHub release previews and actual publication remain rollout gates.

## PR-title-only consumers

Call `pr-title.yml` on PR opened, synchronize, reopened, and edited events.
It uses the library's locked validator without checking out consumer code or
installing consumer dependencies. The job retains the `commitlint` identifier
for required-check compatibility. Push/manual events skip this PR-only job;
build jobs must not depend on it.

Before removing local hooks, require this check and configure squash-only merges
with the PR title as the squash subject. Use `!` in the title for breaking
changes so the signal survives squash merging. Ordinary branch commits are free
form. The legacy commitlint workflow remains available during migration.

Managed Gradle releases and consumer policy support Gradle projects without a
`package.json` or pnpm lockfile.

## Gradle SonarQube Cloud analysis

Grant the calling Gradle CI job `contents: read`, `packages: read` and
`id-token: write`. Bind the repository to its SonarQube Cloud project, enable
secretless analysis for GitHub Actions in the organization and turn off automatic
analysis for that project. Keep the project key and organization in Gradle.
The scanner receives a short-lived token only during the analysis step.

Pushes, manual runs and same-repository pull requests run the scanner.
Fork and Dependabot pull requests still build and test without a scan.
Authentication failure on an eligible run fails CI.
