import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { DEFAULT_AGY_PLUGIN_DIR, verifyManagedPlugin } from "../../discovery/plugin-install.ts";
import { piBrokerSettings } from "./pi-broker-permissions.ts";
import { Driver } from "./driver.ts";
import { LiveSession } from "../../session/session.ts";
import { SessionMode } from "../types.ts";
import type { Model } from "@earendil-works/pi-ai";

async function temporary(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-managed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("managed CLI authentication and startup use the exact linked plugin without installing it", async (t) => {
  const home = await temporary(t);
  const driver = new Driver({ executable: path.join(home, "never-run"), home, delegatePiToolPermissions: true });
  await assert.rejects(driver.installPlugin(DEFAULT_AGY_PLUGIN_DIR), /must link/);
  const config = path.join(home, ".gemini", "config", "plugins");
  await mkdir(config, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(DEFAULT_AGY_PLUGIN_DIR, "plugin.json"), "utf8"));
  await symlink(DEFAULT_AGY_PLUGIN_DIR, path.join(config, manifest.name));
  await driver.installPlugin(DEFAULT_AGY_PLUGIN_DIR);
  assert.equal(driver.pluginError, undefined);
  await assert.rejects(verifyManagedPlugin(DEFAULT_AGY_PLUGIN_DIR, path.join(home, "other")), /must link/);
});

test("session grants exactly the active broker names without replacing ask or deny", async (t) => {
  const home = await temporary(t);
  const active = "mcp__fixture__status";
  const rule = `mcp(pi-agy-bridge_pi/${active})`;
  const directory = path.join(home, ".gemini", "antigravity-cli");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "settings.json");
  const original = JSON.stringify({ permissions: {
    allow: ["mcp(previous/tool)"], ask: [rule], deny: ["command(*)"],
  }, toolPermission: "request-review" });
  await writeFile(file, original);
  assert.deepEqual(await piBrokerSettings(home, [active, active]), {
    permissions: { allow: ["mcp(previous/tool)", rule], ask: [rule], deny: ["command(*)"] },
  });
  await assert.rejects(piBrokerSettings(home, ["fixture/*"]), /invalid Pi broker tool name/);
  assert.equal(await piBrokerSettings(home, []), undefined);
  assert.equal(await readFile(file, "utf8"), original);
});

test("managed CLI passes active broker grants as global ACP arguments", async (t) => {
  const home = await temporary(t);
  const executable = path.join(home, "fixture-agy");
  const observed = path.join(home, "argv.json");
  const config = path.join(home, ".gemini", "config", "plugins");
  await mkdir(config, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(DEFAULT_AGY_PLUGIN_DIR, "plugin.json"), "utf8"));
  await symlink(DEFAULT_AGY_PLUGIN_DIR, path.join(config, manifest.name));
  await writeFile(executable, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.5.30'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify(args));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const q = JSON.parse(line);
  if (q.id === undefined) return;
  const configOptions = [{ id: 'model', name: 'Model', type: 'select', currentValue: 'sample', options: [{ name: 'Sample', value: 'sample' }] }];
  const result = q.method === 'initialize' ? { protocolVersion: q.params.protocolVersion } : { sessionId: 'fixture', configOptions };
  console.log(JSON.stringify({ jsonrpc: '2.0', id: q.id, result }));
});
`, { mode: 0o700 });
  const driver = new Driver({ executable, home, delegatePiToolPermissions: true });
  const session = new LiveSession("fixture");
  t.after(() => session.dispose());
  const name = "mcp__fixture__status";
  const model: Model<"openai-completions"> = {
    id: "sample", name: "Sample", api: "openai-completions", provider: "agy", baseUrl: "agy",
    reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 512,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  await driver.prepareSession({
    model, context: { messages: [] }, messages: [], tools: [{ name, description: "Fixture status", parameters: { type: "object" } }],
    options: undefined, session, store: { get: async () => undefined, delete: async () => {} },
    sync: { decide: () => ({ action: "rebuild" }) }, preparationId: session.beginPreparation(), mode: SessionMode.Conversation,
  });
  const args = JSON.parse(await readFile(observed, "utf8"));
  assert.equal(args[0], "--settings");
  assert.deepEqual(JSON.parse(args[1]), { permissions: { allow: [`mcp(pi-agy-bridge_pi/${name})`] } });
  assert.deepEqual(args.slice(2, 4), ["acp", "--stdio"]);
  assert.ok(!args.includes("--dangerously-skip-permissions"));
});
