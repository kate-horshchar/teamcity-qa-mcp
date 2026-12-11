// ── Build log parsing utilities ─────────────────────────────────────
//
// These helpers extract relevant portions of a plain-text build log.
// The goal is to return compact, useful excerpts rather than raw logs.

// Matched against one log line at a time. Lines in a TeamCity log start with a
// "[hh:mm:ss]E:" style prefix, so only the TeamCity pattern may anchor to ^.
const ERROR_PATTERNS = [
  // Any language or tool
  /\bERROR\b/i,
  /\bFAILED\b/i,
  /\bFAIL(?:URE)?\b/,
  /\bfatal:/i,
  /\bProcess exited with code (?!0\b)-?\d+/i,
  /\b(?:Segmentation fault|core dumped|OOMKilled)\b/i,
  // Error-level message inside a build step (the step and build headers are
  // also error-level, but not tab-indented)
  /^\[[\d:]+\]E:\t/,
  // Type names: NullPointerException, TypeError, requests.exceptions.ConnectionError
  /\b(?:[A-Z]\w*)?(?:Exception|Error|Failure)\b/,
  // Maven/Gradle, JUnit-style summaries
  /\b(?:Failures|Errors): [1-9]/,
  // Python, pytest
  /\bTraceback \(most recent call last\)/,
  /(?:^|\s)E {3,}\S/,
  // Go, Rust
  /\bpanic:/i,
  /\bpanicked at\b/,
  // JavaScript (npm, Jest, Mocha, Playwright), TAP
  /\bnpm ERR!/,
  /\b[1-9]\d* failing\b/,
  /[✕✘]/,
  /\bnot ok \d+/,
  // Ruby
  /\bErrno::\w+/,
  // C, C++
  /\bundefined reference to\b/,
];

export interface LogExcerpt {
  available: true;
  totalLines: number;
  excerptLines: number;
  tail: string;
  errorWindows: ErrorWindow[];
}

export interface LogUnavailable {
  available: false;
  reason: string;
  fallbackSuggestion: string;
}

export interface ErrorWindow {
  lineStart: number;
  lineEnd: number;
  matchedPattern: string;
  content: string;
}

export type LogExcerptResult = LogExcerpt | LogUnavailable;

/**
 * Extract a compact excerpt from a plain-text build log.
 *
 * Strategy:
 * 1. Always include the tail N lines (configurable).
 * 2. Scan for error patterns and extract context windows around each match.
 * 3. Deduplicate overlapping windows.
 * 4. Return both the tail and error windows. Windows are guaranteed up to half
 *    of the character budget, so a verbose tail cannot push them all out.
 */
export function extractLogExcerpt(
  fullLog: string,
  tailLines: number = 200,
  windowRadius: number = 5,
  maxExcerptChars: number = 15000,
): LogExcerpt {
  const lines = fullLog.split("\n");
  const totalLines = lines.length;

  // Tail extraction
  const tailStart = Math.max(0, totalLines - tailLines);
  const fullTail = lines.slice(tailStart).join("\n");

  // Error windows
  const rawWindows: ErrorWindow[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (const pattern of ERROR_PATTERNS) {
      if (pattern.test(lines[i])) {
        const lineStart = Math.max(0, i - windowRadius);
        const lineEnd = Math.min(lines.length - 1, i + windowRadius);
        rawWindows.push({
          lineStart,
          lineEnd,
          matchedPattern: pattern.source,
          content: lines.slice(lineStart, lineEnd + 1).join("\n"),
        });
        break; // One pattern match per line is enough
      }
    }
  }

  // Merge overlapping windows
  const errorWindows = mergeWindows(rawWindows, lines);

  // Split the character budget between error windows and the tail
  const windowChars = errorWindows.reduce((sum, w) => sum + w.content.length, 0);
  const windowReserve = Math.min(windowChars, Math.floor(maxExcerptChars / 2));
  const tail = takeLastLines(fullTail, maxExcerptChars - windowReserve);
  const trimmedWindows = takeWindows(errorWindows, maxExcerptChars - tail.length);

  return {
    available: true,
    totalLines,
    excerptLines: tailLines,
    tail,
    errorWindows: trimmedWindows,
  };
}

/** Keep the end of a text within maxChars, dropping a cut-off first line. */
function takeLastLines(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(text.length - maxChars);
  const newline = cut.indexOf("\n");
  return newline === -1 ? cut : cut.slice(newline + 1);
}

