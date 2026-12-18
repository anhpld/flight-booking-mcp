import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

/**
 * Loads <project>/.env when it exists (local convenience; deployments set real env vars instead).
 * Variables already set in the environment win over the file, and empty lines (KEY=) are skipped so the
 * default applies. Import this module first.
 */
const file = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(file)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined && value) process.env[key] = value;
  }
}
