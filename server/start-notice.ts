// B2b (plan E5): a short notice appended to the instructions of the user's agents when a session
// opens, so they know pages reach the user by themselves and when to call `show`. Pure, no imports,
// so the Mac add-on can copy it.

export const START_NOTICE = [
  "You run inside Paseo; the user follows this session in the Paseo app.",
  "Viewable files you create or name with their path in your final answer (HTML, PDF, images) open for the user automatically.",
  "For a website or app you start, call the `show` tool with its URL (if you have no `show` tool, write the URL in your answer).",
  "Never open pages for other sessions.",
].join("\n");

// The agent's appended instructions with the notice added once.
export function withStartNotice(existing: readonly string[] | undefined): string[] {
  const list = Array.isArray(existing) ? existing.slice() : [];
  if (!list.includes(START_NOTICE)) list.push(START_NOTICE);
  return list;
}
