// B3: the easy-output switch. `/easy-output` (on), `/easy-output on`, `/easy-output off`, and a pill
// next to the message box of each of the user's sessions that shows the state and flips it. Both
// only write the agent's metadata key EASY_KEY (true / removed); no model is called and the command
// never reaches the agent (Paseo runs plugin slash commands in the app and clears the input).
// Pure, so node tests cover it.
import { EASY_KEY, isEasyOn, isUnderRoot } from "../shared/contracts";

export const EASY_COMMAND = "easy-output";
export const EASY_PILL_ID = "easy-output";
export const EASY_USAGE = "Use /easy-output (on), /easy-output on or /easy-output off.";
export const EASY_NOT_HERE = "Easy output works only in sessions inside the root folder on this computer.";

// true = on, false = off, null = not understood.
export function parseEasyArgs(args: string | null | undefined): boolean | null {
  const word = String(args ?? "").trim().toLowerCase();
  if (word === "" || word === "on") return true;
  if (word === "off") return false;
  return null;
}

// The metadata write: its own top-level key, so grade, waiting and park keys are never touched.
export function easyPatch(on: boolean): Record<string, true | null> {
  return { [EASY_KEY]: on ? true : null };
}

export function easyConfirmation(on: boolean): string {
  return on ? "Easy output on for this session." : "Easy output off for this session.";
}

export interface PillLook {
  label: string;
  title: string;
  icon: string;
}

export function pillLook(on: boolean): PillLook {
  return on
    ? { label: "Easy output on", title: "Easy output is on: long answers also open as a readable page. Click to turn it off.", icon: "BookOpenCheck" }
    : { label: "Easy output off", title: "Easy output is off. Click to turn it on.", icon: "BookOpen" };
}

// The fields of an agent the switch needs (a Paseo agent snapshot or a list entry's agent).
export interface SwitchAgent {
  id: string;
  cwd?: string | null;
  workspaceId?: string | null;
  background?: boolean | null;
  archivedAt?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
}

export interface PillTarget {
  agentId: string;
  workspaceId: string;
  on: boolean;
}

// Which agents get a pill: the user's (under the root), not a hidden helper, not archived, with a
// workspace (a pill is placed by workspace and agent). Sessions outside the root get none.
export function pillTarget(agent: SwitchAgent | null | undefined): PillTarget | null {
  if (!agent || typeof agent.id !== "string" || !agent.id) return null;
  if (!isUnderRoot(agent.cwd ?? null) || agent.background || agent.archivedAt) return null;
  const workspaceId = typeof agent.workspaceId === "string" ? agent.workspaceId.trim() : "";
  if (!workspaceId) return null;
  return { agentId: agent.id, workspaceId, on: isEasyOn(agent.metadata ?? null) };
}

export interface PillPlan {
  add: PillTarget[];
  update: PillTarget[];
  remove: string[];
}

// What changes between the pills shown now and the wanted ones. A pill whose workspace changed is
// removed and added again (its placement is fixed at registration).
export function planPills(current: ReadonlyMap<string, PillTarget>, wanted: readonly PillTarget[], full: boolean): PillPlan {
  const plan: PillPlan = { add: [], update: [], remove: [] };
  const seen = new Set<string>();
  for (const target of wanted) {
    seen.add(target.agentId);
    const now = current.get(target.agentId);
    if (!now) plan.add.push(target);
    else if (now.workspaceId !== target.workspaceId) {
      plan.remove.push(target.agentId);
      plan.add.push(target);
    } else if (now.on !== target.on) plan.update.push(target);
  }
  if (full) for (const agentId of current.keys()) if (!seen.has(agentId)) plan.remove.push(agentId);
  return plan;
}
