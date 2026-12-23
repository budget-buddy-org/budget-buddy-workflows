# Verification record

## Current rollout

The [consumer alignment audit](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/workflows/audit-consumers.yml) resolves the [latest immutable library release](https://github.com/budget-buddy-org/budget-buddy-workflows/releases/latest) to its tag commit, verifies [main push validation](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/workflows/validate.yml?query=branch%3Amain+event%3Apush) for that commit and checks all four default branches. Unreleased changes on library main do not advance the target. Check the release tag, SHA and run date before using the result for rollback.

After the rollout PRs merge, dispatch the alignment audit. For a breaking interface change, add an entry below naming the migration, affected consumers, and links to the consumer PRs and their verification. Record outstanding production checks explicitly. Keep immutable revisions under dated Historical headings so the current instructions stay valid when pins advance.

## Interface changes

### Optional Java version input

The shared Java setup defaults to 25 and accepts a `java-version` override.
Existing file-based consumers keep their JDK until they remove the file.
Upgrade all pins in each service together before removing `.java-version` and
its path filters. Verify the default and override with the workflow regression
suite and run the Gradle and image checks on the migrated services.

### Version 5 cleanup

Use `pr-title.yml` in the `commitlint` job. The old commit-history workflow and action are retired. Pass `profile: application` or `profile: contracts` to `release.yml` and run project checks before calling it.

Use `build-image.yml` on published releases or manual dispatch. Default-branch pushes no longer promote `latest` directly. Only the current release updates that alias. Signing requires the canonical `budget-buddy-workflows` publisher.

All four consumers already use these interfaces. Their [v4 alignment audit](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/runs/51282100629) covers [MCP #10](https://github.com/budget-buddy-org/budget-buddy-mcp-server/pull/10), [API #278](https://github.com/budget-buddy-org/budget-buddy-api/pull/278), [web #240](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/240) and [contracts #188](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/188). For v5, update the pins together within each repository and rerun the release preview before merging.

### Application-owned runtimes

Before adopting this interface, add the runtime files alongside the workflow pins. Earlier library revisions keep their existing behavior.

- [API #272](https://github.com/budget-buddy-org/budget-buddy-api/pull/272) and [MCP #5](https://github.com/budget-buddy-org/budget-buddy-mcp-server/pull/5) use `.java-version` for Gradle and CI. Verify the build, integration tests and both native image checks.
- [Contracts #183](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/183) uses both `.java-version` and `.node-version`. Verify generation, TypeScript checks and the Maven publication consumer.
- [Web #229](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/229) pins Node to the Dockerfile default. Verify lint, build, tests and both native image checks.

The Node consumers retain their own pnpm declarations and lockfiles. Check that shared tooling upgrades leave these files unchanged. A successful preview does not establish production publication.

### Gradle CI authentication

API and MCP server callers must replace the stored Sonar secret mapping with job-level OIDC permission when advancing their shared pins. Verify both the OIDC and Gradle analysis steps on each PR and main push, then confirm the matching revision and coverage in SonarQube Cloud. Earlier pins still require the stored credential.

### Retired contracts validation workflow

Contracts callers must provide their own validation job before advancing past [library PR #27](https://github.com/budget-buddy-org/budget-buddy-workflows/pull/27). [Contracts PR #169](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/169) migrated the only caller and ran its PR checks. Existing callers can use the earlier pinned library while migrating.

### Application release profiles

Version 4 removes `gradle-app` and `web-app`. Switch to `profile: application` before updating the pin. The release tag supplies the image version. MCP already uses `application`, and the `contracts` profile is unchanged.

| Migration | Manual preview | GitHub release | Tagged image |
| --- | --- | --- | --- |
| [API #254](https://github.com/budget-buddy-org/budget-buddy-api/pull/254) | [Passed](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/51275821511) | [v1.18.0](https://github.com/budget-buddy-org/budget-buddy-api/releases/tag/v1.18.0) | [Published](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/45197044322) |
| [Web #211](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/211), [#239](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/239) | [Passed](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/51276732798) | [v4.19.3](https://github.com/budget-buddy-org/budget-buddy-web-app/releases/tag/v4.19.3) | [Published](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/51278085806) |

## Historical verification — 2026-12-22

### Signed Dependabot updates

The [v3.0.1 release](https://github.com/budget-buddy-org/budget-buddy-workflows/releases/tag/v3.0.1) resolved to `fd68bbb0daa9e29e681e04ce43ec8d6f1236e8c1`. Each consumer exempted only this library from the GitHub Actions cooldown. Dependabot opened one signed PR per repository. All four previews passed without publishing. The [alignment audit](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/runs/51130039665) confirmed all 39 pins after merge.

| Consumer | Dependabot PR | Pins | Release preview |
| --- | --- | ---: | --- |
| API | [#274](https://github.com/budget-buddy-org/budget-buddy-api/pull/274) | 11 | [Passed](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/51069078328) |
| MCP | [#7](https://github.com/budget-buddy-org/budget-buddy-mcp-server/pull/7) | 11 | [Passed](https://github.com/budget-buddy-org/budget-buddy-mcp-server/actions/runs/51067311258) |
| Web | [#231](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/231) | 9 | [Passed](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/51068799986) |
| Contracts | [#185](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/185) | 8 | [Passed](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/51129412856) |

### Application runtime migration

[Library #42](https://github.com/budget-buddy-org/budget-buddy-workflows/pull/42) passed [main validation](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/runs/50989484092) at `6b7cab58e3d04a6ee1fbd91b32291be33318d310`. The [post-merge alignment audit](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/runs/51001989024) confirmed all 39 references on this commit before release-based selection was introduced.

| Consumer | References | Release preview | Main run |
| --- | ---: | --- | --- |
| API | 11 | [Passed](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/50989819844) | [Passed](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/51001919185) |
| MCP | 11 | [Passed](https://github.com/budget-buddy-org/budget-buddy-mcp-server/actions/runs/50989819292) | [Passed](https://github.com/budget-buddy-org/budget-buddy-mcp-server/actions/runs/51001876474) |
| Web | 9 | [Passed](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/50989695218) | [Passed](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/51001956198) |
| Contracts | 8 | [Passed](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/50993546848) | [Passed](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/51001898874) |

All four release jobs found no release-worthy changes. No application tag or production artifact was published by this migration.

## Historical verification — 2026-11-23

Library main passed [validation at `bb258fd511c836146d959f8ee015872faf7ccb0e`](https://github.com/budget-buddy-org/budget-buddy-workflows/actions/runs/45200896419). A library validation run establishes the rollout target. Consult the alignment audit above for consumer adoption.

## Historical verification — 2026-11-15

| Area | Evidence |
| --- | --- |
| Runtime automation with scoped App, default token read-only | [Updater run](https://github.com/budget-buddy-org/ci-workflows/actions/runs/43730619431) opened [runtime PR #10](https://github.com/budget-buddy-org/ci-workflows/pull/10), which passed CI and merged. Workflow review approval remains disabled. |
| Contracts shared validation and release preview | [PR #154](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/154), [preview](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/43733534554), [main release workflow](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/43737467947) passed. |
| API shared build and release preview | [PR #238](https://github.com/budget-buddy-org/budget-buddy-api/pull/238), [preview](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/43733527905), [main CI](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/43737480157) passed. |
| API explicit dependency submission | [Main submission](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/43737480269) passed with contract dependency access. |
| Web shared validation and release preview | [PR #193](https://github.com/budget-buddy-org/budget-buddy-web-app/pull/193), [preview](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/43733531129), [main CI](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/43737491783) passed. |
| Shared container library | [Full fixture](https://github.com/budget-buddy-org/ci-workflows/actions/runs/43741898007) passed native amd64/arm64 builds, digest validation, both pulls, SARIF, actual vulnerability rejection, Cosign verification, and signed-digest tag copy. |
| API common-policy candidate | [Final run](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/43741927210) passed both native builds, the common CRITICAL gate on both platforms, both pulls, signer verification and signed-digest tag copy. |
| Web common-policy candidate | [Final run](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/43741944622) passed both native builds, non-root startup/runtime-config/SPA routing checks, the common CRITICAL gate, both pulls, signer verification and signed-digest tag copy. |
| Final app release previews | [API](https://github.com/budget-buddy-org/budget-buddy-api/actions/runs/43742451545) and [web](https://github.com/budget-buddy-org/budget-buddy-web-app/actions/runs/43742454899) passed using the final common library commit. |
| Final common runtime reader | [Contracts PR #155](https://github.com/budget-buddy-org/budget-buddy-contracts/pull/155) and [release preview](https://github.com/budget-buddy-org/budget-buddy-contracts/actions/runs/43742014211) validated the same library commit used by both apps. |
| Native audit cleanup | [iOS PR #114](https://github.com/budget-buddy-org/budget-buddy-ios-app/pull/114) merged after its iOS build and SonarCloud checks passed. |

The local regression suite covers real commitlint events and malicious text, frozen setup, write-job event boundaries, immutable action pins, mixed digest/source/version rejection, architecture coverage, vulnerability gates, signer/caller identity, idempotent version tags, and non-regressing latest aliases. Library PR validation runs that suite and actionlint automatically.

At the time of this run all three consumers used library commit `ad780d45400f3a82e82a817a8ad4cd1f5f89c989` for every shared workflow/action. Node/pnpm are read through one version action. Both apps use the same scan/sign/promotion policy with no caller overrides. Candidate validation uses temporary tags; production aliases are promoted on a genuine release.

Live validation caught and corrected Docker-media-type annotation loss in API buildpacks and a fixed CRITICAL Brotli issue in the former web base image. The web image now uses current Nginx with available Alpine security updates and runs as the nginx user; native smoke checks verify startup, runtime configuration, routing and non-root execution.
