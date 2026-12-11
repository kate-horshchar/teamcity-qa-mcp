// ── Test Diff Utilities ──────────────────────────────────────────────
//
// Shared utilities for diffing test sets between builds.
// Used by compare_builds, get_green_build_diff_context, and
// get_failed_build_analysis_context.

// ── Types ────────────────────────────────────────────────────────────

export interface TestStatusCounts {
  passed: number;
  failed: number;
  ignored: number;
  total: number;
}

export interface TestStatusMap {
  map: Map<string, string>;
  counts: TestStatusCounts;
}

export interface TestDiffResult {
  newFailures: string[];
  fixedTests: string[];
  sameFailures: string[];
  missingTests: string[];
  newTests: string[];
  becameIgnored: string[];
  becameActive: string[];
}

export interface TestDiffSummary {
  newFailures: number;
  fixedTests: number;
  sameFailures: number;
  missingTests: number;
  newTests: number;
  becameIgnored: number;
  becameActive: number;
}

export interface ClassDiffEntry {
  newFailures: number;
  fixedTests: number;
  sameFailures: number;
  missingTests: number;
  newTests: number;
  delta: string;
  details?: string[];
}

export type ClassGroupedDiff = Record<string, ClassDiffEntry>;

// ── Functions ────────────────────────────────────────────────────────

/**
 * Build a status map from raw TC test occurrences.
 * Expects objects with `name` and `status` fields.
 */
export function buildStatusMap(rawTests: unknown[]): TestStatusMap {
  const map = new Map<string, string>();
  for (const t of rawTests as Array<{ name?: string; status?: string }>) {
    map.set(t.name ?? "", t.status ?? "UNKNOWN");
  }

  const counts: TestStatusCounts = { passed: 0, failed: 0, ignored: 0, total: map.size };
  for (const status of map.values()) {
    if (status === "SUCCESS") counts.passed++;
    else if (status === "FAILURE") counts.failed++;
    else counts.ignored++;
  }

  return { map, counts };
}

/**
 * Compute a full diff between two test status maps.
 */
export function diffTestMaps(current: TestStatusMap, baseline: TestStatusMap): TestDiffResult {
  const newFailures: string[] = [];
  const fixedTests: string[] = [];
  const sameFailures: string[] = [];
  const newTests: string[] = [];
  const missingTests: string[] = [];
  const becameIgnored: string[] = [];
  const becameActive: string[] = [];

  for (const [name, currStatus] of current.map) {
    const baseStatus = baseline.map.get(name);

    if (!baseStatus) {
      newTests.push(name);
      continue;
    }

    if (currStatus === "FAILURE" && baseStatus !== "FAILURE") {
      newFailures.push(name);
    } else if (currStatus === "FAILURE" && baseStatus === "FAILURE") {
      sameFailures.push(name);
    } else if (currStatus !== "FAILURE" && baseStatus === "FAILURE") {
      fixedTests.push(name);
    }

    const currActive = currStatus === "SUCCESS" || currStatus === "FAILURE";
    const baseActive = baseStatus === "SUCCESS" || baseStatus === "FAILURE";
    if (currActive && !baseActive) {
      becameActive.push(name);
    } else if (!currActive && baseActive) {
      becameIgnored.push(name);
    }
  }

  for (const name of baseline.map.keys()) {
    if (!current.map.has(name)) {
      missingTests.push(name);
    }
  }

  return { newFailures, fixedTests, sameFailures, missingTests, newTests, becameIgnored, becameActive };
}

/**
 * Summarize a diff result into counts only.
 */
export function summarizeDiff(diff: TestDiffResult): TestDiffSummary {
  return {
    newFailures: diff.newFailures.length,
    fixedTests: diff.fixedTests.length,
    sameFailures: diff.sameFailures.length,
    missingTests: diff.missingTests.length,
    newTests: diff.newTests.length,
    becameIgnored: diff.becameIgnored.length,
    becameActive: diff.becameActive.length,
  };
}

/**
 * Truncate diff lists to `maxItems`, appending "... and N more" if needed.
 * Used for flat-mode compare_builds output.
 */
export function truncateDiff(
  diff: TestDiffResult,
  maxItems: number,
): Record<string, string[]> {
  const truncate = (list: string[]) =>
    list.length <= maxItems
      ? list
      : [...list.slice(0, maxItems), `... and ${list.length - maxItems} more`];

  return {
    newFailures: truncate(diff.newFailures),
    fixedTests: truncate(diff.fixedTests),
    sameFailures: truncate(diff.sameFailures),
    missingTests: truncate(diff.missingTests),
    newTests: truncate(diff.newTests),
    becameIgnored: truncate(diff.becameIgnored),
    becameActive: truncate(diff.becameActive),
  };
}

const IDENTIFIER = "[\\p{L}_$][\\p{L}\\p{N}_$+`]*";
/** "package.Class." — what follows may be any method name, even a sentence. */
const CLASS_PREFIX = new RegExp(`^(?:${IDENTIFIER}\\.)+(?=\\S)`, "u");
/** NUnit: "Namespace.Class(\"argument\").Method". */
const PARAMETERIZED_CLASS = new RegExp(`^(?:${IDENTIFIER}\\.)*(${IDENTIFIER}\\(.*?\\))\\.([\\p{L}_].*)$`, "u");
const SCRIPT_FILE = /\.[cm]?[jt]sx?:?$/;