/** Keep windows in order within maxChars; the last one may be shortened. */
function takeWindows(windows: ErrorWindow[], maxChars: number): ErrorWindow[] {
  const taken: ErrorWindow[] = [];
  let remaining = maxChars;

  for (const w of windows) {
    if (w.content.length <= remaining) {
      taken.push(w);
      remaining -= w.content.length;
      continue;
    }
    const head = w.content.slice(0, remaining);
    const newline = head.lastIndexOf("\n");
    if (newline > 0) {
      const content = head.slice(0, newline);
      taken.push({ ...w, content, lineEnd: w.lineStart + content.split("\n").length - 1 });
    } else if (taken.length === 0 && remaining > 0) {
      // A single line longer than the whole budget
      taken.push({ ...w, content: head, lineEnd: w.lineStart });
    }
    break;
  }

  return taken;
}

function mergeWindows(windows: ErrorWindow[], lines: string[]): ErrorWindow[] {
  if (windows.length === 0) return [];

  // Sort by lineStart
  const sorted = [...windows].sort((a, b) => a.lineStart - b.lineStart);
  const merged: ErrorWindow[] = [];
  let current = { ...sorted[0] };

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next.lineStart <= current.lineEnd + 1) {
      // Overlapping or adjacent — merge
      current.lineEnd = Math.max(current.lineEnd, next.lineEnd);
      if (!current.matchedPattern.split(", ").includes(next.matchedPattern)) {
        current.matchedPattern += `, ${next.matchedPattern}`;
      }
    } else {
      current.content = lines.slice(current.lineStart, current.lineEnd + 1).join("\n");
      merged.push(current);
      current = { ...next };
    }
  }
  current.content = lines.slice(current.lineStart, current.lineEnd + 1).join("\n");
  merged.push(current);

  return merged;
}

// ── Log search ──────────────────────────────────────────────────────

export interface LogSearchResult {
  available: true;
  totalLines: number;
  pattern: string;
  totalMatches: number;
  returnedMatches: number;
  matches: LogSearchMatch[];
  truncated: boolean;
}

export interface LogSearchMatch {
  lineNumber: number;
  matchedLine: string;
  context: string;
  contextLineStart: number;
  contextLineEnd: number;
}

/**
 * Search a build log with a regex pattern and return matches with context.
 * Similar to `grep -C` but for build logs.
 */
export function searchLog(
  fullLog: string,
  pattern: string,
  contextLines: number = 3,
  maxMatches: number = 50,
  maxChars: number = 30000,
): LogSearchResult {
  const regex = new RegExp(pattern, "i");
  const lines = fullLog.split("\n");
  const totalLines = lines.length;

  // Find all matching line indices
  const matchIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i])) {
      matchIndices.push(i);
    }
  }

  const totalMatches = matchIndices.length;

  // Build context windows for matches (up to maxMatches), merging overlaps
  const limited = matchIndices.slice(0, maxMatches);
  const matches: LogSearchMatch[] = [];
  let totalCharsUsed = 0;
  let truncated = matchIndices.length > maxMatches;

  // Merge overlapping context windows
  let i = 0;
  while (i < limited.length) {
    let windowStart = Math.max(0, limited[i] - contextLines);
    let windowEnd = Math.min(lines.length - 1, limited[i] + contextLines);
    const firstMatchIdx = limited[i];

    // Merge with subsequent overlapping windows
    let j = i + 1;
    while (j < limited.length && limited[j] - contextLines <= windowEnd + 1) {
      windowEnd = Math.min(lines.length - 1, limited[j] + contextLines);
      j++;
    }

    const context = lines.slice(windowStart, windowEnd + 1).join("\n");
    if (totalCharsUsed + context.length > maxChars) {
      truncated = true;
      break;
    }
    totalCharsUsed += context.length;

    matches.push({
      lineNumber: firstMatchIdx + 1, // 1-based
      matchedLine: lines[firstMatchIdx],
      context,
      contextLineStart: windowStart + 1,
      contextLineEnd: windowEnd + 1,
    });

    i = j;
  }

  return {
    available: true,
    totalLines,
    pattern,
    totalMatches,
    returnedMatches: matches.length,
    matches,
    truncated,
  };
}

// ── Graceful degradation ────────────────────────────────────────────

/**
 * Return a "log unavailable" response for graceful degradation.
 */
export function logUnavailable(reason: string): LogUnavailable {
  return {
    available: false,
    reason,
    fallbackSuggestion: "Rely on build problems and failed tests for failure analysis.",
  };
}
