import { describe, it, expect } from "vitest";
import { extractLogExcerpt, searchLog } from "./log-parsing.js";

// A failing line must be found wherever it is in the log, so the tail is
// kept to one line here: only the error windows can return the sample.
function isCaught(line: string): boolean {
  const filler = Array.from({ length: 30 }, (_, i) => `[12:00:00] :\t [Step 1/1] working on item ${i}`);
  const log = [...filler, line, ...filler].join("\n");
  return extractLogExcerpt(log, 1).errorWindows.some((w) => w.content.includes(line));
}

describe("error lines are found for many languages", () => {
  const samples: Array<[string, string]> = [
    ["Java exception", "java.lang.IllegalStateException: boom"],
    ["Java assertion", "org.opentest4j.AssertionFailedError: expected: <200> but was: <500>"],
    ["Java comparison", "org.junit.ComparisonFailure: expected:<[a]> but was:<[b]>"],
    ["Maven summary", "[INFO] Tests run: 3, Failures: 1, Errors: 0, Skipped: 0"],
    [".NET exception", "System.InvalidOperationException: boom"],
    ["MSBuild", "Program.cs(1,2): error CS1002: ; expected"],
    ["TypeScript compiler", "src/a.ts(1,2): error TS2304: Cannot find name 'x'"],
    ["JavaScript error", "TypeError: x is undefined"],
    ["Jest test", "    ✕ adds an item (5 ms)"],
    ["Mocha summary", "  5 failing"],
    ["npm", "npm ERR! code ELIFECYCLE"],
    ["TAP", "not ok 3 - adds an item"],
    ["Python traceback", "Traceback (most recent call last):"],
    ["Python error", "requests.exceptions.ConnectionError: refused"],
    ["pytest assertion", "E       assert 503 == 200"],
    ["pytest summary", "FAILED tests/test_cart.py::test_add"],
    ["Go test", "--- FAIL: TestAdd (0.00s)"],
    ["Go panic", "panic: runtime error: index out of range"],
    ["Rust panic", "thread 'main' panicked at src/a.rs:1:5:"],
    ["Rust compiler", "error[E0308]: mismatched types"],
    ["Ruby", "Errno::ECONNREFUSED: Connection refused"],
    ["C++ linker", "main.cc:(.text+0x1): undefined reference to `f()'"],
    ["GoogleTest", "/src/cart_test.cc:12: Failure"],
    ["Swift XCTest", "/src/CartTests.swift:9: error: XCTAssertEqual failed"],
    ["crash", "Segmentation fault (core dumped)"],
    ["git", "fatal: repository not found"],
    ["exit code 1", "Process exited with code 1"],
    ["exit code 137", "Process exited with code 137"],
    ["negative exit code", "Process exited with code -1073741819"],
  ];

  for (const [name, line] of samples) {
    it(name, () => expect(isCaught(line)).toBe(true));
    it(`${name}, with a TeamCity prefix`, () => {
      expect(isCaught(`[12:00:00] :\t [Step 1/1] ${line}`)).toBe(true);
    });
  }
});

it("finds error-level messages inside a TeamCity build step", () => {
  expect(isCaught("[05:34:37]E:\t [Step 4/4] something broke")).toBe(true);
});

describe("ordinary lines are not reported as errors", () => {
  const samples = [
    "Process exited with code 0",
    "[INFO] Tests run: 13, Failures: 0, Errors: 0, Skipped: 0",
    "BUILD SUCCESSFUL in 12s",
    "ok 3 - adds an item",
    "com.example.CartTest.shouldThrowExceptionWhenEmpty PASSED",
    "Compiling ErrorHandlerTest.java",
    "0 failing",
    "[05:34:37]E: Step 4/4: Run API tests (Command Line) (10s)",
  ];

  for (const line of samples) {
    it(line, () => expect(isCaught(line)).toBe(false));
  }
});

describe("character budget", () => {
  it("keeps error windows when the tail alone would fill the budget", () => {
    const tail = Array.from({ length: 200 }, (_, i) => `tail ${i} ${"x".repeat(200)}`);
    const log = ["start", "TypeError: the real cause", "stop", ...tail].join("\n");
    const excerpt = extractLogExcerpt(log);

    expect(excerpt.errorWindows[0].content).toContain("the real cause");
    const total = excerpt.tail.length + excerpt.errorWindows.reduce((n, w) => n + w.content.length, 0);
    expect(total).toBeLessThanOrEqual(15000);
  });

  it("keeps the end of an oversized tail, on a line boundary", () => {
    const log = Array.from({ length: 200 }, (_, i) => `line ${i} ${"x".repeat(200)}`).join("\n") + "\nthe end";
    const { tail } = extractLogExcerpt(log);

    expect(tail.endsWith("the end")).toBe(true);
    expect(tail).toMatch(/^line \d+ /);
  });

  it("shortens a window that is larger than the budget instead of dropping it", () => {
    const log = Array.from({ length: 500 }, (_, i) => `ERROR ${i} ${"x".repeat(100)}`).join("\n");
    const { errorWindows } = extractLogExcerpt(log, 10);

    expect(errorWindows).toHaveLength(1);
    const [w] = errorWindows;
    expect(w.content).toContain("ERROR 0 ");
    expect(w.content.split("\n")).toHaveLength(w.lineEnd - w.lineStart + 1);
  });

  it("returns a short log unchanged", () => {
    const log = "one\ntwo\nthree";
    const excerpt = extractLogExcerpt(log);

    expect(excerpt.tail).toBe(log);
    expect(excerpt.errorWindows).toEqual([]);
  });

  it("lists each pattern once when windows are merged", () => {
    const { errorWindows } = extractLogExcerpt("ERROR a\nERROR b\nERROR c");

    expect(errorWindows).toHaveLength(1);
    expect(errorWindows[0].matchedPattern).not.toContain(", ");
  });
});

describe("searchLog", () => {
  it("finds lines case-insensitively with 1-based line numbers", () => {
    const result = searchLog("a\nb\nTimeout here\nc", "timeout", 1);

    expect(result.totalMatches).toBe(1);
    expect(result.matches[0].lineNumber).toBe(3);
    expect(result.matches[0].context).toBe("b\nTimeout here\nc");
  });
});