/** Splits a name that starts with a qualified class name, or returns null. */
function splitQualifiedName(name: string): { className: string; methodName: string } | null {
  if (SCRIPT_FILE.test(name.split(/[\s([]/, 1)[0])) return null; // "cart.spec.ts > pays"

  const parameterized = name.match(PARAMETERIZED_CLASS);
  if (parameterized) return { className: parameterized[1], methodName: parameterized[2] };

  const prefix = name.match(CLASS_PREFIX)?.[0];
  if (!prefix) return null;
  const segments = prefix.slice(0, -1).split(".");
  const methodName = name.slice(prefix.length);
  // "v1.5 works" is a sentence, not a class and a method
  if (segments.length === 1 && /^\d/.test(methodName)) return null;
  return { className: segments[segments.length - 1], methodName };
}

/**
 * Split a test name into its group (class, suite, package, file) and the test.
 *
 * Examples:
 *   "com.example.SomeClass.testMethod"        → SomeClass / testMethod       (Java, .NET)
 *   "Suite (x): com.example.SomeClass.test"   → SomeClass / test             (TestNG)
 *   "Shop.CartTests(\"chrome\").Adds"         → CartTests("chrome") / Adds   (NUnit)
 *   "tests.test_cart.test_add[1.5-x]"         → test_cart / test_add[1.5-x]  (pytest)
 *   "cart.test.js: Cart: total is 9.99"       → cart.test.js: Cart / total is 9.99
 *   "github.com/org/cart.TestAdd/zero"        → cart / TestAdd/zero          (Go)
 *   "cart::tests::adds"                       → cart::tests / adds           (Rust)
 *   "testMethod"                              → testMethod / testMethod
 */
export function splitTestName(name: string): { className: string; methodName: string } {
  // Go: "path/to/pkg.TestName/subtest"
  const go = name.match(/^(?:\S*\/)([^/\s]+)\.((?:Test|Benchmark|Example|Fuzz)\w*(?:\/.*)?)$/);
  if (go) return { className: go[1], methodName: go[2] };

  // Java, .NET, Python: "package.Class.method"
  const qualified = splitQualifiedName(name);
  if (qualified) return qualified;

  // TestNG and others: "Suite name: package.Class.method"
  if (!SCRIPT_FILE.test(name.split(/\s/, 1)[0])) {
    for (let at = name.indexOf(": "); at !== -1; at = name.indexOf(": ", at + 2)) {
      const inner = splitQualifiedName(name.slice(at + 2));
      if (inner) return inner;
    }
  }

  // Trailing parameters may contain any of the separators below
  const base = name.replace(/[([][^()[\]]*[)\]]$/, "") || name;
  const split = (at: number, length: number) => ({
    className: base.slice(0, at),
    methodName: name.slice(at + length),
  });

  // Suites, as joined by TeamCity and by JavaScript reporters
  for (const separator of [" › ", " > ", ": "]) {
    const at = base.lastIndexOf(separator);
    if (at > 0) return split(at, separator.length);
  }

  // Rust, PHP, pytest node IDs, C++ namespaces
  const colons = base.lastIndexOf("::");
  if (colons > 0 && !base.slice(colons).includes(".")) {
    const { className, methodName } = split(colons, 2);
    return { className: className.slice(className.lastIndexOf("\\") + 1), methodName };
  }

  // In a sentence, a dot separates only when it joins two words ("Shopping
  // Cart.adds items"), not inside a number or at the end of a phrase
  const dot = /\s/.test(base) ? base.search(/(?<=[^\s\d.]{2})\.(?=[^\s\d.]{2})/) : base.lastIndexOf(".");
  if (dot <= 0) return { className: name, methodName: name };
  const { className, methodName } = split(dot, 1);
  return { className: className.slice(className.lastIndexOf(".") + 1), methodName };
}

/** Group of a test: its class, suite, package, or file. */
export function extractClassName(testName: string): string {
  return splitTestName(testName).className;
}

/**
 * Group a test diff by class name, returning per-class deltas.
 *
 * When a class has total changed items ≤ `detailThreshold`, individual
 * method names are included in the `details` array.
 */
export function groupDiffByClass(
  diff: TestDiffResult,
  detailThreshold: number = 10,
): ClassGroupedDiff {
  const groups: Record<string, {
    newFailures: number;
    fixedTests: number;
    sameFailures: number;
    missingTests: number;
    newTests: number;
    methods: string[];
  }> = {};

  const ensure = (cls: string) => {
    if (!groups[cls]) {
      groups[cls] = { newFailures: 0, fixedTests: 0, sameFailures: 0, missingTests: 0, newTests: 0, methods: [] };
    }
    return groups[cls];
  };

  const addAll = (list: string[], category: keyof Omit<typeof groups[string], "methods">) => {
    for (const fqn of list) {
      const { className, methodName } = splitTestName(fqn);
      const g = ensure(className);
      g[category]++;
      g.methods.push(methodName);
    }
  };

  addAll(diff.newFailures, "newFailures");
  addAll(diff.fixedTests, "fixedTests");
  addAll(diff.sameFailures, "sameFailures");
  addAll(diff.missingTests, "missingTests");
  addAll(diff.newTests, "newTests");

  // Build output sorted by total activity descending
  const entries = Object.entries(groups).map(([className, g]) => {
    const total = g.newFailures + g.fixedTests + g.sameFailures + g.missingTests + g.newTests;
    const delta = g.newTests - g.missingTests;
    const deltaStr = delta > 0 ? `+${delta}` : String(delta);

    const entry: ClassDiffEntry = {
      newFailures: g.newFailures,
      fixedTests: g.fixedTests,
      sameFailures: g.sameFailures,
      missingTests: g.missingTests,
      newTests: g.newTests,
      delta: deltaStr,
    };

    // Include method details for small groups
    if (total <= detailThreshold) {
      entry.details = g.methods;
    }

    return { className, entry, total };
  });

  entries.sort((a, b) => b.total - a.total);

  const result: ClassGroupedDiff = {};
  for (const { className, entry } of entries) {
    result[className] = entry;
  }

  return result;
}
