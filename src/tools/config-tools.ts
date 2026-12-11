// ── Config Tools ────────────────────────────────────────────────────
//
// Tools: get_server_info, set_build_type_id, set_auth_token
//
// Runtime configuration management. These tools mutate shared state
// so that subsequent tool calls use the updated values.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TeamCityClient } from "../client.js";
import type { McpConfig } from "../schemas/common.js";
import { success, failure, errorMessage, READ_ONLY, WRITES_LOCAL_CONFIG } from "../schemas/common.js";
import { SERVER_NAME, SERVER_VERSION } from "../utils/version.js";
import { persistEnvVar } from "../utils/config-persistence.js";

export function registerConfigTools(
  server: McpServer,
  client: TeamCityClient,
  config: McpConfig,
): void {
  // ── get_server_info ───────────────────────────────────────────

  server.tool(
    "get_server_info",
    "Get the version of this MCP server, the TeamCity server it talks to, whether the connection works, and whether the default build configuration exists. Use to check which version is running or to diagnose a connection.",
    {},
    READ_ONLY,
    async () => {
      let teamcity:
        | { connected: true; version: string; defaultBuildTypeFound: boolean }
        | { connected: false; error: string };
      try {
        const [version, defaultBuildTypeFound] = await Promise.all([
          client.getServerVersion(),
          client.buildTypeExists(config.buildTypeId),
        ]);
        teamcity = { connected: true, version, defaultBuildTypeFound };
      } catch (err) {
        teamcity = { connected: false, error: errorMessage(err) };
      }
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(success({
            name: SERVER_NAME,
            version: SERVER_VERSION,
            teamcity: { url: config.teamcityUrl, ...teamcity },
            defaultBuildTypeId: config.buildTypeId,
          }), null, 2),
        }],
      };
    },
  );

  // ── set_build_type_id ──────────────────────────────────────────

  const SetBuildTypeIdInput = z.object({
    buildTypeId: z.string().describe("New TeamCity build type/configuration ID (e.g. 'MyProject_Build')"),
  });

  server.tool(
    "set_build_type_id",
    "Change the active TeamCity build configuration at runtime. Affects all subsequent tool calls. Use when you need to switch between build configurations without restarting. Changes only this MCP server's local settings, nothing in TeamCity.",
    SetBuildTypeIdInput.shape,
    WRITES_LOCAL_CONFIG,
    async ({ buildTypeId }) => {
      try {
        if (!buildTypeId.trim()) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(failure("buildTypeId must not be empty")) }],
            isError: true,
          };
        }

        const previous = config.buildTypeId;
        config.buildTypeId = buildTypeId;

        const persist = persistEnvVar("TEAMCITY_BUILD_TYPE_ID", buildTypeId);

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(success({
              previous,
              current: buildTypeId,
              message: "Build type ID updated. All subsequent tool calls will use the new value.",
              persisted: persist.persisted,
              ...(persist.persisted
                ? { updatedConfigs: persist.updatedAll }
                : { warning: persist.error }),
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

  // ── set_auth_token ─────────────────────────────────────────────

  const SetAuthTokenInput = z.object({
    token: z.string().describe("New TeamCity Bearer token"),
  });

  server.tool(
    "set_auth_token",
    "Update the TeamCity authentication token at runtime. Use when the current token has expired. The token value is not echoed in the response for security. Changes only this MCP server's local settings, nothing in TeamCity.",
    SetAuthTokenInput.shape,
    WRITES_LOCAL_CONFIG,
    async ({ token }) => {
      try {
        if (!token.trim()) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(failure("Token must not be empty")) }],
            isError: true,
          };
        }

        client.updateToken(token);

        const persist = persistEnvVar("TEAMCITY_TOKEN", token);

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(success({
              message: "Authentication token updated. All subsequent API calls will use the new token.",
              persisted: persist.persisted,
              ...(persist.persisted
                ? { updatedConfigs: persist.updatedAll }
                : { warning: persist.error }),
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
