// N1/N3: one scratch note per chat. The note lives on this server as
// `<notes folder>/<agentId>.md` (the notes folder is `<root>/session-notes`, or `session-notes` in
// the add-on's data folder when no root is set); earlier versions under `history/<agentId>/`.
// The app reads and writes it only through these calls; sessions learn the path at start.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const NOTE_TEXT_MAX = 1_000_000;
export const NOTE_HISTORY_KEEP = 30;
export const NOTE_HISTORY_EVERY_MS = 10 * 60 * 1000;
// The panel's id as registered (bare) and as the layout reports it (qualified).
export const NOTES_PANEL_ID = "notes";
export const NOTES_PANEL_QUALIFIED = "session-cockpit/notes";

// Agent ids become file names: letters, digits, "-" and "_" only, so no path can escape the folder.
const NOTE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isNoteId(value: unknown): value is string {
  return typeof value === "string" && NOTE_ID.test(value);
}

export function notePath(agentId: string, dir: string): string {
  return dir + "/" + agentId + ".md";
}

// The one line each session the Cockpit covers gets at start (N3).
export function noteHint(agentId: string, dir: string): string {
  return (
    "This chat's scratch note is " +
    notePath(agentId, dir) +
    "; do not read it unless the user asks; write to it only when the user says so."
  );
}

const agentId = z.string().regex(NOTE_ID);
// Content hash of the file as last seen; "" when there was no file.
const revision = z.string().max(80);

export const loadNoteRpc = defineRpc({
  name: "notes.load",
  input: z.object({ agentId }),
  output: z.object({
    ok: z.boolean(),
    path: z.string(),
    text: z.string(),
    revision,
    error: z.string().optional(),
  }),
});

export const saveNoteRpc = defineRpc({
  name: "notes.save",
  input: z.object({ agentId, text: z.string().max(NOTE_TEXT_MAX), baseRevision: revision }),
  output: z.object({
    ok: z.boolean(),
    revision,
    // The file had changed on disk since `baseRevision`; that version was kept under history.
    conflict: z.boolean(),
    error: z.string().optional(),
  }),
});

export const noteVersionSchema = z.object({
  id: z.string(),
  at: z.string(),
  chars: z.number(),
  preview: z.string(),
});
export type NoteVersion = z.infer<typeof noteVersionSchema>;

export const noteHistoryRpc = defineRpc({
  name: "notes.history",
  input: z.object({ agentId }),
  output: z.object({ versions: z.array(noteVersionSchema) }),
});

export const restoreNoteRpc = defineRpc({
  name: "notes.restore",
  input: z.object({ agentId, versionId: z.string().max(80), currentText: z.string().max(NOTE_TEXT_MAX) }),
  output: z.object({
    ok: z.boolean(),
    text: z.string(),
    revision,
    error: z.string().optional(),
  }),
});

// The agent's appended instructions with its note line added once (an older note line is replaced).
export function withNoteHint(existing: readonly string[] | undefined, agentId: string, dir: string): string[] {
  const list = (Array.isArray(existing) ? existing : []).filter(
    (entry) => !(typeof entry === "string" && entry.startsWith("This chat's scratch note is ")),
  );
  if (isNoteId(agentId)) list.push(noteHint(agentId, dir));
  return list;
}
