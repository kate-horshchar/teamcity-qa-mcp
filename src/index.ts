#!/usr/bin/env node
// ── TeamCity QA MCP — entry point ───────────────────────────────────
//
// Dispatches based on CLI argument:
//   setup-desktop  → Claude Desktop config setup
//   --version, -v  → print the version
//   (no args)      → MCP server (stdio)

const command = process.argv[2];

if (command === "setup-desktop") {
  import("./setup-desktop.js");
} else if (command === "--version" || command === "-v") {
  import("./utils/version.js").then(({ SERVER_VERSION }) => console.log(SERVER_VERSION));
} else {
  import("dotenv/config").then(() => startServer());
}

async function startServer() {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { loadConfig } = await import("./schemas/common.js");
  const { TeamCityClient } = await import("./client.js");
  const { registerBuildDiscoveryTools } = await import("./tools/build-discovery.js");
  const { registerFailureInvestigationTools } = await import("./tools/failure-investigation.js");
  const { registerDebuggingContextTools } = await import("./tools/debugging-context.js");
  const { registerHistoryTools } = await import("./tools/history-tools.js");
  const { registerAggregateTools } = await import("./tools/aggregate-tools.js");
  const { registerConfigTools } = await import("./tools/config-tools.js");
  const { registerMultiConfigTools } = await import("./tools/multi-config-tools.js");

  const config = loadConfig();
  const client = new TeamCityClient(config);

  const { SERVER_NAME, SERVER_VERSION } = await import("./utils/version.js");

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerBuildDiscoveryTools(server, client);
  registerFailureInvestigationTools(server, client, config);
  registerDebuggingContextTools(server, client);
  registerHistoryTools(server, client, config);
  registerAggregateTools(server, client, config);
  registerConfigTools(server, client, config);
  registerMultiConfigTools(server, client, config);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error("TeamCity MCP server running (stdio)");
}
