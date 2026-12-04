import type { getPaseoClient } from "@getpaseo/plugin/client";
import { defaultModelId } from "./launcher-model";

// Plugin client code may only import @getpaseo/plugin, so the API type comes from there.
type PaseoApi = ReturnType<typeof getPaseoClient>;

export interface StartSessionInput {
  /** Provider id, e.g. "claude". */
  provider: string;
  /** Absolute folder on the chosen host. */
  cwd: string;
  /** First message; blank starts the session without one. */
  prompt: string;
}

export interface StartedSession {
  agentId: string;
  model: string;
}

// Starts a normal agent on one host: the host's default model, the folder, the first message.
// A folder Paseo does not know yet becomes a project and workspace by itself. Hooks on the host
// (such as the settings link) run as for any other new agent.
export async function startSession(
  api: Pick<PaseoApi, "agents" | "providers">,
  input: StartSessionInput,
): Promise<StartedSession> {
  let model = defaultModelId(await api.providers.snapshot({ cwd: input.cwd }), input.provider);
  if (!model) {
    // Provider discovery may still be running right after the host started.
    model = defaultModelId(await api.providers.waitForReady({ cwd: input.cwd, timeoutMs: 10000 }), input.provider);
  }
  if (!model) throw new Error("This computer has no " + input.provider + " model available.");
  const prompt = input.prompt.trim() ? input.prompt : undefined;
  const handle = await api.agents.create({
    config: { provider: input.provider + "/" + model },
    cwd: input.cwd,
    ...(prompt !== undefined ? { prompt } : {}),
  });
  return { agentId: handle.id, model };
}
