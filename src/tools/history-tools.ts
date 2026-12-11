// ── History & Pattern Tools ──────────────────────────────────────────
//
// Tools: get_test_history, cluster_build_failures, find_failure_across_builds

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TeamCityClient } from "../client.js";
import type { McpConfig } from "../schemas/common.js";
import { success, failure, errorMessage, BuildIdInput, READ_ONLY } from "../schemas/common.js";
import { normalizeTestHistoryEntry, normalizeFailedTest, normalizeBuildCard } from "../utils/normalization.js";
import { clusterByRootCause, limitClusters, matchesFailurePattern } from "../utils/matching.js";
import {
  validateTarget,
  singleConfigLocatorPart,
  projectLocatorPart,
} from "../utils/target-resolution.js";
import { sortBuildCardsByStartDateDesc } from "../utils/multi-config-aggregation.js";

export function registerHistoryTools(
  server: McpServer,
  client: TeamCityClient,
  config: McpConfig,
): void {
  // ── get_test_history ──────────────────────────────────────────

  const TestHistoryInput = z.object({
    testName: z.string().describe("Fully-qualified test name"),
    limit: z.number().optional().describe("Max history entries to return"),
    buildTypeId: z
      .string()
      .optional()
      .describe("Only runs in this build configuration. Recommended for flaky analysis: the same test may run in several configurations (browsers, environments), and their results should not be mixed."),
  });

  server.tool(
    "get_test_history",
    "Get recent execution history for a specific test. Returns build IDs, dates, statuses, durations, and where each run happened (configuration, branch, agent). Useful for detecting flaky patterns. Without buildTypeId, covers every configuration that runs the test.",
    TestHistoryInput.shape,
    READ_ONLY,
    async ({ testName, limit, buildTypeId }) => {
      try {
        const raw = await client.getTestHistory(testName, limit, buildTypeId);
        const history = raw.map(normalizeTestHistoryEntry);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(success(history), null, 2) }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(failure(errorMessage(err))) }],
          isError: true,
        };
      }
    },
  );

  // ── cluster_build_failures ────────────────────────────────────

  server.tool(
    "cluster_build_failures",
    "Group all failed tests in a build by root cause. Instead of listing 43 failures individually, returns clusters like '1 root cause: AuthException 503, affects 43 tests'. Sorted by cluster size descending.",
    BuildIdInput.shape,
    READ_ONLY,
    async ({ buildId }) => {
      try {
        const raw = await client.getFailedTests(buildId);
        const tests = raw.map(normalizeFailedTest);

        const clusters = clusterByRootCause(
          tests.map((t) => ({ testName: t.testName, details: t.details ?? "" })),
        );

        const { shown, omitted } = limitClusters(clusters);

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(success({
              buildId,
              totalFailures: tests.length,
              clusterCount: clusters.length,
              clusters: shown,
              ...omitted,
            }), null, 2),
          }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(failure(errorMessage(err))) }],
          isError: true,
        };
      }
    },
  );

  // ── find_failure_across_builds ────────────────────────────────

  const FailureAcrossBuildsInput = z.object({
    exceptionType: z.string().optional().describe("Exception type to search for (e.g. 'AutotestAuthException')"),
    messageFragment: z.string().optional().describe("Text fragment to search in failure messages (e.g. '503')"),
    buildLimit: z.number().optional().describe("Number of recent builds to search (default: 10). When several configurations are targeted, applies per configuration."),
    buildTypeId: z
      .string()
      .optional()
      .describe("Search a specific build configuration instead of the configured default."),
    buildTypeIds: z
      .array(z.string())
      .optional()
      .describe("Search several build configurations (buildLimit applies per configuration)."),
    projectId: z
      .string()
      .optional()
      .describe("Search a whole TeamCity project, including nested subprojects."),
  });

  server.tool(
    "find_failure_across_builds",
    "Search for a specific failure pattern across recent builds. Answers 'is this a new problem or recurring?' by checking if the same exception or error message appeared in previous builds. By default searches the configured build configuration; optionally target another configuration, a list, or a whole project (provide at most one of buildTypeId, buildTypeIds, projectId) — the same pattern hitting several configurations is a strong infrastructure signal. Returns a per-build breakdown.",
    FailureAcrossBuildsInput.shape,
    READ_ONLY,
    async ({ exceptionType, messageFragment, buildLimit, buildTypeId, buildTypeIds, projectId }) => {
      try {
        if (!exceptionType && !messageFragment) {
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(failure("At least one of exceptionType or messageFragment is required")),
            }],
            isError: true,
          };
        }

        const targetError = validateTarget({ buildTypeId, buildTypeIds, projectId });
        if (targetError) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(failure(targetError)) }],
            isError: true,
          };
        }

        const limit = buildLimit ?? 10;

        let buildCards;
        if (buildTypeIds) {
          const perConfig = await Promise.all(
            buildTypeIds.map((id) =>
              client.getBuildsForLocator(singleConfigLocatorPart(id), { count: limit }),
            ),
          );
          buildCards = sortBuildCardsByStartDateDesc(perConfig.flat().map(normalizeBuildCard));
        } else if (buildTypeId || projectId) {
          const targetPart = buildTypeId
            ? singleConfigLocatorPart(buildTypeId)
            : projectLocatorPart(projectId!);
          const rawBuilds = await client.getBuildsForLocator(targetPart, { count: limit });
          buildCards = rawBuilds.map(normalizeBuildCard);
        } else {
          // Default: configured build configuration, unchanged behavior
          const rawBuilds = await client.getBuilds(limit);
          buildCards = (rawBuilds as any[]).map(normalizeBuildCard);
        }

        const builds: Array<{
          buildId: number;
          buildNumber: string;
          buildTypeId: string | undefined;
          status: string;
          finishDate: string | undefined;
          matchingTests: number;
          totalFailedTests: number;
        }> = [];

        for (const card of buildCards) {
          const rawTests = await client.getFailedTests(card.buildId);
          const tests = rawTests.map(normalizeFailedTest);

          const matching = tests.filter((t) =>
            matchesFailurePattern(t.details ?? "", exceptionType, messageFragment),
          );

          if (matching.length > 0) {
            builds.push({
              buildId: card.buildId,
              buildNumber: card.buildNumber,
              buildTypeId: card.buildTypeId,
              status: card.status,
              finishDate: card.finishDate,
              matchingTests: matching.length,
              totalFailedTests: tests.length,
            });
          }
        }

        const searchPattern = [
          exceptionType ? `exception: ${exceptionType}` : null,
          messageFragment ? `message: "${messageFragment}"` : null,
        ].filter(Boolean).join(", ");

        const firstSeen = builds.length > 0 ? builds[builds.length - 1] : null;
        const lastSeen = builds.length > 0 ? builds[0] : null;

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(success({
              searchPattern,
              buildsSearched: buildCards.length,
              buildsWithMatch: builds.length,
              firstSeen: firstSeen ? { buildId: firstSeen.buildId, buildNumber: firstSeen.buildNumber, finishDate: firstSeen.finishDate } : null,
              lastSeen: lastSeen ? { buildId: lastSeen.buildId, buildNumber: lastSeen.buildNumber, finishDate: lastSeen.finishDate } : null,
              builds,
            }), null, 2),
          }],
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(failure(errorMessage(err))) }],
          isError: true,
        };
      }
    },
  );
}
