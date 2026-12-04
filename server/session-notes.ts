// N1: the scratch notes on disk. One Markdown file per chat (`<dir>/<agentId>.md`), written
// atomically (temp file in the same folder, then rename). Earlier versions go to
// `<dir>/history/<agentId>/<UTC timestamp>.md`:
// - at most one every 10 minutes while the text changes (the text being replaced),
// - before a save that drops more than half of the text,
// - the disk version when it changed since the app loaded it (a session or a second device wrote
//   it); the user's text is saved afterwards, so both survive,
// - before a restore (the text on screen and, if different, the text on disk).
// The last 30 per note are kept. Calls for one note run one after the other.
// Node only; the folder is passed in so tests use a scratch directory.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NOTE_HISTORY_EVERY_MS, NOTE_HISTORY_KEEP, isNoteId, type NoteVersion } from "../shared/notes";

export interface NoteStoreOptions {
  dir: string;
  now?: () => Date;
  keep?: number;
  everyMs?: number;
  log?: (message: string) => void;
}

export interface LoadResult {
  ok: boolean;
  path: string;
  text: string;
  revision: string;
  error?: string;
}

export interface SaveResult {
  ok: boolean;
  revision: string;
  conflict: boolean;
  error?: string;
}

export interface RestoreResult {
  ok: boolean;
  text: string;
  revision: string;
  error?: string;
}

const VERSION_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d{1,3})?\.md$/;

export function revisionOf(text: string | null): string {
  if (text === null) return "";
  return "sha1:" + createHash("sha1").update(text, "utf8").digest("hex");
}

function stamp(date: Date): string {
  // 2026-12-03T15:04:05.123Z -> 2026-12-03T15-04-05-123Z (no colons in file names)
  return date.toISOString().replace(/[:.]/g, "-");
}

