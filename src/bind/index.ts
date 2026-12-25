// Registry bind: what tools/list and GET /register show. Each tool gets its capability tag and its whole guide.
import { readFileSync, readdirSync } from "node:fs";
import { z } from "zod";
import { TOOLS, type ToolDefinition } from "../tools/index.js";

const ROOT = new URL("../../", import.meta.url);
const MAX_GUIDE = 24_000;

const card = JSON.parse(readFileSync(new URL("contract/tools.json", ROOT), "utf8")) as { server_id: string; display_name: string; tools: string[] };

export const SERVER_ID = card.server_id;
export const DISPLAY_NAME = card.display_name;
/** Version of the tool contract (names, schemas, envelope), not of the npm package. */
export const SERVER_VERSION = "4.0.0";
export const PROTOCOL_VERSION = "2024-11-05";

export interface ListedTool {
  [key: string]: unknown;
  name: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
}

function guide(name: string): string {
  const text = readFileSync(new URL(`registry_docs/${name}.md`, ROOT), "utf8").trim();
  if (text.length > MAX_GUIDE) throw new Error(`registry_docs/${name}.md has ${text.length} characters; the limit is ${MAX_GUIDE}`);
  return text;
}

function bind(tool: ToolDefinition): ListedTool {
  const capability = `${SERVER_ID}.${tool.name}`;
  // io "input": fields with a default stay optional for the caller.
  const { $schema: _, ...schema } = z.toJSONSchema(tool.schema, { io: "input", target: "draft-7" });
  return {
    name: tool.name,
    description: `${tool.description}\nCapabilities: ${capability}\nOutputs: ${["success", ...tool.outputs, "paging", "total_page"].join(", ")}`,
    inputSchema: { ...schema, type: "object", "x-datumbridge-capabilities": [capability], "x-datumbridge-docs": guide(tool.name) },
    annotations: tool.annotations,
  };
}

/** Code, contract/tools.json and registry_docs/ must name the same tools: stop at startup rather than install a broken card. */
function checkNames() {
  const guides = readdirSync(new URL("registry_docs/", ROOT))
    .filter((f) => f.endsWith(".md") && !f.startsWith("_"))
    .map((f) => f.slice(0, -3));
  const key = (names: string[]) => [...names].sort().join(", ");
  const code = key(TOOLS.map((t) => t.name));
  for (const [source, names] of [["contract/tools.json", card.tools], ["registry_docs/", guides]] as const) {
    if (key(names) !== code) throw new Error(`${source} names [${key(names)}] but the server has [${code}]`);
  }
}

checkNames();
export const LISTED_TOOLS: ListedTool[] = TOOLS.map(bind);
