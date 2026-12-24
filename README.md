# Budget Buddy shared CI

Caller repositories own their triggers, application commands, and contracts. This repository owns common runtime setup, validation jobs, release policy and execution, container policy, and image publication.

## Components

| Component | Consumers | Responsibility |
| --- | --- | --- |
| `setup-node` action | Library tooling, contracts, web | Node/pnpm versions, frozen install, cache, GitHub Packages authentication |
| `setup-java`, `setup-gradle` actions | API, MCP, conventions, contracts | Project JDK and Gradle setup/cache policy |
| `consumer-policy.yml` | API, MCP, contracts, web | Check workflow pins and project runtime versions |
| `pr-title.yml` | API, MCP, contracts, web | Validate the squash commit title |
| `gradle-ci.yml` | API, MCP server, conventions | Build/unit/integration tests, Sonar analysis, JAR artifact |
| `publish-gradle.yml` | Contracts, conventions | Run `./gradlew publish -Pversion=...` on stable `vX.Y.Z` releases or manual tag runs. Callers grant contents read and packages write. |
| `web-ci.yml` | Web | Lint, production build/type checks, tests |
| `release.yml` | API, MCP, contracts, web | Repository-scoped App authentication and serialized semantic-release |
| `gradle-dependency-submission.yml` | API, MCP | Dependency graph submission with package-read access |
| `build-image.yml` | API, MCP, web | Resolve the source commit, build native images and call `publish-image.yml` |
| `publish-image.yml` | Application builds and library fixtures | Validate and scan digests, sign the manifest and promote tags |

Each consumer pins all shared workflows and actions to one full release commit SHA. Reusable workflows are called as jobs. Composite actions are used where a repository keeps its own steps, such as contracts publishing. Internally, `$/` resolves actions from this library at the running workflow's commit, independent of the caller checkout. This requires GitHub.com support for [same-repository action references](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax).

## Runtime policy

- Java builds default to Temurin 25. Set the optional `java-version` input (for example `'26'`) on Java workflows and setup actions to override it. Use the same input for builds, image checks, publication and dependency submission. An existing `.java-version` (as in contracts) is used only when the input is omitted. Gradle uses the JDK selected by `setup-java` through `JAVA_HOME`. The Gradle Wrapper selects Gradle.
- Web and contracts pin Node in `.node-version` and pnpm in `package.json` (`packageManager`). Use exact versions and regenerate the lockfile when pnpm changes.
- Web keeps its Dockerfile's `ARG NODE_VERSION` default equal to `.node-version`. CI, native candidate builds and publication read the same project pins.

[Shared tool versions](runtime-versions.json) select Node and pnpm for shared tooling and tests, plus Trivy and Cosign for all images. The scheduled updater only changes this file.

The Node action installs dependencies with a frozen lockfile and configures the organization package registry. Application installs allow lifecycle scripts. Shared tooling disables them.

The scheduled updater checks stable upstream releases and opens a PR using the repository-scoped release App. It requires `RELEASE_BOT_ID` and `RELEASE_BOT_PRIVATE_KEY`. Its normal `GITHUB_TOKEN` remains read-only, and workflow review approval stays disabled. The App token has only contents/PR write access for this repository. App-created PRs start validation normally.

## Required checks

Use the same `ci-policy.yml` in all four repositories. Replace `COMMIT_SHA` with the full commit of a [published library release](https://github.com/budget-buddy-org/budget-buddy-workflows/releases).

```yaml
name: CI policy
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  policy:
    uses: budget-buddy-org/budget-buddy-workflows/.github/workflows/consumer-policy.yml@COMMIT_SHA

  commitlint:
    uses: budget-buddy-org/budget-buddy-workflows/.github/workflows/pr-title.yml@COMMIT_SHA
```

Require `policy / policy` and `commitlint / commitlint` on PRs. Keep both jobs independent of path filters. The title check runs only on PR events and validates the squash subject without checking out consumer code. Use `!` in the title for breaking changes.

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

Retry a failed publication job with its original digest artifacts. This preserves image content and supports idempotent tag promotion. Rebuilding an already published version with different content requires a new release version.

## Signing identity

Fulcio uses the reusable publisher's `job_workflow_ref` as the [certificate identity](https://docs.sigstore.dev/certificate_authority/oidc-in-fulcio/). Images now use this signer URI:

```
https://github.com/budget-buddy-org/budget-buddy-workflows/.github/workflows/publish-image.yml@SHARED_COMMIT_SHA
```

Verification checks the exact signer identity, `https://token.actions.githubusercontent.com` issuer, and the caller repository. Deployment policies should bind the caller and intended release context as well as the shared signer.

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

The preflight requires repository access to read release settings, enabled immutability and successful push validation of the exact main commit. After reviewing the SHA, publish the signed tag and release using GitHub CLI. Set `RELEASE_TAG` to an unused version and supply the reviewed notes.

```sh
tag="${RELEASE_TAG:?Set RELEASE_TAG to the reviewed version}"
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

## Validation

```sh
pnpm --dir release install --frozen-lockfile --ignore-scripts
node --test tests/*.test.mjs
```

Normal PR validation runs actionlint and real CLI/event/security tests with read-only permissions. Actionlint 1.7.12 needs the narrowly scoped `$/` syntax suppression documented in `validate.yml`; GitHub execution of those references is tested live.

Run the manually gated container fixture against a candidate library branch:

```sh
gh workflow run validate.yml --ref BRANCH --field containers=true
```

It builds and pulls both architectures, reports scans, verifies the reusable signer and digest-preserving tag copy, and checks that scanning an intentionally old image succeeds with reported vulnerabilities. Deliberate vulnerable-fixture SARIF is not published to the Security tab. Privileged fixture jobs do not run on PR events.

See the [migration and verification record](docs/verification.md).

## Automatic image validation

API, MCP and web use thin `container-check.yml` callers for stack-specific reusable checks. Relevant PR changes build on native amd64/arm64 runners and scan local image archives with the same CVE warning and secret policy as production. Web runs the same startup/config/routing smoke script used in publishing. Scan reports are retained as Actions artifacts on failure.

These checks use only contents/package read permissions, never registry writes, signing, release credentials or `pull_request_target`. PR caches have a separate prefix from release caches. Forks use their normal restricted token; private-package access remains subject to GitHub's package permissions. Full signing, registry handoff and tag promotion remain covered by trusted candidate/manual and genuine release runs.

Keep path-filtered image matrix checks optional on unrelated PRs.

## Managed release profiles

Call `release.yml` after validation, pass `RELEASE_BOT_ID` and `RELEASE_BOT_PRIVATE_KEY` explicitly and select a required `profile`.

- `application` publishes a `v<version>` tag and GitHub release notes for API, MCP and web. It leaves the source tree unchanged. Production images take their version from the tag.
- `contracts` also prepares the package version, changelog, OpenAPI spec and generated Swift sources for SPM consumers.

Managed releases use the locked tools in `release/` with install scripts disabled. Only pushes to `main` can publish. Manual previews set `dry-run: true` and use the dispatched ref.

## Gradle SonarQube Cloud analysis

Grant the calling Gradle CI job `contents: read`, `packages: read` and
`id-token: write`. Bind the repository to its SonarQube Cloud project, enable
secretless analysis for GitHub Actions in the organization and turn off automatic
analysis for that project. Keep the project key and organization in Gradle.
The scanner receives a short-lived token only during the analysis step.

Pushes, manual runs and same-repository pull requests run the scanner.
Fork and Dependabot pull requests still build and test without a scan.
Authentication failure on an eligible run fails CI.