function stampToIso(name: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(name);
  return m ? m[1] + "T" + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5] + "Z" : "";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createNoteStore(options: NoteStoreOptions) {
  const dir = options.dir;
  const now = options.now ?? (() => new Date());
  const keep = options.keep ?? NOTE_HISTORY_KEEP;
  const everyMs = options.everyMs ?? NOTE_HISTORY_EVERY_MS;
  const log = options.log ?? (() => {});
  const queues = new Map<string, Promise<unknown>>();

  const fileOf = (agentId: string) => path.join(dir, agentId + ".md");
  const historyOf = (agentId: string) => path.join(dir, "history", agentId);

  // One call at a time per note.
  function serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const before = queues.get(agentId) ?? Promise.resolve();
    const run = before.then(job, job);
    const tail = run.catch(() => {});
    queues.set(agentId, tail);
    void tail.then(() => {
      if (queues.get(agentId) === tail) queues.delete(agentId);
    });
    return run;
  }

  async function readText(file: string): Promise<string | null> {
    try {
      return await fs.promises.readFile(file, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  }

  async function writeAtomic(file: string, text: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temp = path.join(path.dirname(file), "." + path.basename(file) + "." + randomBytes(6).toString("hex") + ".tmp");
    const handle = await fs.promises.open(temp, "wx", 0o644);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.promises.rename(temp, file);
    } catch (error) {
      await fs.promises.rm(temp, { force: true });
      throw error;
    }
  }

  async function versionNames(agentId: string): Promise<string[]> {
    try {
      const names = await fs.promises.readdir(historyOf(agentId));
      return names.filter((name) => VERSION_FILE.test(name)).sort();
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return [];
      throw error;
    }
  }

  // Adds a version unless it equals the newest one; drops the oldest beyond `keep`.
  async function addVersion(agentId: string, text: string): Promise<string | null> {
    const names = await versionNames(agentId);
    const newest = names[names.length - 1];
    if (newest && (await readText(path.join(historyOf(agentId), newest))) === text) return null;
    const base = stamp(now());
    let name = base + ".md";
    for (let n = 1; names.includes(name) && n < 1000; n += 1) name = base + "-" + n + ".md";
    await writeAtomic(path.join(historyOf(agentId), name), text);
    const all = [...names, name].sort();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) {
      await fs.promises.rm(path.join(historyOf(agentId), old), { force: true });
    }
    return name;
  }

  async function lastVersionAt(agentId: string): Promise<number | null> {
    const names = await versionNames(agentId);
    const newest = names[names.length - 1];
    if (!newest) return null;
    const at = Date.parse(stampToIso(newest));
    return Number.isFinite(at) ? at : null;
  }

  function badId(agentId: string): string | null {
    return isNoteId(agentId) ? null : "not a valid chat id";
  }

  return {
    dir,

    load(agentId: string): Promise<LoadResult> {
      const file = isNoteId(agentId) ? fileOf(agentId) : "";
      const bad = badId(agentId);
      if (bad) return Promise.resolve({ ok: false, path: file, text: "", revision: "", error: bad });
      return serial(agentId, async () => {
        try {
          const text = await readText(file);
          return { ok: true, path: file, text: text ?? "", revision: revisionOf(text) };
        } catch (error) {
          log("note load failed for " + agentId.slice(0, 8) + ": " + errorText(error));
          return { ok: false, path: file, text: "", revision: "", error: errorText(error) };
        }
      });
    },

    // Saves `text`. `baseRevision` is the file as the app last saw it; when the disk differs, the
    // disk version is kept as a version first and `conflict` says so.
    save(agentId: string, text: string, baseRevision: string): Promise<SaveResult> {
      const bad = badId(agentId);
      if (bad) return Promise.resolve({ ok: false, revision: "", conflict: false, error: bad });
      return serial(agentId, async () => {
        try {
          const file = fileOf(agentId);
          const disk = await readText(file);
          const diskRevision = revisionOf(disk);
          if (disk === text) return { ok: true, revision: diskRevision, conflict: false };
          const conflict = diskRevision !== baseRevision && disk !== null && disk !== "";
          if (conflict) {
            await addVersion(agentId, disk);
            log("note " + agentId.slice(0, 8) + ": disk version changed meanwhile, kept as a version");
          } else if (disk !== null && disk !== "") {
            const last = await lastVersionAt(agentId);
            const due = last === null || now().getTime() - last >= everyMs;
            const shrinks = text.length < disk.length / 2;
            if (due || shrinks) await addVersion(agentId, disk);
          }
          await writeAtomic(file, text);
          return { ok: true, revision: revisionOf(text), conflict };
        } catch (error) {
          log("note save failed for " + agentId.slice(0, 8) + ": " + errorText(error));
          return { ok: false, revision: baseRevision, conflict: false, error: errorText(error) };
        }
      });
    },

    // Newest first.
    history(agentId: string): Promise<NoteVersion[]> {
      if (badId(agentId)) return Promise.resolve([]);
      return serial(agentId, async () => {
        const names = (await versionNames(agentId)).reverse();
        const out: NoteVersion[] = [];
        for (const name of names) {
          const text = (await readText(path.join(historyOf(agentId), name))) ?? "";
          const preview = text.replace(/\s+/g, " ").trim().slice(0, 80);
          out.push({ id: name.replace(/\.md$/, ""), at: stampToIso(name), chars: text.length, preview });
        }
        return out;
      });
    },

    // Brings back version `versionId`. The text on screen (and the disk text when it differs) is
    // kept as a version first.
    restore(agentId: string, versionId: string, currentText: string): Promise<RestoreResult> {
      const bad = badId(agentId) ?? (VERSION_FILE.test(versionId + ".md") ? null : "unknown version");
      if (bad) return Promise.resolve({ ok: false, text: "", revision: "", error: bad });
      return serial(agentId, async () => {
        try {
          const wanted = await readText(path.join(historyOf(agentId), versionId + ".md"));
          if (wanted === null) return { ok: false, text: "", revision: "", error: "that version is gone" };
          const file = fileOf(agentId);
          const disk = await readText(file);
          if (disk !== null && disk !== "" && disk !== currentText) await addVersion(agentId, disk);
          if (currentText !== "") await addVersion(agentId, currentText);
          await writeAtomic(file, wanted);
          log("note " + agentId.slice(0, 8) + ": version " + versionId + " restored");
          return { ok: true, text: wanted, revision: revisionOf(wanted) };
        } catch (error) {
          log("note restore failed for " + agentId.slice(0, 8) + ": " + errorText(error));
          return { ok: false, text: "", revision: "", error: errorText(error) };
        }
      });
    },
  };
}

export type NoteStore = ReturnType<typeof createNoteStore>;
