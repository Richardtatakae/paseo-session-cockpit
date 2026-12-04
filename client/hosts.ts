// The computers the Cockpit knows by id, from the per-install config (shared/local-config.ts):
// "server" is the computer this add-on's server part runs on, "mac" an optional second computer
// named in local-config.json, "other" any further connected host. Pure, so node tests and the app
// share them.
import { localConfig } from "../shared/local-config";

export type ComputerKind = "server" | "mac" | "other";

export function thisServerId(): string | null {
  return localConfig().serverId;
}

export function macServerId(): string | null {
  return localConfig().mac?.serverId ?? null;
}

export function hasMac(): boolean {
  return localConfig().mac !== null;
}

export function computerKind(hostId: string | null | undefined): ComputerKind {
  if (!hostId) return "other";
  if (hostId === thisServerId()) return "server";
  if (hostId === macServerId()) return "mac";
  return "other";
}

// The host id for a computer kind named in the settings, or null when it is not known.
export function hostIdFor(kind: "server" | "mac"): string | null {
  return kind === "server" ? thisServerId() : macServerId();
}

// Who renames a session from the Cockpit. Server rows go through the add-on's rename call on
// this computer (which checks the root). That call runs on this computer only, and the plugin's
// client API has no rename call for agents, so rows of the second computer ask its helper add-on
// ("mac", see mac-rename.ts). Other hosts go to the server call, which refuses them.
export type RenameRoute = "server" | "mac";

export function renameRoute(hostId: string | null | undefined): RenameRoute {
  return computerKind(hostId) === "mac" ? "mac" : "server";
}
