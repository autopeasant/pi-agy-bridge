import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { BridgeDriver, DriverAuthentication, DriverFailure, PrepareDriverInput } from "../types.ts";
import { DEFAULT_AGY_PLUGIN_DIR, ensureAgyPluginInstalled, verifyManagedPlugin } from "../../discovery/plugin-install.ts";
import { piBrokerSettings } from "./pi-broker-permissions.ts";
import { discoverAgyModels } from "../../discovery/models.ts";
import { fetchAgyUsage } from "../../runtime/usage.ts";
import { detectCliExecutable } from "../../runtime/version.ts";
import { prepareDriverCwd } from "../cwd.ts";
import { createAuthenticationBackend } from "./auth.ts";
import { prepareRuntime, resolveModelAndEffort } from "./session.ts";
import { SessionMode } from "../types.ts";

export interface ManagedCliOptions {
  executable: string;
  home: string;
  delegatePiToolPermissions: boolean;
}

export class Driver implements BridgeDriver {
  readonly id = "cli";
  readonly label = "Antigravity CLI";
  readonly sessionVersion = "cli:v1";
  readonly initialModels = [];
  readonly authentication: DriverAuthentication;
  pluginError: DriverFailure | undefined;

  constructor(readonly managed?: ManagedCliOptions) {
    if (managed && (!path.isAbsolute(managed.executable) || !path.isAbsolute(managed.home))) {
      throw new Error("Managed Antigravity CLI executable and home must be absolute paths");
    }
    this.authentication = createAuthenticationBackend(
      () => this.detectExecutable(),
      () => this.prepareCwd(),
      () => this.installPlugin(DEFAULT_AGY_PLUGIN_DIR),
    );
  }

  private prepareCwd(): string {
    if (!this.managed) return prepareDriverCwd(this.id);
    const cwd = path.join(this.managed.home, ".gemini", "antigravity-cli");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    return cwd;
  }

  detectExecutable(): string | undefined {
    return detectCliExecutable(this.managed?.executable);
  }

  validateSelection(model: Model<any>, options: SimpleStreamOptions | undefined): void {
    resolveModelAndEffort(model.id, options, model.thinkingLevelMap);
  }

  async prepareSession(input: PrepareDriverInput) {
    input.options?.signal?.throwIfAborted();
    if (!input.session.ownsPreparation(input.preparationId)) {
      throw new Error("Antigravity runtime preparation was superseded");
    }

    const executable = this.detectExecutable();
    if (this.managed && executable === undefined) throw new Error("Managed Antigravity CLI executable not found");
    const dependencies = {
      store: input.store,
      sync: input.sync,
      sessionVersion: this.sessionVersion,
      executable,
      installPlugin: (pluginDir: string) => this.installPlugin(pluginDir),
      managedHome: this.managed?.home,
      settings: async (names: readonly string[]) => this.managed?.delegatePiToolPermissions
        ? piBrokerSettings(this.managed.home, names)
        : undefined,
    };

    const selection = resolveModelAndEffort(input.model.id, input.options, input.model.thinkingLevelMap);
    const cwd = this.prepareCwd();

    return prepareRuntime(
      input.model,
      input.context,
      input.messages,
      input.tools,
      input.options,
      cwd,
      dependencies,
      input.session,
      selection,
      input.preparationId,
      input.mode === SessionMode.Standalone,
    );
  }

  discoverModels(signal: AbortSignal) {
    return discoverAgyModels(this.managed?.executable ?? this.detectExecutable(), signal);
  }

  usage(signal: AbortSignal) {
    return fetchAgyUsage(this.managed?.executable ?? this.detectExecutable(), signal);
  }

  async installPlugin(pluginDir: string): Promise<void> {
    try {
      if (this.managed) await verifyManagedPlugin(pluginDir, this.managed.home);
      else await ensureAgyPluginInstalled(this.detectExecutable(), pluginDir);
      this.pluginError = undefined;
    } catch (error) {
      this.pluginError = {
        time: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
  }
}
