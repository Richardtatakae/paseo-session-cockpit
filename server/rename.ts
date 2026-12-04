import { execFile } from "node:child_process";
import { cleanTitle, isAgentId, isUnderRoot } from "../shared/contracts";

// Renames go through the CLI: the plugin's Paseo API has no rename call for agents. The server
// part sets the full path at start (local-config.json "paseoBin", else found on PATH).
export let PASEO_BIN = "paseo";

export function setPaseoBin(bin: string): void {
  PASEO_BIN = bin;
}

export interface RenameDeps {
  fetchAgent(agentId: string): Promise<{ id: string; cwd: string | null } | null>;
  run(file: string, args: string[]): Promise<void>;
}

export type RenameResult = { ok: true; title: string } | { ok: false; error: string };

export async function renameAgent(deps: RenameDeps, agentId: string, rawTitle: string): Promise<RenameResult> {
  if (!isAgentId(agentId)) return { ok: false, error: "invalid agent id" };
  const title = cleanTitle(rawTitle);
  if (!title) return { ok: false, error: "empty title" };
  const agent = await deps.fetchAgent(agentId);
  // The CLI also accepts id prefixes; only an exact match counts here.
  if (!agent || agent.id !== agentId) return { ok: false, error: "agent not found" };
  if (!isUnderRoot(agent.cwd)) return { ok: false, error: "agent is outside the root folder" };
  await deps.run(PASEO_BIN, ["agent", "update", agentId, "--name=" + title]);
  return { ok: true, title };
}

// Runs a program with an argument array (no shell) and rejects on a non-zero exit.
export function execRun(file: string, args: string[]): Promise<void> {
  const env = { ...process.env };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_WORKSPACE_ID;
  delete env.PASEO_AGENT_CWD;
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: 20000, maxBuffer: 1 << 20 }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const detail = String(stderr ?? "").trim() || error.message;
      reject(new Error(detail.slice(0, 300)));
    });
  });
}
