import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { TeamCityClient } from "../client.js";
import { registerAggregateTools } from "./aggregate-tools.js";
import { registerBuildDiscoveryTools } from "./build-discovery.js";
import { registerConfigTools } from "./config-tools.js";
import { registerDebuggingContextTools } from "./debugging-context.js";
import { registerFailureInvestigationTools } from "./failure-investigation.js";
import { registerHistoryTools } from "./history-tools.js";
import { registerMultiConfigTools } from "./multi-config-tools.js";

// Runs the real tools and the real HTTP client against a fake TeamCity.

type Handler = (path: string, locator: string) => unknown;
let teamcity: Handler;
let requests: string[];
let fields: string[];
let mcp: Client;

beforeEach(async () => {
  requests = [];
  fields = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    const locator = url.searchParams.get("locator") ?? "";
    requests.push(`${url.pathname} ${locator}`);
    fields.push(`${url.pathname} ${url.searchParams.get("fields") ?? ""}`);
    const body = teamcity(url.pathname, locator);
    if (body === undefined) return new Response("not found", { status: 404, statusText: "Not Found" });
    return Response.json(body);
  });

  const config = {
    teamcityUrl: "http://tc", teamcityToken: "t", buildTypeId: "Default",
    defaultLookbackBuilds: 20, logTailLines: 200,
  };
  const client = new TeamCityClient(config);
  const server = new McpServer({ name: "test", version: "0" });
  registerBuildDiscoveryTools(server, client);
  registerFailureInvestigationTools(server, client, config);
  registerDebuggingContextTools(server, client);
  registerHistoryTools(server, client, config);
  registerAggregateTools(server, client, config);
  registerConfigTools(server, client, config);
  registerMultiConfigTools(server, client, config);

  const [a, b] = InMemoryTransport.createLinkedPair();
  mcp = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
});

afterEach(() => vi.unstubAllGlobals());

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = (await mcp.callTool({ name, arguments: args })) as any;
  return JSON.parse(result.content[0].text);
}

describe("tool annotations", () => {
  it("marks every tool read-only except the two that change the local config", async () => {
    const { tools } = await mcp.listTools();
    const writing = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name).sort();
    expect(writing).toEqual(["set_auth_token", "set_build_type_id"]);
    // Explicit false: clients assume "destructive" when the hint is missing
    for (const tool of tools.filter((t) => writing.includes(t.name))) {
      expect(tool.annotations?.destructiveHint).toBe(false);
      expect(tool.description).toContain("nothing in TeamCity");
    }
  });
});

describe("get_server_info", () => {
  const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf-8"));

  it("reports the server version and the TeamCity version", async () => {
    teamcity = () => ({ version: "2026.1.4" });
    const { data } = await call("get_server_info");
    expect(data).toMatchObject({ version, teamcity: { connected: true, version: "2026.1.4" } });
    expect(JSON.stringify(data)).not.toContain("teamcityToken");
  });

  it("tells when the default build configuration does not exist", async () => {
    teamcity = (path) => (path.startsWith("/app/rest/buildTypes/") ? undefined : { version: "2026.1.4" });
    const { data } = await call("get_server_info");
    expect(data.teamcity).toMatchObject({ connected: true, defaultBuildTypeFound: false });
  });

  it("--version prints the version and exits", () => {
    for (const flag of ["--version", "-v"]) {
      const out = execFileSync(process.execPath, ["--import", "tsx", "src/index.ts", flag], { encoding: "utf-8" });
      expect(out.trim()).toBe(version);
    }
  }, 20_000);

  it("still reports its own version when TeamCity is unreachable", async () => {
    teamcity = () => undefined;
    const { ok, data } = await call("get_server_info");
    expect(ok).toBe(true);
    expect(data).toMatchObject({ version, teamcity: { connected: false } });
  });
});

