// ── TeamCity HTTP Client ────────────────────────────────────────────
//
// Central client for all TeamCity REST API communication.
// Uses Bearer token auth. All methods are read-only.

import type { McpConfig } from "./schemas/common.js";
import { baselineLocator, buildsLocator, testHistoryLocator } from "./utils/target-resolution.js";

const REQUEST_TIMEOUT_MS = 30_000;

const BUILD_LIST_FIELDS =
  "build(id,number,buildTypeId,status,state,branchName,startDate,finishDate,queuedDate,statusText,webUrl)";

export class TeamCityClient {
  private baseUrl: string;
  private token: string;
  private config: McpConfig;

  constructor(config: McpConfig) {
    this.baseUrl = config.teamcityUrl;
    this.token = config.teamcityToken;
    this.config = config;
  }

  // ── Generic request helpers ─────────────────────────────────────

  private async fetchJson<T = unknown>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new TeamCityApiError(
        `TeamCity API error: ${response.status} ${response.statusText}`,
        response.status,
        body,
      );
    }

    return response.json() as Promise<T>;
  }

  private async fetchText(path: string): Promise<string> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "text/plain",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new TeamCityApiError(
        `TeamCity API error: ${response.status} ${response.statusText}`,
        response.status,
        body,
      );
    }

    return response.text();
  }

  // ── Build endpoints ─────────────────────────────────────────────

  /**
   * List recent builds for the configured build type.
   * TC API: GET /app/rest/builds?locator=buildType:{id},count:{n}
   */
  async getBuilds(limit?: number, status?: string): Promise<unknown[]> {
    return this.getBuildsForLocator(`buildType:${this.config.buildTypeId}`, {
      count: limit,
      status,
    });
  }

  /**
   * List recent builds for an arbitrary target locator part, e.g.
   * `buildType:(id:X)` or `affectedProject:(id:P)` (project including
   * nested subprojects). Optionally restricted to a time window via
   * sinceDate (TeamCity timestamp, yyyyMMddTHHmmss+ZZZZ).
   */
  async getBuildsForLocator(
    targetPart: string,
    opts?: { count?: number; status?: string; sinceDate?: string },
  ): Promise<unknown[]> {
    const locator = buildsLocator(targetPart, {
      count: opts?.count ?? this.config.defaultLookbackBuilds,
      status: opts?.status,
      sinceDate: opts?.sinceDate,
    });
    const data = await this.fetchJson<{ build?: unknown[] }>(
      `/app/rest/builds?locator=${encodeURIComponent(locator)}&fields=${BUILD_LIST_FIELDS}`,
    );
    return data.build ?? [];
  }

  /**
   * List build configurations of a project.
   * TC API: GET /app/rest/buildTypes?locator=affectedProject:(id:{projectId})
   *
   * `affectedProject` matches direct AND indirect parents, i.e. includes
   * configurations from nested subprojects; `project` matches the direct
   * parent only.
   */
  async getProjectBuildTypes(projectId: string, includeSubprojects = true): Promise<unknown[]> {
    const dimension = includeSubprojects ? "affectedProject" : "project";
    const locator = `${dimension}:(id:${projectId})`;
    const data = await this.fetchJson<{ buildType?: unknown[] }>(
      `/app/rest/buildTypes?locator=${encodeURIComponent(locator)}&fields=buildType(id,name,projectId,projectName,paused,webUrl)`,
    );
    return data.buildType ?? [];
  }

  /**
   * Get all tests for a build with pagination. Used for compare_builds.
   * TC paginates at ~100-500 items; this collects all pages.
   */
  async getAllTests(buildId: number): Promise<unknown[]> {
    const pageSize = 500;
    let start = 0;
    const allTests: unknown[] = [];

    while (true) {
      const locator = `build:(id:${buildId}),start:${start},count:${pageSize}`;
      const data = await this.fetchJson<{ testOccurrence?: unknown[]; count?: number; nextHref?: string }>(
        `/app/rest/testOccurrences?locator=${encodeURIComponent(locator)}&fields=count,nextHref,testOccurrence(name,status)`,
      );
      const page = data.testOccurrence ?? [];
      allTests.push(...page);

      // Stop if we got less than a full page or no nextHref
      if (page.length < pageSize || !data.nextHref) break;
      start += pageSize;
    }

    return allTests;
  }

  /**
   * Get detailed info for a single build.
   * TC API: GET /app/rest/builds/id:{buildId}
   */
  async getBuild(buildId: number): Promise<unknown> {
    return this.fetchJson(
      `/app/rest/builds/id:${buildId}?fields=id,number,status,state,branchName,defaultBranch,startDate,finishDate,queuedDate,statusText,webUrl,buildTypeId,buildType(id),triggered(type,user(username),date),agent(id,name),revisions(revision(version,vcs-branch-name))`,
    );
  }

  /**
   * Last green build before the given one, for comparison: same
   * configuration and branch, falling back to the default branch when the
   * branch has never been green. Never returns an unrelated build.
   */
  async findBaselineBuild(rawBuild: any): Promise<BaselineResult> {
    const buildId: number = rawBuild.id;
    const buildTypeId: string | undefined = rawBuild.buildTypeId ?? rawBuild.buildType?.id;
    if (!buildTypeId) return { build: null, reason: "The build has no build configuration" };

    const lookup = async (branch?: { default: true } | { name: string }) => {
      const locator = baselineLocator({ buildId, buildTypeId, branch });
      const data = await this.fetchJson<{ build?: Array<{ id: number; number?: string }> }>(
        `/app/rest/builds?locator=${encodeURIComponent(locator)}&fields=${BUILD_LIST_FIELDS}`,
      );
      return (data.build ?? []).find((b) => b.id !== buildId) ?? null;
    };

    if (!rawBuild.branchName || rawBuild.defaultBranch) {
      const build = await lookup(rawBuild.defaultBranch ? { default: true } : undefined);
      return build
        ? { build, rule: "last green build of the same configuration before this build" }
        : { build: null, reason: "No earlier green build of this configuration" };
    }

    const sameBranch = await lookup({ name: rawBuild.branchName });
    if (sameBranch) {
      return { build: sameBranch, rule: "last green build of the same configuration and branch before this build" };
    }
    const defaultBranch = await lookup({ default: true });
    return defaultBranch
      ? { build: defaultBranch, rule: `last green build on the default branch — branch '${rawBuild.branchName}' has no earlier green build` }
      : { build: null, reason: "No earlier green build of this configuration on this branch or the default branch" };
  }

  // ── Build problems ──────────────────────────────────────────────

  /**
   * Get build problems for a build.
   * TC API: GET /app/rest/problemOccurrences?locator=build:(id:{buildId})
   */
  async getBuildProblems(buildId: number): Promise<unknown[]> {
    const locator = `build:(id:${buildId})`;
    const data = await this.fetchJson<{ problemOccurrence?: unknown[] }>(
      `/app/rest/problemOccurrences?locator=${encodeURIComponent(locator)}&fields=problemOccurrence(id,type,identity,details)`,
    );
    return data.problemOccurrence ?? [];
  }

  // ── Test occurrences ────────────────────────────────────────────

  /**
   * Get all failed tests for a build, page by page.
   * TC API: GET /app/rest/testOccurrences?locator=build:(id:{buildId}),status:FAILURE
   */
  async getFailedTests(buildId: number): Promise<unknown[]> {
    const pageSize = 200; // smaller than in getAllTests: these pages carry stack traces
    const allTests: unknown[] = [];

    while (true) {
      const page = await this.getFailedTestsPage(buildId, allTests.length, pageSize);
      allTests.push(...page);
      if (page.length < pageSize) return allTests;
    }
  }

  /** One page of failed tests. */
  async getFailedTestsPage(buildId: number, start: number, count: number): Promise<unknown[]> {
    const locator = `build:(id:${buildId}),status:FAILURE,start:${start},count:${count}`;
    const data = await this.fetchJson<{ testOccurrence?: unknown[] }>(
      `/app/rest/testOccurrences?locator=${encodeURIComponent(locator)}&fields=testOccurrence(id,name,status,duration,details,currentlyMuted,currentlyInvestigated)`,
    );
    return data.testOccurrence ?? [];
  }

  /**
   * Get detailed info for a single test occurrence.
   * TC API: GET /app/rest/testOccurrences/{testOccurrenceId}
   *
   * The testOccurrenceId is typically in the format:
   *   build:(id:12345),id:67890
   * or a URL-encoded locator returned by previous calls.
   */
  async getTestOccurrence(testOccurrenceId: string): Promise<unknown> {
    return this.fetchJson(
      `/app/rest/testOccurrences/${encodeURIComponent(testOccurrenceId)}?fields=id,name,status,duration,details,currentlyMuted,currentlyInvestigated,build(id,number),test(name,parsedTestName(testMethodName)),expectedValue,actualValue,metadata`,
    );
  }

  /**
   * Get recent history for a specific test (by test name), optionally in
   * one build configuration.
   * TC API: GET /app/rest/testOccurrences?locator=test:(name:{testName}),count:{limit}
   */
  async getTestHistory(testName: string, limit?: number, buildTypeId?: string): Promise<unknown[]> {
    const count = limit ?? this.config.defaultLookbackBuilds;
    const locator = testHistoryLocator(testName, count, buildTypeId);
    const data = await this.fetchJson<{ testOccurrence?: unknown[] }>(
      `/app/rest/testOccurrences?locator=${encodeURIComponent(locator)}&fields=testOccurrence(id,name,status,duration,build(id,number,finishDate,startDate,buildTypeId,branchName,agent(name)))`,
    );
    return data.testOccurrence ?? [];
  }

  // ── Changes ─────────────────────────────────────────────────────

  /**
   * Get changes associated with a build.
   * TC API: GET /app/rest/changes?locator=build:(id:{buildId})
   */
  async getBuildChanges(buildId: number): Promise<unknown[]> {
    const locator = `build:(id:${buildId})`;
    const data = await this.fetchJson<{ change?: unknown[] }>(
      `/app/rest/changes?locator=${encodeURIComponent(locator)}&fields=change(id,version,username,date,comment,files(file(file,changeType)))`,
    );
    return data.change ?? [];
  }

  // ── Build log ───────────────────────────────────────────────────

  /**
   * Download the build log as plain text.
   *
   * IMPORTANT: Uses downloadBuildLog.html endpoint, NOT /app/rest/builds/.../log
   * The REST endpoint is write-oriented and not suitable for log retrieval.
   */
  async downloadBuildLog(buildId: number): Promise<string> {
    return this.fetchText(
      `/downloadBuildLog.html?buildId=${buildId}&plain=true`,
    );
  }

  // ── Paginated test access ──────────────────────────────────────

  /**
   * Get a page of test occurrences with optional server-side status filter.
   * Unlike getAllTests(), does NOT auto-collect all pages.
   */
  async getTestsPage(
    buildId: number,
    options?: { status?: string; start?: number; count?: number },
  ): Promise<{ tests: unknown[]; hasMore: boolean }> {
    const start = options?.start ?? 0;
    const count = options?.count ?? 100;
    let locator = `build:(id:${buildId}),start:${start},count:${count}`;
    if (options?.status) {
      locator += `,status:${options.status}`;
    }
    const data = await this.fetchJson<{ testOccurrence?: unknown[]; nextHref?: string }>(
      `/app/rest/testOccurrences?locator=${encodeURIComponent(locator)}&fields=nextHref,testOccurrence(name,status,duration)`,
    );
    return {
      tests: data.testOccurrence ?? [],
      hasMore: !!data.nextHref,
    };
  }

  // ── Runtime config mutation ───────────────────────────────────

  /**
   * Update the bearer token at runtime.
   * Required because the constructor copies the token into a private field;
   * mutating config.teamcityToken alone would not update this.token.
   */
  updateToken(newToken: string): void {
    this.token = newToken;
    this.config.teamcityToken = newToken;
  }

  // ── Server ──────────────────────────────────────────────────────

  /** TeamCity server version, e.g. "2026.1.4 (build 222865)". */
  async getServerVersion(): Promise<string> {
    const data = await this.fetchJson<{ version?: string }>("/app/rest/server?fields=version");
    return data.version ?? "unknown";
  }

  /** Whether a build configuration exists and is visible to the token. */
  async buildTypeExists(buildTypeId: string): Promise<boolean> {
    try {
      await this.fetchJson(`/app/rest/buildTypes/id:${encodeURIComponent(buildTypeId)}?fields=id`);
      return true;
    } catch (err) {
      if (err instanceof TeamCityApiError && (err.statusCode === 404 || err.statusCode === 403)) return false;
      throw err;
    }
  }

  // ── Convenience ─────────────────────────────────────────────────

  /** Count of failed tests for a build (lightweight). */
  async getFailedTestCount(buildId: number): Promise<number> {
    // Explicit count: otherwise TeamCity counts one page only
    const locator = `build:(id:${buildId}),status:FAILURE,count:100000`;
    const data = await this.fetchJson<{ count?: number }>(
      `/app/rest/testOccurrences?locator=${encodeURIComponent(locator)}&fields=count`,
    );
    return data.count ?? 0;
  }

  /** Count of build problems for a build (lightweight). */
  async getBuildProblemCount(buildId: number): Promise<number> {
    const locator = `build:(id:${buildId})`;
    const data = await this.fetchJson<{ count?: number }>(
      `/app/rest/problemOccurrences?locator=${encodeURIComponent(locator)}&fields=count`,
    );
    return data.count ?? 0;
  }

}

// ── Types ─────────────────────────────────────────────────────────

export type BaselineResult =
  | { build: { id: number; number?: string }; rule: string }
  | { build: null; reason: string };

// ── Error class ───────────────────────────────────────────────────

export class TeamCityApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly responseBody: string,
  ) {
    super(message);
    this.name = "TeamCityApiError";
  }
}
