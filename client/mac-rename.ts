// Renames a session of the second computer. The plugin's client API has no rename call and the
// Cockpit's server part only reaches this server, so the app asks the optional helper add-on on
// that computer directly (like the folder list). That add-on checks the id and the title again and
// runs that computer's own paseo CLI. Pure apart from the fetch passed in, so node can test it.
import { macHeader, macHelperUrl } from "./mac-folders";

export function macRenameUrl(): string | null {
  return macHelperUrl("/rename");
}
// The Mac runs its CLI twice (look up, then rename); each start takes a moment there.
export const MAC_RENAME_TIMEOUT_MS = 45_000;

export const MAC_RENAME_UNREACHABLE =
  "the Mac add-on did not answer (this works only in the Paseo window on the Mac)";

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type MacRenameResult = { ok: true; title: string } | { ok: false; error: string };

// Never throws: every failure comes back as { ok: false, error }.
export async function renameOnMac(
  fetchFn: FetchLike | null,
  agentId: string,
  title: string,
  timeoutMs = MAC_RENAME_TIMEOUT_MS,
): Promise<MacRenameResult> {
  const url = macRenameUrl();
  if (!fetchFn || !url) return { ok: false, error: MAC_RENAME_UNREACHABLE };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: { [macHeader()]: "1", "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, title }),
        signal: controller.signal,
      });
    } catch {
      return {
        ok: false,
        error: controller.signal.aborted ? "no answer from the Mac within " + Math.round(timeoutMs / 1000) + " s" : MAC_RENAME_UNREACHABLE,
      };
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    const record = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
    if (response.ok && record.ok === true && typeof record.title === "string") return { ok: true, title: record.title };
    const error = typeof record.error === "string" && record.error ? record.error.slice(0, 200) : "answer " + response.status;
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}
