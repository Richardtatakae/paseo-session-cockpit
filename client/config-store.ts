// The per-install config in the app (shared/local-config.ts). The server part reads local-config.json
// and answers the RPC `config.get`; the app asks once at start (with retries) and keeps the last
// answer on this device, so the next start has it at once. Until the first answer (or a kept copy)
// arrives, the Cockpit view shows "Loading…" and the runtimes that need it wait.
import { useSyncExternalStore } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { getConfigRpc } from "../shared/contracts";
import { normalizeLocalConfig, setLocalConfig, type LocalConfig } from "../shared/local-config";

export const CONFIG_STORAGE_KEY = "session-cockpit.config";
const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 30000;

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function webStorage(): Storage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    return null;
  }
}

type Rpc = (input: Record<string, never>) => Promise<unknown>;

export function createConfigStore(storage: Storage | null = webStorage()) {
  let ready = false;
  let version = 0;
  let current = "";
  const listeners = new Set<() => void>();
  const waiting = new Set<() => void>();

  function apply(value: unknown): boolean {
    const text = JSON.stringify(normalizeLocalConfig(value));
    if (ready && text === current) return false;
    setLocalConfig(JSON.parse(text));
    current = text;
    ready = true;
    version += 1;
    for (const run of [...waiting]) run();
    waiting.clear();
    for (const listener of [...listeners]) listener();
    return true;
  }

  // The copy kept on this device from the last start, if any.
  try {
    const kept = storage?.getItem(CONFIG_STORAGE_KEY);
    if (kept) apply(JSON.parse(kept));
  } catch {
    // No usable copy: wait for the server.
  }

  return {
    ready: () => ready,
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    apply,
    // Asks the server until it answers; returns a function that stops asking.
    load(rpc: Rpc, log: (message: string) => void): () => void {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let delay = RETRY_FIRST_MS;
      const attempt = () => {
        if (stopped) return;
        rpc({})
          .then((answer) => {
            if (stopped) return;
            if (apply(answer)) {
              try {
                storage?.setItem(CONFIG_STORAGE_KEY, current);
              } catch {
                // Kept for this run only.
              }
            }
          })
          .catch((error: unknown) => {
            if (stopped) return;
            log("config load failed: " + (error instanceof Error ? error.message : String(error)));
            timer = setTimeout(attempt, delay);
            delay = Math.min(delay * 2, RETRY_MAX_MS);
          });
      };
      attempt();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    },
    // Runs `install` once the config is known; returns a function that undoes it (or cancels it).
    whenReady(install: () => () => void): () => void {
      let remove: (() => void) | null = null;
      let cancelled = false;
      const run = () => {
        if (!cancelled) remove = install();
      };
      if (ready) run();
      else waiting.add(run);
      return () => {
        cancelled = true;
        waiting.delete(run);
        remove?.();
      };
    },
  };
}

export const configStore = createConfigStore();

export function loadConfig(client: Pick<PluginClientContext, "rpc">, log: (message: string) => void) {
  return configStore.load(() => client.rpc(getConfigRpc, {}), log);
}

// 0 while the config is unknown, then a number that changes whenever it changes.
export function useConfigVersion(): number {
  return useSyncExternalStore(configStore.subscribe, configStore.version, configStore.version);
}

export type { LocalConfig };
