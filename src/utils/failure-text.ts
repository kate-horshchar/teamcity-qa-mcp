// ── Failure text parsing ────────────────────────────────────────────
//
// Turns the raw failure text of one test into a short root cause, an
// exception type, and a grouping key. The text differs by language and
// test framework, so each recognizer below handles one shape.
//
// When in doubt, keep more of the text: an extra group is noise, but
// merging two different causes hides a bug.

const MAX_CAUSE_LENGTH = 300;
/** Recognized formats have no stack trace in the cause, so more of it is comparable. */
const MAX_RECOGNIZED_KEY_LENGTH = 1000;
const MAX_TEXT_HALF = 20_000;
const MAX_LINE_LENGTH = 1000;

/** Source file extensions, used to tell `file.py:12` from `host.com:8080`. */
const SRC = "(?:c|cc|cpp|cxx|h|hpp|cs|dart|ex|exs|go|java|js|jsx|cjs|mjs|kt|lua|m|mm|php|pl|py|rb|rs|scala|swift|ts|tsx)";

/** Java or .NET stack frame (one line): "at com.x.Cart.add(Cart.java:1)". JavaScript has a space before "(". */
const JVM_OR_DOTNET_FRAME = /^\s*at [^\s(][^(\n]*[^\s(]\((?!.*:\d+:\d+\)).*\)(?: in .*| ~?\[.*\])?\s*$/;

const AT_FRAME = /^\s*at\s/;
const NUMBERED_FRAME = /^\s*#\d+\s+(?:0x|\/|\{main\})/; // PHP, native
const PLAIN_LOCATION = new RegExp(`^\\s*(?:# ?)?\\S+\\.${SRC}:\\d+(?::\\d+)?(?::in\\b.*)?$`); // PHP, Ruby
const CODE_FRAME = /^\s*>?\s*\d+ \|/; // Jest, Playwright
const JS_LOCATION = /\.[cm]?[jt]sx?:\d+/;
const JS_FRAME = /^\s*at .*\.[cm]?[jt]sx?:\d+/m;

const PYTEST_HEADER = /^\S+\.py:\d+ \(.*\)$/; // "test_cart.py:5 (test_add)"

/** Headers that name the failing test rather than the cause. */
const TEST_HEADER = [
  PYTEST_HEADER,
  new RegExp(`^(?:\\[[^\\]]+\\] › )?\\S+\\.${SRC}:\\d+:\\d+ \\S.*$`), // Playwright: "cart.spec.ts:3:1 › pays ───"
];

const LEADING_LOCATION = new RegExp(`^\\s*\\S+\\.${SRC}:\\d+(?::\\d+)?:\\s+`); // GoogleTest, XCTest

/** Normalizes the text, and bounds it: a failure may embed a whole page or response body. */
function clean(details: string): string {
  const text = details.length > 2 * MAX_TEXT_HALF
    ? details.slice(0, MAX_TEXT_HALF) + "\n" + details.slice(-MAX_TEXT_HALF)
    : details;
  return text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((line) => line.slice(0, MAX_LINE_LENGTH))
    .join("\n");
}

function hasJvmOrDotnetFrame(text: string): boolean {
  return text.split("\n").some((line) => JVM_OR_DOTNET_FRAME.test(line));
}

// ── Recognizers ─────────────────────────────────────────────────────
// Each returns the cause, or null when the text has a different shape.

/** pytest marks the error with "E   ..." lines; the last block is the final exception. */
function pytestCause(text: string): string | null {
  const lines = text.split("\n");
  const isErrorLine = (line = "") => /^E(?:\s|$)/.test(line);

  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^E {3,}\S/.test(lines[i]) && !isErrorLine(lines[i - 1])) start = i;
  }
  if (start !== -1) {
    let end = start;
    while (isErrorLine(lines[end])) end++;
    return lines.slice(start, end).map((line) => line.slice(1).trim()).join("\n").trim();
  }

  // teamcity-messages drops the E lines of unittest-style assertions: it
  // reports the comparison between the header and the source code, or only
  // the failed source line
  if (!PYTEST_HEADER.test(lines[0])) return null;
  const code = lines.findIndex((line, i) => i > 0 && /^(?:self = |>|@|\s*def )/.test(line));
  const comparison = code === -1 ? "" : lines.slice(1, code).join("\n").trim();
  if (comparison.includes("!=")) return comparison;
  const type = pytestErrorType(text);
  const source = lines.filter((line) => /^>\s/.test(line)).pop();
  return type && source ? `${type}: ${source.slice(1).trim()}` : null;
}

/** pytest ends a traceback with "path/to/file.py:12: ErrorType". */
function pytestErrorType(text: string): string | null {
  const matches = [...text.matchAll(/^\S+\.py:\d+: ([A-Za-z_]\w*)$/gm)];
  return matches.length > 0 ? matches[matches.length - 1][1] : null;
}

