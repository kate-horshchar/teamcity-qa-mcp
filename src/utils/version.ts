// package.json is the single source of the version. The path works from
// both src/utils/ (tsx) and dist/utils/ (compiled).
import { createRequire } from "node:module";

export const SERVER_NAME = "teamcity-qa-mcp";

export const { version: SERVER_VERSION } = createRequire(import.meta.url)(
  "../../package.json",
) as { version: string };
