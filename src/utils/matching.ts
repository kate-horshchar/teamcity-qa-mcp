// ── Failure clustering and cross-build matching ─────────────────────

import { extractExceptionType, extractRootCause, rootCauseKey } from "./failure-text.js";

/** Keeps responses compact when one cause breaks hundreds of tests. */
const MAX_TEST_NAMES_PER_CLUSTER = 20;
const MAX_CLUSTERS = 25;

export interface FailureCluster {
  rootCause: string;
  exceptionType: string | null;
  count: number;
  /** Affected tests, at most MAX_TEST_NAMES_PER_CLUSTER. */
  testNames: string[];
  /** How many affected tests are not listed in testNames. */
  omittedTestNames?: number;
}

/**
 * Cluster failed tests by root cause. Each cluster shows the message of
 * its first test.
 */
export function clusterByRootCause(
  tests: Array<{ testName: string; details: string }>,
): FailureCluster[] {
  const clusterMap = new Map<string, FailureCluster>();

  for (const test of tests) {
    const key = rootCauseKey(test.details);
    const existing = clusterMap.get(key);

    if (!existing) {
      clusterMap.set(key, {
        rootCause: extractRootCause(test.details),
        exceptionType: extractExceptionType(test.details),
        count: 1,
        testNames: [test.testName],
      });
      continue;
    }

    existing.count++;
    if (existing.testNames.length < MAX_TEST_NAMES_PER_CLUSTER) {
      existing.testNames.push(test.testName);
    } else {
      existing.omittedTestNames = (existing.omittedTestNames ?? 0) + 1;
    }
  }

  // Sort by count descending
  return Array.from(clusterMap.values()).sort((a, b) => b.count - a.count);
}

/**
 * The biggest clusters, as response fields. A build where every test fails
 * differently would otherwise return thousands of clusters.
 */
export function limitClusters(clusters: FailureCluster[]): {
  shown: FailureCluster[];
  omitted: { omittedClusters?: { count: number; failedTests: number } };
} {
  const rest = clusters.slice(MAX_CLUSTERS);
  return {
    shown: clusters.slice(0, MAX_CLUSTERS),
    omitted: rest.length === 0
      ? {}
      : { omittedClusters: { count: rest.length, failedTests: rest.reduce((sum, c) => sum + c.count, 0) } },
  };
}

/**
 * Check if a failure message matches a search query.
 * Supports matching by exception type or message fragment.
 */
export function matchesFailurePattern(
  details: string,
  exceptionType?: string,
  messageFragment?: string,
): boolean {
  if (!details) return false;

  if (exceptionType) {
    const wanted = exceptionType.toLowerCase();
    if (extractExceptionType(details)?.toLowerCase().includes(wanted)) return true;
    // A wrapped exception ("Caused by: ...") is not the extracted type
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`Caused by: [\\w.$]*${escaped}|(?:^|[^\\w$])${escaped}(?![\\w$])`, "i").test(details)) return true;
  }

  if (messageFragment) {
    if (details.toLowerCase().includes(messageFragment.toLowerCase())) {
      return true;
    }
  }

  return false;
}
