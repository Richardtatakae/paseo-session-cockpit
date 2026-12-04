// N4: what a session is about, taken from its history (a timeline page read through the session's
// own handle, so server and Mac sessions alike). Only user and assistant messages are used; tool
// calls, reasoning and file contents never are. Everything is cut to the contract's caps here; the
// server cuts again. Pure, so node can test it.
import { SHORT_ANSWER_MAX, SHORT_MESSAGE_MAX, capText } from "../shared/contracts";

export interface TimelineEntryLike {
  item: { type: string; text?: unknown };
  timestamp?: string;
}

function textOf(entry: TimelineEntryLike): string {
  return typeof entry.item?.text === "string" ? entry.item.text : "";
}

const isUser = (entry: TimelineEntryLike) => entry.item?.type === "user_message";
const isAssistant = (entry: TimelineEntryLike) => entry.item?.type === "assistant_message";

// The assistant's words after entry `index` up to the next user message, joined, then capped.
function answerAfter(entries: readonly TimelineEntryLike[], index: number): string {
  const parts: string[] = [];
  let length = 0;
  for (let i = index + 1; i < entries.length && length <= SHORT_ANSWER_MAX; i += 1) {
    if (isUser(entries[i])) break;
    if (!isAssistant(entries[i])) continue;
    const text = textOf(entries[i]).trim();
    if (!text) continue;
    parts.push(text);
    length += text.length + 1;
  }
  return capText(parts.join(" "), SHORT_ANSWER_MAX);
}

// The first message and the start of its answer, from a page read from the start of the session.
// Null when the page has no user message with text.
export function firstExchange(entries: readonly TimelineEntryLike[]): { first: string; answer: string } | null {
  const index = entries.findIndex((entry) => isUser(entry) && capText(textOf(entry), SHORT_MESSAGE_MAX) !== "");
  if (index < 0) return null;
  return { first: capText(textOf(entries[index]), SHORT_MESSAGE_MAX), answer: answerAfter(entries, index) };
}

// The latest message and the start of its answer, from a page read from the end.
export function latestExchange(entries: readonly TimelineEntryLike[]): { latest: string; latestAnswer: string } | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (!isUser(entries[index])) continue;
    const latest = capText(textOf(entries[index]), SHORT_MESSAGE_MAX);
    if (!latest) continue;
    return { latest, latestAnswer: answerAfter(entries, index) };
  }
  return null;
}

// How many messages from the user came after a moment (ms), by the entries' own times.
export function userMessagesAfter(entries: readonly TimelineEntryLike[], since: number): number {
  let count = 0;
  for (const entry of entries) {
    if (!isUser(entry)) continue;
    const at = Date.parse(entry.timestamp ?? "");
    if (Number.isFinite(at) && at > since) count += 1;
  }
  return count;
}
