import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PI_MCP_SERVER } from "../mcp-identity.ts";
const exactToolName = /^[A-Za-z0-9_.-]+$/;

export interface PiBrokerSettings {
  permissions: Record<string, unknown> & { allow: string[] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function piBrokerSettings(agyHome: string, brokerTools: readonly string[]): Promise<PiBrokerSettings | undefined> {
  if (brokerTools.length === 0) return undefined;
  const rules = brokerTools.map((name) => {
    if (!exactToolName.test(name)) throw new Error("Cannot delegate an invalid Pi broker tool name");
    return `mcp(${PI_MCP_SERVER}/${name})`;
  });

  const file = join(agyHome, ".gemini", "antigravity-cli", "settings.json");
  const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw new Error("Could not read Antigravity CLI settings for Pi broker permissions");
  });
  let settings: unknown = {};
  if (raw !== undefined) {
    try { settings = JSON.parse(raw); } catch { throw new Error("Invalid Antigravity CLI settings JSON"); }
  }
  if (!isRecord(settings)) throw new Error("Antigravity CLI settings must be an object");
  const permissions = settings.permissions === undefined ? {} : settings.permissions;
  if (!isRecord(permissions)) throw new Error("Antigravity CLI permissions must be an object");
  const allow = permissions.allow === undefined ? [] : permissions.allow;
  if (!Array.isArray(allow) || !allow.every((entry): entry is string => typeof entry === "string")) {
    throw new Error("Antigravity CLI permission allow rules must be strings");
  }

  return { permissions: { ...permissions, allow: [...new Set([...allow, ...rules])] } };
}
