// B3/B3b: the pending pages of the second computer's sessions, read for the "new" markers on its
// rows. The Cockpit's server part only sees this server's sessions, so the Paseo window on that
// computer asks its helper add-on directly (as for folder names and renames): GET /pages ->
// { pages: [record] } (same record shape as `pages.list`). Read only: the helper's own client part
// opens these pages, reports them done and owns the switch there. Off without a helper URL in
// local-config.json. Pure apart from the fetch passed in, so node tests cover it. Never throws.
import { isAgentId, pendingPageSchema, type PendingPage } from "../shared/contracts";
import { macHeader, macHelperUrl } from "./mac-folders";

export function macPagesUrl(): string | null {
  return macHelperUrl("/pages");
}
export const MAC_PAGES_TIMEOUT_MS = 2_500;
export const MAC_PAGES_MAX = 200;
// Poll every 3 s while the window is shown; after three failures in a row only every 30 s.
export const MAC_POLL_MS = 3_000;
export const MAC_POLL_SLOW_MS = 30_000;
export const MAC_POLL_SLOW_AFTER = 3;

export type MacFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(value);
}

// Checks the add-on's answer; records that do not fit the contract are dropped one by one.
export function parseMacPages(raw: unknown): PendingPage[] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const list = (raw as Record<string, unknown>).pages;
  if (!Array.isArray(list)) return null;
  const out: PendingPage[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const parsed = pendingPageSchema.safeParse(item);
    if (!parsed.success) continue;
    const record = parsed.data;
    if (!isAgentId(record.agentId) || !isHttpUrl(record.url) || seen.has(record.id) || record.id.length > 100) continue;
    seen.add(record.id);
    out.push(record);
    if (out.length >= MAC_PAGES_MAX) break;
  }
  return out;
}

async function getJson(fetchFn: MacFetch | null, url: string | null, timeoutMs: number): Promise<{ ok: true; data: unknown } | { ok: false }> {
  if (!fetchFn || !url) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { method: "GET", headers: { [macHeader()]: "1" }, signal: controller.signal });
    if (!response.ok) return { ok: false };
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

// null when the helper add-on is not set up, cannot be reached or answers something else.
export async function fetchMacPages(fetchFn: MacFetch | null, timeoutMs = MAC_PAGES_TIMEOUT_MS): Promise<PendingPage[] | null> {
  const result = await getJson(fetchFn, macPagesUrl(), timeoutMs);
  return result.ok ? parseMacPages(result.data) : null;
}

// The poll interval after `failures` failed polls in a row.
export function macPollDelay(failures: number): number {
  return failures >= MAC_POLL_SLOW_AFTER ? MAC_POLL_SLOW_MS : MAC_POLL_MS;
}
