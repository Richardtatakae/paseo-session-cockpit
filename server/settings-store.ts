import fs from "node:fs";
import path from "node:path";
import { defaultSettings, mergeSettings, normalizeSettings, type CockpitSettings } from "../shared/settings";

export interface SettingsStore {
  load(): Promise<CockpitSettings>;
  update(patch: { look?: unknown; behaviour?: unknown; categories?: unknown; goals?: unknown }): Promise<CockpitSettings>;
}

// One JSON file, readable only by its owner. A save writes a temp file beside it and renames
// it over the old one, so a reader never sees half a file. Saves run one after another.
export function createSettingsStore(options: { file: string; log?: (message: string) => void }): SettingsStore {
  const file = options.file;
  const log = options.log ?? (() => {});
  let queue: Promise<unknown> = Promise.resolve();

  // Reads the file. A missing file (ENOENT) means defaults; a file that exists but cannot be
  // read or parsed throws, so a save never overwrites it with defaults.
  async function readStrict(): Promise<CockpitSettings> {
    let text: string;
    try {
      text = await fs.promises.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultSettings();
      throw new Error("settings file could not be read, not saving: " + String(error));
    }
    try {
      return normalizeSettings(JSON.parse(text));
    } catch {
      throw new Error("settings file is not valid JSON, not saving over it: " + file);
    }
  }

  // Showing settings never fails: an unreadable file shows defaults (and is logged).
  async function load(): Promise<CockpitSettings> {
    try {
      return await readStrict();
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
      return defaultSettings();
    }
  }

  async function save(settings: CockpitSettings): Promise<void> {
    const dir = path.dirname(file);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, "." + path.basename(file) + "." + process.pid + "." + Date.now() + ".tmp");
    try {
      const handle = await fs.promises.open(temp, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(settings, null, 2) + "\n", "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.promises.rename(temp, file);
      await fs.promises.chmod(file, 0o600);
    } catch (error) {
      await fs.promises.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  function update(patch: { look?: unknown; behaviour?: unknown; categories?: unknown; goals?: unknown }): Promise<CockpitSettings> {
    const run = queue.then(async () => {
      const next = mergeSettings(await readStrict(), patch);
      await save(next);
      return next;
    });
    queue = run.catch(() => {});
    return run;
  }

  return { load, update };
}
