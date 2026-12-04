// F5: checks a favourite folder typed on the settings page. Pure, so node tests can use it.
import { expandHome, macHome, rootDir } from "../shared/local-config";
import { cleanFavouritePath } from "../shared/settings";
import { resolveFolderInput } from "./launcher-model";

// A typed favourite path for a computer, or an error in plain words. On this server it must lie
// inside the root when one is set (a path relative to the root is fine); without a root "~/" means
// this server's home. On the second computer "~/" means its home.
export function favouriteInput(raw: string, kind: "server" | "mac"): { ok: true; path: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: "Type a folder first." };
  if (kind === "server") {
    const root = rootDir();
    const resolved = resolveFolderInput(root ? value : expandHome(value), root);
    if (!resolved.ok) return resolved;
    const path = cleanFavouritePath(resolved.path);
    return path ? { ok: true, path } : { ok: false, error: "That folder path is not valid." };
  }
  const expanded = expandHome(value, macHome());
  if (!expanded.startsWith("/")) return { ok: false, error: "Type the full path, starting with / or ~/." };
  const path = cleanFavouritePath(expanded);
  return path ? { ok: true, path } : { ok: false, error: "That folder path is not valid." };
}
