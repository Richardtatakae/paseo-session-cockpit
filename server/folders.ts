import fs from "node:fs";
import path from "node:path";

// Folder names never offered, besides any name starting with ".".
export const SKIP_NAMES: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  "venv",
  ".venv",
  "dist",
  "build",
]);

export interface WalkOptions {
  /** Levels below the root; the root itself is level 0. */
  maxDepth?: number;
  /** Stop after this many entries, the root included. */
  limit?: number;
}

export interface WalkResult {
  /** Paths relative to the root, breadth first, sorted per folder. The root itself is "". */
  folders: string[];
  truncated: boolean;
}

export function skipSegment(name: string): boolean {
  return name.startsWith(".") || SKIP_NAMES.has(name);
}

// Lists the folders under `root`, shallow ones first. Symbolic links are never followed, so
// nothing outside the root can appear. Unreadable folders are skipped.
export async function walkFolders(root: string, options: WalkOptions = {}): Promise<WalkResult> {
  const maxDepth = options.maxDepth ?? 4;
  const limit = options.limit ?? 5000;
  const stat = await fs.promises.stat(root);
  if (!stat.isDirectory()) throw new Error("root is not a folder: " + root);
  const folders: string[] = [""];
  let level: string[] = [""];
  for (let depth = 1; depth <= maxDepth && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const parent of level) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(parent ? path.join(root, parent) : root, { withFileTypes: true });
      } catch {
        continue;
      }
      const names = entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !skipSegment(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
      for (const name of names) {
        if (folders.length >= limit) return { folders, truncated: true };
        const rel = parent ? parent + "/" + name : name;
        folders.push(rel);
        next.push(rel);
      }
    }
    level = next;
  }
  return { folders, truncated: false };
}

export interface FolderList extends WalkResult {
  scannedAt: string;
}

export interface FolderCacheOptions {
  root: string;
  /** A list older than this is scanned again on the next request. */
  maxAgeMs?: number;
  /** An on-demand refresh is ignored if the list is younger than this. */
  minRefreshMs?: number;
  walk?: (root: string) => Promise<WalkResult>;
  now?: () => number;
}

// Keeps one folder list; at most one scan runs at a time.
export function createFolderCache(options: FolderCacheOptions) {
  const maxAgeMs = options.maxAgeMs ?? 120_000;
  const minRefreshMs = options.minRefreshMs ?? 5_000;
  const walk = options.walk ?? ((root: string) => walkFolders(root));
  const now = options.now ?? Date.now;
  let current: { list: FolderList; at: number } | null = null;
  let running: Promise<FolderList> | null = null;

  function scan(): Promise<FolderList> {
    if (running) return running;
    running = (async () => {
      try {
        const result = await walk(options.root);
        const at = now();
        const list = { ...result, scannedAt: new Date(at).toISOString() };
        current = { list, at };
        return list;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    async get(refresh = false): Promise<FolderList> {
      if (current) {
        const age = now() - current.at;
        if (age < (refresh ? minRefreshMs : maxAgeMs)) return current.list;
      }
      return scan();
    },
  };
}
