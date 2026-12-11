# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/).

## [1.5.0] — 2026-12-11

### Added
- Root-cause clustering for more languages: Python (pytest, unittest),
  JavaScript (Playwright, Jest), Go, Rust, Ruby, PHP, C++, and Swift.
  Previously only Java, .NET, and Jest failures were grouped reliably.
- `get_server_info`: the version of this server, the state of the TeamCity
  connection, and whether the default build configuration exists. `npx teamcity-qa-mcp --version` prints the version in a terminal.
- `get_test_history`: optional `buildTypeId`, and the configuration, branch,
  and agent of each run — so one test's results in different environments no
  longer look like flakiness.
- `get_failed_tests`: `offset` and `limit`, plus `totalFailedTests` and
  `hasMore` in the response.
- Tool annotations: MCP clients can see which tools are read-only.

### Changed
- `get_failed_build_analysis_context` compares with the last green build of the
  **same configuration and branch, before the analyzed build**. If the branch
  has no green build, it uses the default branch and says so (`baselineRule`);
  if there is nothing to compare with, it explains why (`noComparisonReason`).
- Clusters ignore some values that change between runs: long record IDs, UUIDs,
  timestamps, memory addresses, and line numbers. Values inside comparisons
  (`expected X but was Y`) always count.
- Cross-config clusters of generic types (`AssertionError`,
  `NullPointerException`, `TimeoutError`, …) also need the same message, so
  unrelated failures are less often reported as one cause. `matchedBy` tells what matched.
- Responses stay compact for builds with thousands of failures: at most 25
  clusters with 20 test names each (`omittedClusters` and `omittedTestNames`
  count the rest), and at most 50 `newFailures` per configuration.
- `find_failure_across_builds` also finds wrapped exceptions (`Caused by`).
- `compare_builds` with `group_by_class` and `classPattern` filters understand
  Go, Rust, PHP, and JavaScript test names.

### Fixed
- The baseline came from the default configuration and could be newer than the
  failed build, which produced wrong "new failures".
- Only the first 100 failed tests of a build were analyzed, without a warning.
- `get_test_history` failed for test names with parentheses or commas.

### Removed
- `TEAMCITY_SIMILAR_FAILURES_LIMIT`, which had no effect.

## [1.4.1] — 2026-12-10

### Changed
- `docs/getting-started.md`: collapsible setup instructions for Claude Code,
  Codex, and Claude Desktop on Windows, macOS, and Linux, a clearer connection
  check, and Windows troubleshooting. The README now links to it instead of
  repeating the command.
- Log excerpts find error lines from more languages and tools: Python, Go,
  Rust, Ruby, C/C++, .NET, and JavaScript, in addition to Java. Exception
  names such as `IllegalStateException` are now recognized too.

### Fixed
- Log excerpt: a long log tail no longer pushes out all error windows, and an
  oversized tail keeps the end of the log instead of its beginning.
- Log excerpt: multi-digit and negative exit codes (`137`, `-1073741819`)
  are recognized as errors.

## [1.4.0] — 2026-10-27

### Changed
- **Node.js 22 or newer is required; Node.js 24 LTS is recommended.**
  Node.js 20 reached end-of-life on 2026-04-30 and no longer receives
  security updates, so it is no longer supported. `engines` is now
  `>=22` (npm warns on older versions) and CI runs on Node.js 22 and 24.
- `zod` upgraded from v3 to v4; the minimum `@modelcontextprotocol/sdk` is
  now 1.32.1. Tool names, input schemas, and responses are unchanged.

### Security
- Fixed GHSA-mrhx-c7xc-m3w5 (zod: memory exhaustion while validating
  oversized constrained collections) by upgrading to zod 4.6.7.
- Updated the lockfile for transitive dependencies of the MCP SDK:
  body-parser 2.4.0 (GHSA-27r3-jxmh-p828), qs 6.17.0
  (GHSA-6pq8-jhm2-2vcw), fast-uri 3.1.9 (GHSA-w74x-v6f9-j3xg and
  related advisories).

## [1.3.1] — 2026-08-24

### Added
- MPL-2.0 license — the repository had no license file before this release.
- npm registry metadata: `license`, `author`, `engines` (Node >= 20),
  `repository`, `bugs`, `homepage`, `keywords`.
- README sections for first-time readers: `Requirements`, `Is this for you?`,
  and `Data, permissions & scope` — what is read, what reaches the AI provider,
  where the token is stored, and what the server never does.
