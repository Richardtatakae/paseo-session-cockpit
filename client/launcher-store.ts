// The Cockpit sidebar view registers here while it is mounted, so the key N and the Command
// Center can open its launcher. Without a mounted view, callers fall back to the launcher screen.

type Opener = () => void;

const openers: Opener[] = [];

export function registerLauncher(open: Opener): () => void {
  openers.push(open);
  return () => {
    const index = openers.lastIndexOf(open);
    if (index >= 0) openers.splice(index, 1);
  };
}

// True if a mounted view took the request.
export function openLauncher(): boolean {
  const open = openers[openers.length - 1];
  if (!open) return false;
  open();
  return true;
}