describe("baseline of get_failed_build_analysis_context", () => {
  // builds: locator fragment → builds TeamCity would return
  function setup(build: Record<string, unknown>, green: (locator: string) => unknown[]) {
    teamcity = (path, locator) => {
      if (path === "/app/rest/builds/id:50") return { id: 50, number: "5", status: "FAILURE", buildTypeId: "Other", ...build };
      if (path === "/app/rest/builds") return { build: green(locator) };
      if (path.endsWith("/testOccurrences")) return { testOccurrence: [] };
      return {};
    };
  }
  const baselineRequests = () => requests.filter((r) => r.startsWith("/app/rest/builds "));

  it("uses the configuration of the analyzed build, before that build", async () => {
    setup({ branchName: "refs/heads/main", defaultBranch: true }, () => [{ id: 40, number: "4" }]);
    const { data } = await call("get_failed_build_analysis_context", { buildId: 50 });
    expect(data.comparisonWithPreviousGreen.baselineBuildId).toBe(40);
    expect(baselineRequests()).toEqual([
      "/app/rest/builds buildType:(id:Other),status:SUCCESS,state:finished,personal:false,defaultFilter:false,untilBuild:(id:50),count:2,branch:(default:true)",
    ]);
  });

  it("asks TeamCity for the branch data it relies on", async () => {
    setup({}, () => []);
    await call("get_failed_build_analysis_context", { buildId: 50 });
    const build = fields.find((f) => f.startsWith("/app/rest/builds/id:50"))!;
    for (const field of ["branchName", "defaultBranch", "buildTypeId"]) expect(build).toContain(field);
  });

  it("prefers the same branch", async () => {
    setup({ branchName: "feature/x" }, (l) => (l.includes("name:feature/x") ? [{ id: 41 }] : [{ id: 40 }]));
    const { data } = await call("get_failed_build_analysis_context", { buildId: 50 });
    expect(data.comparisonWithPreviousGreen.baselineBuildId).toBe(41);
  });

  it("falls back to the default branch and says so", async () => {
    setup({ branchName: "feature/x" }, (l) => (l.includes("default:true") ? [{ id: 40 }] : []));
    const { data } = await call("get_failed_build_analysis_context", { buildId: 50 });
    expect(data.comparisonWithPreviousGreen.baselineBuildId).toBe(40);
    expect(data.comparisonWithPreviousGreen.baselineRule).toContain("default branch");
  });

  it("never compares a build with itself", async () => {
    setup({ status: "SUCCESS" }, () => [{ id: 50 }, { id: 39 }]);
    const { data } = await call("get_failed_build_analysis_context", { buildId: 50 });
    expect(data.comparisonWithPreviousGreen.baselineBuildId).toBe(39);
  });

  it("explains why there is no comparison", async () => {
    setup({}, () => []);
    const { data } = await call("get_failed_build_analysis_context", { buildId: 50 });
    expect(data.comparisonWithPreviousGreen).toBeNull();
    expect(data.noComparisonReason).toContain("No earlier green build");
  });
});

describe("more than 100 failed tests", () => {
  beforeEach(() => {
    const all = Array.from({ length: 450 }, (_, i) => ({ id: `id:${i}`, name: `a.B.t${i}`, status: "FAILURE", details: "Error: boom" }));
    teamcity = (path, locator) => {
      if (!path.endsWith("/testOccurrences")) return {};
      const start = Number(locator.match(/start:(\d+)/)?.[1] ?? 0);
      const count = Number(locator.match(/count:(\d+)/)?.[1] ?? 100);
      const page = all.slice(start, start + count);
      return { testOccurrence: page, count: page.length, ...(start + count < all.length ? { nextHref: "/next" } : {}) };
    };
  });

  it("get_failed_tests does not download the pages it does not return", async () => {
    await call("get_failed_tests", { buildId: 1, offset: 400, limit: 10 });
    expect(requests.filter((r) => r.includes("start:"))).toEqual([
      "/app/rest/testOccurrences build:(id:1),status:FAILURE,start:400,count:10",
    ]);
  });

  it("clusters all of them", async () => {
    const { data } = await call("cluster_build_failures", { buildId: 1 });
    expect(data.totalFailures).toBe(450);
    expect(data.clusters[0].count).toBe(450);
  });

  it("counts all of them", async () => {
    const { data } = await call("get_build_summary", { buildId: 1 });
    expect(data.failedTestCount).toBe(450);
  });

  it("get_failed_tests pages and reports the total", async () => {
    const first = await call("get_failed_tests", { buildId: 1 });
    expect(first.data).toHaveLength(100);
    expect(first).toMatchObject({ totalFailedTests: 450, hasMore: true });

    const last = await call("get_failed_tests", { buildId: 1, offset: 400 });
    expect(last.data).toHaveLength(50);
    expect(last.hasMore).toBe(false);
  });
});