- Issue template, and sample report screenshots in the README.

### Changed
- Published to npm: the documented install is now `npx -y teamcity-qa-mcp`,
  with the GitHub install kept as a fallback. `setup-desktop` writes the npm
  package name into the Claude Desktop config instead of a git URL.
- `docs/getting-started.md` is one bounded evaluation path with a success
  criterion and a feedback step; `docs/cowork-plugin.md` merged into
  `plugin/README.md`; the README tool reference moved down and collapsed.

### Fixed
- Corrected the "read-only token" instruction: TeamCity tokens inherit the
  permissions of the account that creates them.

## [1.3.0] — 2026-07-07

### Added
- Claude plugin in the repository (`plugin/`): 7 commands and 2 skills; the
  repo root `.claude-plugin/marketplace.json` makes it installable via
  `/plugin marketplace add kate-horshchar/teamcity-qa-mcp`.
- `/generate-report` command and `html-report` skill: self-contained HTML
  build-health reports (inline CSS, no JavaScript, zero external requests)
  with a reference template; works for a config, a list, or a whole project,
  and is autonomous enough for scheduled daily health checks.
- `prompts/` — standalone prompts for any MCP-compatible AI client, generated
  from the plugin (`npm run build:prompts`) with skills and the report
  template inlined; a vitest guard fails when prompts drift out of sync.
- `npm run pack-plugin` — builds `teamcity-qa.zip` for Claude Cowork
  organization upload.
- Documentation: rewritten README (problem → solution → features → tools →
  roadmap), `docs/` (getting started, root cause detection, multi-config,
  plugin), anonymized `examples/` including a sample HTML report.
- `RELEASING.md` and this changelog.

### Changed
- The MCP server version is now read from `package.json` (single source)
  instead of being hardcoded.
- `get_multi_config_failure_summary` per-config entries now return compact
  `buildsInWindow` counts (total/passed/failed/running) instead of the full
  build list, keeping project-wide responses small; use `list_recent_builds`
  for a single configuration's build list.
- Plugin README: corrected the environment variable name to `TEAMCITY_URL`.

### Fixed
- Resolved dependency security advisories (`npm audit fix` plus an `esbuild`
  override); all flagged packages were dev/test-only and never shipped.

## [1.2.0] — 2026-07-07

### Added
- `get_multi_config_failure_summary` — aggregate failure analysis across a
  build configuration, an explicit list, or a whole project (nested
  subprojects included): one overall summary, cross-config root-cause
  clusters (infrastructure signal), and a per-config breakdown with isolated
  per-config errors. Cost controls: `sinceHours` (default 24),
  `maxBuildsPerConfig` (default 10), optional `newFailuresOnly`.
- `list_project_build_configs` — list all build configurations of a project,
  including nested subprojects.
- Flexible targeting for existing tools: `list_recent_builds` and
  `find_failure_across_builds` accept optional `buildTypeId`, `buildTypeIds`,
  or `projectId` (at most one); without a target their behavior is unchanged.
- Build cards now include `buildTypeId`.

### Fixed
- Tests are no longer compiled into `dist/` (they were shipped in the
  published package and executed twice by vitest).

## [1.1.2] — 2026-03-19

### Fixed
- MCP server name in `.mcp.json` so runtime config persistence finds the
  project-scope entry.

## [1.1.1] — 2026-03-19

### Changed
- Runtime config changes (`set_build_type_id`, `set_auth_token`) persist to
  all config files found (Claude Code, Claude Desktop, `.env`), not only the
  first one.

## [1.1.0] — 2026-03-19

### Added
- Runtime configuration tools: `set_build_type_id`, `set_auth_token`, with
  persistence to Claude Code / Claude Desktop / `.env` config files.
- `get_green_build_diff_context` — one-call context for comparing green
  builds, with class-grouped diff and neighboring-build validation.
- `get_build_tests` — browse tests of any build with filters and pagination.
- Regex search across the full build log in `get_build_log_excerpt`.

## [1.0.0] — 2026-03-09

### Added
- Initial release: read-only TeamCity MCP server (stdio) with build
  discovery, failure investigation, test history, root-cause clustering,
  build comparison, and aggregated analysis contexts; Claude Desktop setup
  script and live smoke test.

[1.5.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/kate-horshchar/teamcity-qa-mcp/releases/tag/v1.0.0
