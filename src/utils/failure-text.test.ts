import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { causeKey, extractExceptionType, extractRootCause } from "./failure-text.js";
import { clusterByRootCause, matchesFailurePattern } from "./matching.js";

interface Failure {
  name: string;
  details: string;
}

// Real output of each framework, as its TeamCity reporter sends it
const real: Record<string, Failure[]> = JSON.parse(
  readFileSync(new URL("./__fixtures__/failures.json", import.meta.url), "utf-8"),
);

/** Clusters as sorted lists of short test names, biggest first. */
function groups(failures: Failure[]): string[][] {
  return clusterByRootCause(failures.map((f) => ({ testName: f.name, details: f.details })))
    .map((c) => c.testNames.map((n) => n.split(/[.:›] ?|::/).pop()!.trim()).sort())
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

const group = (framework: string) => groups(real[framework]);
const typeOf = (framework: string, test: string) =>
  extractExceptionType(real[framework].find((f) => f.name.endsWith(test))!.details);

describe("real framework output: same cause in one group, different causes apart", () => {
  it("pytest and unittest", () => {
    expect(group("pytest")).toEqual([
      ["test_a", "test_b"],
      ["test_assert_a", "test_assert_b"],
      ["test_chain_a", "test_chain_b"],
      ["test_fix_a", "test_fix_b"],
      ["test_msg_a", "test_msg_b"],
      ["test_param(1_5)", "test_param(2_5)"],
      ["test_u1", "test_u2"],
      ["test_assert_other"],
    ]);
    expect(typeOf("pytest", "test_a")).toBe("ConnectionError");
    expect(typeOf("pytest", "test_assert_a")).toBe("AssertionError");
    // A chained exception is reported by its final error
    expect(typeOf("pytest", "test_chain_a")).toBe("ValueError");
  });

  it("Jest", () => {
    expect(clusterByRootCause(real.jest.map((f) => ({ testName: f.name, details: f.details }))).map((c) => c.testNames)).toEqual([
      ["adds total of 9.99 USD", "adds again"],
      ["type a", "type b"],
      ["differs"],
    ]);
    expect(typeOf("jest", "type a")).toBe("TypeError");
  });

  for (const reporter of ["playwright", "playwrightJunit"]) {
    it(`Playwright (${reporter})`, () => {
      const clusters = clusterByRootCause(real[reporter].map((f) => ({ testName: f.name, details: f.details })));
      expect(clusters.map((c) => c.count)).toEqual([2, 2, 2, 2, 2, 1, 1]);
      const click = clusters.find((c) => c.testNames.some((n) => n.endsWith("click a")))!;
      expect(click.testNames).toHaveLength(2);
      expect(click.rootCause).toBe("TimeoutError: page.click: Timeout 500ms exceeded.\nwaiting for locator('#pay')");
    });
  }

  it("Go, with and without testify", () => {
    expect(group("go")).toEqual([["TestA", "TestB"], ["TestTa", "TestTb"], ["TestOther"], ["TestSub/zero"], ["TestTc"]]);
    expect(typeOf("go", "TestA")).toBeNull();
    expect(typeOf("goPanic", "TestP")).toBe("panic");
  });

  it("PHPUnit", () => {
    expect(group("phpunit")).toEqual([["testA", "testB"], ["testEqA", "testEqB"], ["testEqC"]]);
    expect(typeOf("phpunit", "testA")).toBe("RuntimeException");
  });

  it("RSpec", () => {
    expect(group("rspec").map((g) => g.length)).toEqual([2, 2, 1]);
    expect(typeOf("rspec", "conn a")).toBe("Errno::ECONNREFUSED");
  });

  it("Rust", () => {
    expect(group("rust")).toEqual([["a", "b"], ["d", "e"], ["c"]]);
    expect(typeOf("rust", "a")).toBe("panic");
  });
});

describe("sample output", () => {
  const same = (make: (n: number) => string) =>
    groups([11, 22].map((n) => ({ name: `t${n}`, details: make(n) }))).length === 1;

  it("JUnit", () => {
    const details = (n: number) => `java.net.SocketTimeoutException: connect timed out\n\tat com.x.T${n}.m(T.java:${n})`;
    expect(same(details)).toBe(true);
    expect(extractRootCause(details(1))).toBe("java.net.SocketTimeoutException: connect timed out");
    expect(extractExceptionType(details(1))).toBe("java.net.SocketTimeoutException");
  });

  it("multi-line assertion messages are kept whole", () => {
    expect(extractRootCause("java.lang.AssertionError: \nExpecting actual:\n  503\nto be equal to:\n  200\n\tat a.B.c(B.java:1)"))
      .toBe("java.lang.AssertionError: \nExpecting actual:\n  503\nto be equal to:\n  200");
  });

  it(".NET", () => {
    const details = (n: number) => `System.Net.Http.HttpRequestException : Connection refused\r\n   at Shop.T${n}() in C:\\a\\T.cs:line ${n}`;
    expect(same(details)).toBe(true);
    expect(extractExceptionType(details(1))).toBe("System.Net.Http.HttpRequestException");
  });

  it("plain Python traceback", () => {
    const details = (n: number) => `Traceback (most recent call last):\n  File "test_${n}.py", line ${n}, in test_${n}\n    call()\nConnectionError: refused`;
    expect(same(details)).toBe(true);
    expect(extractRootCause(details(1))).toBe("ConnectionError: refused");
  });

  it("Python types without a telling suffix", () => {
    expect(extractExceptionType("E   requests.exceptions.ReadTimeout: slow")).toBe("requests.exceptions.ReadTimeout");
  });

  it("GoogleTest", () => {
    expect(same((n) => `/src/t${n}.cc:${n}: Failure\nExpected equality of these values:\n  f()\n    Which is: 503\n  200`)).toBe(true);
  });

  it("XCTest", () => {
    expect(same((n) => `/src/T${n}.swift:${n}: error: XCTAssertEqual failed: ("503") is not equal to ("200")`)).toBe(true);
  });

  it("colored output", () => {
    expect(extractRootCause("\u001b[31mTypeError: x\u001b[39m\n    at f (a.js:1:1)")).toBe("TypeError: x");
  });

  it("no text", () => {
    expect(extractRootCause("")).toBe("Unknown");
    expect(extractExceptionType("")).toBeNull();
  });
});

// Merging two causes hides a bug, so this matters more than grouping
describe("different causes stay apart", () => {
  const E = (...lines: string[]) => [...lines.map((l) => `E       ${l}`), "", "test_a.py:1: AssertionError"].join("\n");
  const click = (element: string, problem = "") =>
    `TimeoutError: locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for ${element}\n${problem}\n    at a.spec.ts:1:1`;
  const pyClick = (element: string) =>
    E("playwright._impl._errors.TimeoutError: Locator.click: Timeout 30000ms exceeded.", "Call log:", `  - waiting for ${element}`);
  const java = (message: string) => `${message}\n\tat com.x.CartTest.adds(CartTest.java:1)`;
  const go = (...lines: string[]) => lines.map((l, i) => `    a_test.go:${i + 10}: ${l}`).join("\n");

  const pairs: Array<[name: string, a: string, b: string]> = [
    ["PyHamcrest", E("AssertionError: ", "Expected: <200>", "     but: was <500>"), E("AssertionError: ", "Expected: a string containing 'Cart'", "     but: was 'Login'")],
    ["pydantic", E("pydantic.ValidationError: 1 validation error for Order", "total", "  Field required"), E("pydantic.ValidationError: 1 validation error for Order", "id", "  Input should be a valid integer")],
    ["pytest: same comparison of different things", E("assert False", " +  where False = is_visible('#pay')"), E("assert False", " +  where False = is_visible('#login')")],
    ["pytest without an error line", "a.py:1 (test_a)\n> self.assertTrue(cart.empty)\n\na.py:2: AssertionError", "a.py:5 (test_b)\n> self.assertTrue(user.admin)\n\na.py:6: AssertionError"],
    ["pytest causes that differ late in the message", E("AssertionError: " + "x".repeat(400) + "1"), E("AssertionError: " + "x".repeat(400) + "2")],
    ["Python traceback, multi-line", "Traceback (most recent call last):\n  File \"a.py\"\nAssertionError: schema:\n- total: missing", "Traceback (most recent call last):\n  File \"a.py\"\nAssertionError: schema:\n- id: wrong type"],
    ["Playwright: different elements", click("locator('#pay')"), click("getByRole('button')")],
    ["Playwright: different problems with one element", click("locator('#pay')", "  - <div> intercepts pointer events"), click("locator('#pay')", "  - element is not visible")],
    ["Playwright for Python: different elements", pyClick('locator("#pay")'), pyClick('locator("#login")')],
    ["Playwright for Java: different elements", java("com.microsoft.playwright.TimeoutError: Error {\n  message='Timeout 30000ms exceeded.\n  Call log:\n  -   waiting for locator(\"#pay\")\n}"), java("com.microsoft.playwright.TimeoutError: Error {\n  message='Timeout 30000ms exceeded.\n  Call log:\n  -   waiting for locator(\"#login\")\n}")],
    ["Go: same log line, different error", go("creating test user", "status = 500, want 200"), go("creating test user", "total = 1, want 2")],
    ["Go: multi-line diff", go("mismatch (-want +got):") + "\n    -  a\n    +  b", go("mismatch (-want +got):") + "\n    -  c\n    +  d"],
    ["Go: long numbers", go("Total() = 1000000, want 2000000"), go("Total() = 1000000, want 3000000")],
    ["Rust: multi-line message", "thread 't' panicked at src/a.rs:1:1:\nfailed\n\nleft", "thread 't' panicked at src/a.rs:1:1:\nfailed\n\nright"],
    ["Java: numbered checks", java("java.lang.AssertionError: 2 checks failed:\n#1 title"), java("java.lang.AssertionError: 2 checks failed:\n#1 price")],
    ["Java: table rows", java("java.lang.AssertionError: Rows differ:\n1 | a"), java("java.lang.AssertionError: Rows differ:\n1 | b")],
    ["Java: file names in the message", java("java.lang.AssertionError: Broken:\nsrc/cart.js:12"), java("java.lang.AssertionError: Broken:\nsrc/user.js:12")],
    ["Java: response with a Python traceback", java("java.lang.AssertionError: GET /cart\nTraceback (most recent call last):\nKeyError: 'id'"), java("java.lang.AssertionError: GET /user\nTraceback (most recent call last):\nKeyError: 'id'")],
    ["Java: error codes", java('x.ApiException: {"errorCode":400101}'), java('x.ApiException: {"errorCode":400203}')],
    ["Java: bare codes", java("x.PayException: Payment declined: 100051"), java("x.PayException: Payment declined: 100054")],
    ["JavaScript: response with a Go panic", "Error: GET /cart returned 500\npanic: nil pointer\n    at f (a.test.js:1:2)", "Error: POST /pay returned 500\npanic: nil pointer\n    at f (a.test.js:1:2)"],
    ["JavaScript: response with a Python traceback", "Error: GET /cart\nTraceback (most recent call last):\nKeyError: 'id'\n    at a.spec.ts:1:2", "Error: POST /pay\nTraceback (most recent call last):\nKeyError: 'id'\n    at a.spec.ts:1:2"],
    [".NET: response with a Python traceback", "Xunit.Sdk.EqualException: GET /cart\nTraceback (most recent call last):\nKeyError: 'id'\n   at Shop.Cart.Add() in C:\\a\\Cart.cs:line 5", "Xunit.Sdk.EqualException: GET /pay\nTraceback (most recent call last):\nKeyError: 'id'\n   at Shop.Cart.Add() in C:\\a\\Cart.cs:line 5"],
    ["Java: log frames with a jar suffix", "x.E: GET /cart\npanic: boom\n\tat a.B.c(B.java:1) ~[app.jar:1]", "x.E: GET /pay\npanic: boom\n\tat a.B.c(B.java:1) ~[app.jar:1]"],
    ["unittest: multi-line values", "a.py:1 (A.test_a)\n'cart\n1' != 'cart\n2'\n\nself = <A>\n\n>   self.assertEqual(actual, expected)\n\na.py:2: AssertionError", "a.py:9 (A.test_b)\n'login\n1' != 'login\n2'\n\nself = <A>\n\n>   self.assertEqual(actual, expected)\n\na.py:9: AssertionError"],
    ["Java: response with \"panic:\"", java("java.lang.AssertionError: GET /cart\npanic: boom"), java("java.lang.AssertionError: GET /user\npanic: boom")],
  ];

  for (const [name, a, b] of pairs) {
    it(name, () => expect(clusterByRootCause([{ testName: "a", details: a }, { testName: "b", details: b }])).toHaveLength(2));
  }
});

describe("the same cause stays together", () => {
  const pairs: Array<[name: string, a: string, b: string]> = [
    ["Playwright: different number of retries",
      "TimeoutError: click: Timeout exceeded.\nCall log:\n  - waiting for locator('#pay')\n  - 2 × retrying\n    at a.spec.ts:1:1",
      "TimeoutError: click: Timeout exceeded.\nCall log:\n  - waiting for locator('#pay')\n  - 9 × retrying\n    at b.spec.ts:7:7"],
    ["Java: record IDs in JSON", 'x.E: no {"orderId":1104821}\n\tat a.B.c(B.java:1)', 'x.E: no {"orderId":2204822}\n\tat a.B.c(B.java:1)'],
    ["Jest: same error from different lines", "TypeError: x is undefined\n    at Object.f (a.test.js:1:2)\n    at new Promise (<anonymous>)", "TypeError: x is undefined\n    at Object.g (b.test.js:3:4)"],
    ["Java: record IDs", "java.lang.IllegalStateException: order 1104821 not found\n\tat a.B.c(B.java:1)", "java.lang.IllegalStateException: order 2204822 not found\n\tat a.B.d(B.java:9)"],
    ["Rust before 1.73", "thread 'a' panicked at 'boom', src/a.rs:1:1", "thread 'b' panicked at 'boom', src/b.rs:2:2"],
  ];
  for (const [name, a, b] of pairs) {
    it(name, () => expect(clusterByRootCause([{ testName: "a", details: a }, { testName: "b", details: b }])).toHaveLength(1));
  }
});

it("a message repeated before the stack trace is shown once", () => {
  const pays = real.playwright.find((f) => f.name.endsWith("pays 9.99"))!;
  expect(extractRootCause(pays.details).match(/Received: 503/g)).toHaveLength(1);
});

describe("huge failure text", () => {
  it("is processed quickly", () => {
    const text = "a".repeat(200_000) + "\n" + "\tat ".repeat(2000) + " ".repeat(100_000) + "(";
    const start = Date.now();
    clusterByRootCause([{ testName: "a", details: text }]);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("still finds an error at the end", () => {
    const text = "def test():\n" + "    x = 1\n".repeat(20_000) + "E   ValueError: boom\n\na.py:1: ValueError";
    expect(extractRootCause(text)).toBe("ValueError: boom");
  });
});

describe("causeKey", () => {
  const same = (a: string, b: string) => causeKey(a) === causeKey(b);

  it("ignores values that change between runs", () => {
    expect(same("order 1104821 not found", "order 2204822 not found")).toBe(true);
    expect(same("user 3f2504e0-4f89-11d3-9a0c-0305e82c3301 missing", "user 9a2504e0-4f89-11d3-9a0c-0305e82c33ff missing")).toBe(true);
    expect(same("failed at 2026-12-10T10:00:00Z", "failed at 2026-12-11T11:22:33.123Z")).toBe(true);
    expect(same("Cart@1a2b3c4d is empty", "Cart@5e6f7a8b is empty")).toBe(true);
    expect(same("read tcp 127.0.0.1:54321->10.0.0.1:443", "read tcp 127.0.0.1:54399->10.0.0.1:443")).toBe(true);
  });

  it("keeps different causes apart", () => {
    expect(same("expected: <200> but was: <500>", "expected: <200> but was: <404>")).toBe(false);
    expect(same("Expected 1000000 but was 2000000", "Expected 1000000 but was 3000000")).toBe(false);
    expect(same("assert 1000000 == 2000000", "assert 1000000 == 3000000")).toBe(false);
    expect(same("Total() = 1000000, want 2000000", "Total() = 1000000, want 3000000")).toBe(false);
    expect(same("expected: <2026-12-10T10:00Z> but was: <2026-12-10T08:00Z>", "expected: <2026-12-10T10:00Z> but was: <1970-01-01T00:00Z>")).toBe(false);
    expect(same('body: {"total":45000}', 'body: {"total":60000}')).toBe(false);
    expect(same("API error code 400101", "API error code 400203")).toBe(false);
    expect(same("ORA-600123 failed", "ORA-600124 failed")).toBe(false);
    expect(same("HRESULT 0x80131500", "HRESULT 0x80070005")).toBe(false);
    expect(same("missing in a.js:1", "missing in b.js:1")).toBe(false);
    expect(same("localhost:15432 refused", "localhost:16379 refused")).toBe(false);
    expect(same("connect to db:45000 refused", "connect to db:60000 refused")).toBe(false);
    expect(same("status 503", "status 504")).toBe(false);
    expect(same("connect to db:5432 refused", "connect to db:6379 refused")).toBe(false);
    expect(same("a.example.com: timeout", "b.example.com: timeout")).toBe(false);
    expect(same("http://a.com:8080: refused", "http://b.com:8080: refused")).toBe(false);
  });
});

describe("clusterByRootCause", () => {
  it("limits the listed tests but counts all of them", () => {
    const [cluster] = clusterByRootCause(
      Array.from({ length: 250 }, (_, i) => ({ testName: `t${i}`, details: "Error: boom" })),
    );
    expect(cluster.count).toBe(250);
    expect(cluster.testNames.length + cluster.omittedTestNames!).toBe(250);
    expect(cluster.testNames.length).toBeLessThan(100);
  });
});

describe("matchesFailurePattern", () => {
  const wrapped = "java.lang.RuntimeException: Step failed\n\tat a.B.c(B.java:1)\nCaused by: java.net.SocketTimeoutException: slow";

  it("finds the main and the wrapped exception", () => {
    expect(matchesFailurePattern(wrapped, "RuntimeException")).toBe(true);
    expect(matchesFailurePattern(wrapped, "SocketTimeoutException")).toBe(true);
    expect(matchesFailurePattern(wrapped, "java.net.SocketTimeoutException")).toBe(true);
    expect(matchesFailurePattern(wrapped, "TimeoutException")).toBe(true);
    expect(matchesFailurePattern(wrapped, "NullPointerException")).toBe(false);
  });

  it("finds a message fragment, case-insensitively", () => {
    expect(matchesFailurePattern(wrapped, undefined, "STEP FAILED")).toBe(true);
    expect(matchesFailurePattern(wrapped, undefined, "503")).toBe(false);
  });
});