describe("a build where every test fails differently", () => {
  beforeEach(() => {
    const all = Array.from({ length: 2000 }, (_, i) => ({ id: `id:${i}`, name: `com.example.shop.CartTest.test${i}`, status: "FAILURE", details: `java.lang.AssertionError: field f${i} is wrong` }));
    teamcity = (path, locator) => {
      if (path === "/app/rest/builds") return { build: [{ id: 2, status: "FAILURE", state: "finished" }, { id: 1, status: "SUCCESS", state: "finished" }] };
      if (!path.endsWith("/testOccurrences") || locator.includes("build:(id:1)")) return {};
      const start = Number(locator.match(/start:(\d+)/)?.[1] ?? 0);
      const count = Number(locator.match(/count:(\d+)/)?.[1] ?? 100);
      return { testOccurrence: all.slice(start, start + count), count: all.length };
    };
  });

  for (const tool of ["cluster_build_failures", "get_failed_build_analysis_context"]) {
    it(`${tool} stays compact and says what it left out`, async () => {
      const { data } = await call(tool, { buildId: 2 });
      expect(data.clusterCount).toBe(2000);
      const shown = data.clusters ?? data.failureClusters;
      expect(shown.length + data.omittedClusters.count).toBe(2000);
      expect(JSON.stringify(data).length).toBeLessThan(20_000);
    });
  }

  it("get_multi_config_failure_summary limits the new failures", async () => {
    const { data } = await call("get_multi_config_failure_summary", { newFailuresOnly: true });
    const [cfg] = data.perConfig;
    expect(cfg.newFailures.length + cfg.omittedNewFailures).toBe(2000);
    expect(data.summary.totalFailedTests).toBe(2000);
    expect(JSON.stringify(data).length).toBeLessThan(20_000);
  });
});

it("clusters cover all new failures, not only the listed ones", async () => {
  teamcity = (path, locator) => {
    if (path === "/app/rest/builds") return { build: [{ id: 2, status: "FAILURE", state: "finished" }, { id: 1, status: "SUCCESS", state: "finished" }] };
    if (!path.endsWith("/testOccurrences") || locator.includes("build:(id:1)")) return {};
    return { testOccurrence: Array.from({ length: 120 }, (_, i) => ({ name: `a.B.t${i}`, details: "Error: boom" })) };
  };
  const { data } = await call("get_multi_config_failure_summary", { newFailuresOnly: true });
  expect(data.perConfig[0].topClusters[0].count).toBe(120);
});

describe("get_green_build_diff_context", () => {
  it("looks for neighbors in the configuration of the analyzed build", async () => {
    teamcity = (path) => (path.startsWith("/app/rest/builds/id:") ? { id: 5, buildTypeId: "Other" } : {});
    await call("get_green_build_diff_context", { buildId: 5, baselineBuildId: 4, include_neighboring: true });
    expect(requests).toContain("/app/rest/builds buildType:(id:Other),count:10,defaultFilter:false");
  });
});

describe("get_test_history", () => {
  it("reports where each run happened", async () => {
    teamcity = () => ({
      testOccurrence: [{ status: "FAILURE", build: { id: 1, number: "1", buildTypeId: "Chrome", branchName: "main", agent: { name: "agent-3" } } }],
    });
    const { data } = await call("get_test_history", { testName: "a.B.c" });
    for (const field of ["buildTypeId", "branchName", "agent(name)"]) expect(fields[0]).toContain(field);
    expect(data[0]).toMatchObject({ buildTypeId: "Chrome", branchName: "main", agentName: "agent-3" });
  });

  it("can be limited to one configuration", async () => {
    teamcity = () => ({});
    await call("get_test_history", { testName: "a.B.c", limit: 5, buildTypeId: "Chrome" });
    expect(requests).toEqual(["/app/rest/testOccurrences test:(name:a.B.c),buildType:(id:Chrome),count:5"]);
  });

  it("encodes names that would break the locator", async () => {
    teamcity = () => ({});
    await call("get_test_history", { testName: "test_add(1, 2", limit: 5 });
    const encoded = Buffer.from("test_add(1, 2").toString("base64url");
    expect(requests).toEqual([`/app/rest/testOccurrences test:(name:($base64:${encoded})),count:5`]);
  });
});