/** A Python traceback ends with the error: the first unindented line after its frames. */
function pythonTracebackCause(text: string): string | null {
  const start = text.lastIndexOf("Traceback (most recent call last):");
  if (start === -1) return null;
  const lines = text.slice(start).split("\n").slice(1);
  const first = lines.findIndex((line) => /^[A-Za-z_]/.test(line));
  if (first === -1) return null;
  const rest = lines.slice(first);
  const end = rest.findIndex((line) => /^[-=]{3,}/.test(line)); // "---- Captured stdout ----"
  return rest.slice(0, end === -1 ? undefined : end).join("\n").trim();
}

function rustCause(text: string): string | null {
  const match = text.match(/^thread '[^']*' (?:\(\d+\) )?panicked at (.*)$/m);
  if (!match) return null;
  const inline = match[1].match(/^'(.*)', \S+:\d+:\d+$/); // Rust before 1.73
  if (inline) return inline[1];
  const rest = text.slice(match.index! + match[0].length + 1).split("\n");
  const end = rest.findIndex((line) => /^\s*(?:note: run with `RUST_BACKTRACE|stack backtrace:)/.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n").trim() || null;
}

/** Everything the Go test printed: logs and errors look the same ("file.go:12: text"). */
function goCause(text: string): string | null {
  const panic = text.match(/^panic: (.+?)(?: \[recovered.*\])?$/m);
  if (panic) return `panic: ${panic[1]}`;
  if (!/^\s*\S+\.go:\d+:/m.test(text)) return null;

  const message: string[] = [];
  for (const line of text.split("\n")) {
    // Progress lines, and testify lines that name the test rather than the cause
    if (/^\s*(?:===|---) /.test(line) || /^\s*(?:Error Trace|Test):\s/.test(line)) continue;
    if (PLAIN_LOCATION.test(line)) continue;
    const content = line.replace(/^\s*\S+\.go:\d+:\s*/, "").replace(/^\s*Error:\s+/, "").trim();
    if (content) message.push(content);
  }
  return message.length > 0 ? message.join("\n") : null;
}

/** Everything before the first stack frame, without headers and trailing locations. */
function genericCause(text: string): string {
  const lines = text.split("\n");
  let start = 0;
  while (
    start < lines.length - 1 &&
    (!lines[start].trim() || TEST_HEADER.some((re) => re.test(lines[start].trim())))
  ) {
    start++;
  }

  const isJavaScript = JS_LOCATION.test(text);
  const endsMessage = (line: string) =>
    AT_FRAME.test(line) ||
    NUMBERED_FRAME.test(line) ||
    (isJavaScript && (CODE_FRAME.test(line) || /^\s*Error Context:/.test(line)));

  let message: string[] = [];
  for (const line of lines.slice(start)) {
    if (message.length > 0 && endsMessage(line)) break;
    message.push(line);
  }

  message = dropRepetition(message);
  while (message.length > 1 && isBlankOrLocation(message[message.length - 1])) message.pop();
  return message.join("\n").replace(LEADING_LOCATION, "").trim();
}

function isBlankOrLocation(line: string): boolean {
  return !line.trim() || PLAIN_LOCATION.test(line);
}

/** Some reporters send the whole message twice: alone, and before the stack trace. */
function dropRepetition(lines: string[]): string[] {
  const content = lines.map((line) => line.trim()).filter(Boolean);
  const half = content.length / 2;
  const isTwice = half >= 1 && content.length % 2 === 0 && content.slice(0, half).every((line, i) => line === content[half + i]);
  return isTwice ? content.slice(0, half) : lines;
}

/**
 * Playwright's call log repeats every retry. Keep the two facts that
 * identify the failure: which element, and what was wrong with it.
 */
function compactCallLog(cause: string): string {
  const match = cause.match(/^\s*Call log:.*$/im);
  if (!match) return cause;
  const log = cause.slice(match.index! + match[0].length).split("\n").map((line) => line.replace(/^[\s-]+/, "").trim());
  const element = log.find((line) => /\bwaiting for /.test(line));
  const problem = log.find((line) => /intercepts pointer events|element is not |outside of the viewport|strict mode violation/.test(line));
  const kept = [element, problem].filter((line, i, all) => line && all.indexOf(line) === i);
  return [cause.slice(0, match.index).trim(), ...(kept.length > 0 ? kept : log.filter(Boolean))].join("\n");
}

/** The full cause, and whether it came from a format that is known to have no stack trace left. */
function findCause(text: string): { cause: string; recognized: boolean } {
  // Java and .NET: the message is everything before the first frame. The
  // rules for other languages must not touch it — it may quote a Python
  // traceback from a response, numbered lists, or file names.
  if (hasJvmOrDotnetFrame(text)) {
    return { cause: text.split(/\n\s*at\s/)[0].trim(), recognized: false };
  }
  // The same goes for JavaScript: an API test may quote a backend's error
  const recognized = JS_FRAME.test(text)
    ? null
    : pytestCause(text) ?? pythonTracebackCause(text) ?? rustCause(text) ?? goCause(text);
  return recognized
    ? { cause: compactCallLog(recognized), recognized: true }
    : { cause: compactCallLog(genericCause(text)), recognized: JS_LOCATION.test(text) };
}

// ── Public API ──────────────────────────────────────────────────────

function truncate(text: string, length: number): string {
  return text.length > length ? text.slice(0, length) + "..." : text;
}

/** Short, human-readable root cause of a failure, without the stack trace. */
export function extractRootCause(details: string): string {
  if (!details) return "Unknown";
  return truncate(findCause(clean(details)).cause, MAX_CAUSE_LENGTH) || "Unknown";
}

/** Two failures with the same key have the same root cause. */
export function rootCauseKey(details: string): string {
  if (!details) return "Unknown";
  const { cause, recognized } = findCause(clean(details));
  return causeKey(truncate(cause, recognized ? MAX_RECOGNIZED_KEY_LENGTH : MAX_CAUSE_LENGTH));
}

function findTypeName(text: string): string | null {
  const errno = text.match(/\bErrno::[A-Z]\w*/);
  if (errno) return errno[0];
  // Fully-qualified or simple exception/error names
  const match = text.match(/([a-zA-Z_$][a-zA-Z0-9_$.]*(?:Exception|Error|Failure))/);
  if (match) return match[1];
  // Dotted type without a telling suffix: "requests.exceptions.ReadTimeout: ..."
  const dotted = text.match(/^((?:[a-z_]\w*\.)+[A-Z]\w*)(?=:|$)/);
  return dotted ? dotted[1] : null;
}

/** Exception type of a failure ("com.example.SomeException", "TypeError"), if it names one. */
export function extractExceptionType(details: string): string | null {
  if (!details) return null;
  const text = clean(details);
  const { cause } = findCause(text);
  if (!hasJvmOrDotnetFrame(text) && !JS_FRAME.test(text)) {
    const goOrRust =
      /^panic: /m.test(text) || /^\s*\S+\.go:\d+:/m.test(text) || /^thread '[^']*'.* panicked at /m.test(text);
    // Go and Rust have no exception types; a matching name is a test or function
    if (goOrRust && pytestErrorType(text) === null) {
      return findTypeName(cause) ?? (/^panic: |panicked at /m.test(text) ? "panic" : null);
    }
    const type = findTypeName(cause) ?? pytestErrorType(text);
    if (type) return type;
  }
  return findTypeName(cause) ?? findTypeName(text);
}

/**
 * Hides values that change between runs (IDs, addresses, dates, line
 * numbers), so that they do not split one cause into many groups.
 *
 * Comparisons ("expected X but was Y") keep their values: there, the value
 * is the cause. Short numbers, error codes, and service ports always stay.
 */
export function causeKey(rootCause: string): string {
  const isComparison =
    /\b(?:expect\w*|actual\w*|assert\w*|received|but was|got|want|equals?|equal to|should|identical|mismatch|differ\w*)\b|[!=]=/i.test(rootCause);

  let key = rootCause
    .replace(/\bat 0x[0-9a-f]+\b|\b0x[0-9a-f]{9,}\b/gi, "<addr>")
    .replace(/(?<=[\w$])@[0-9a-f]{5,8}\b/gi, "@<addr>") // Java object identity
    .replace(new RegExp(`(\\S+\\.${SRC}):\\d+(?::\\d+)?`, "g"), "$1:<line>");

  if (!isComparison) {
    key = key
      .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
      .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?/g, "<time>")
      // Ephemeral client ports only: a service port identifies the failing service
      .replace(/(\d+\.\d+\.\d+\.\d+|localhost):(\d{5})\b/g, (match, host, port) =>
        Number(port) >= 32768 ? `${host}:<port>` : match)
      // Long numbers, only where the text calls them an ID: any other may be an error code
      .replace(/((?:\b[iI][dD]|[a-z]Id|_id|#|\b(?:[Oo]rder|[Uu]ser|[Cc]ustomer|[Aa]ccount|[Cc]art|[Pp]roduct|[Ii]tem|[Rr]ecord|[Ss]ession|[Tt]ransaction|[Ii]nvoice))["']?\s*[:=#]*\s*)\d{6,}\b/g, "$1<id>");
  }
  return key.replace(/\s+/g, " ").trim();
}
