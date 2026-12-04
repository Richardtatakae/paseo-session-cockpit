// B3: hands a batch of pages from the easy-output controller to the "show" screen. Only a screen
// gets `navigation.openBrowser` (the desktop app's browser pane), so the controller opens the screen
// with a batch id and the screen opens the pages in order. Pure apart from timers.
// With a placer (0.19 apps, `pane-right.ts`) each page then moves into the pane right of its chat.

export interface BatchItem {
  id: string;
  url: string;
  workspaceId: string;
  // The session the page belongs to: its chat's pane decides where the page goes.
  agentId?: string;
}

export interface BatchResult {
  id: string;
  opened: boolean;
  error?: string;
}

export type OpenBrowser = (input: { url: string; workspaceId: string }) => void;

export interface PagePlacer {
  prepare(target: { workspaceId: string; agentId?: string }): (() => void) | null;
}

// If the screen does not take the batch in this time, every page counts as not opened.
export const BATCH_TIMEOUT_MS = 8_000;

type Waiting = { items: BatchItem[]; resolve: (results: BatchResult[]) => void; timer: ReturnType<typeof setTimeout> };

const waiting = new Map<string, Waiting>();
let counter = 0;

export function queueBatch(items: readonly BatchItem[], timeoutMs = BATCH_TIMEOUT_MS): { batchId: string; done: Promise<BatchResult[]> } {
  counter += 1;
  const batchId = "b" + Date.now().toString(36) + "-" + counter;
  const done = new Promise<BatchResult[]>((resolve) => {
    const timer = setTimeout(() => {
      if (!waiting.delete(batchId)) return;
      resolve(items.map((item) => ({ id: item.id, opened: false, error: "the show screen did not open" })));
    }, timeoutMs);
    waiting.set(batchId, { items: [...items], resolve, timer });
  });
  return { batchId, done };
}

// The screen takes its batch once; a second mount with the same id gets null.
export function takeBatch(batchId: string): { items: BatchItem[]; finish: (results: BatchResult[]) => void } | null {
  const entry = waiting.get(batchId);
  if (!entry) return null;
  waiting.delete(batchId);
  clearTimeout(entry.timer);
  return { items: entry.items, finish: entry.resolve };
}

// Opens one page, then lets the placer move it. A placer error never counts against the page.
export function openOne(
  input: { url: string; workspaceId: string; agentId?: string },
  openBrowser: OpenBrowser,
  placer?: PagePlacer | null,
): void {
  let settle: (() => void) | null = null;
  try {
    settle = placer ? placer.prepare({ workspaceId: input.workspaceId, ...(input.agentId ? { agentId: input.agentId } : {}) }) : null;
  } catch {
    settle = null;
  }
  openBrowser({ url: input.url, workspaceId: input.workspaceId });
  try {
    settle?.();
  } catch {
    // The page is open; it just stays where openBrowser put it.
  }
}

// Opens each page in the given order. Never throws.
export function runBatch(
  items: readonly BatchItem[],
  openBrowser: OpenBrowser | null | undefined,
  placer?: PagePlacer | null,
): BatchResult[] {
  return items.map((item) => {
    if (!openBrowser) return { id: item.id, opened: false, error: "This app has no built-in browser pane." };
    if (!item.workspaceId) return { id: item.id, opened: false, error: "the session has no workspace" };
    try {
      openOne(item, openBrowser, placer);
      return { id: item.id, opened: true };
    } catch (error) {
      return { id: item.id, opened: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
