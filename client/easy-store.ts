// B3: the meeting point between the easy-output runtime (installed once in `contribute`) and the
// Cockpit view. The view reports the agent it shows as active and reads the "new" markers; the
// runtime borrows the view's toast for the switch's confirmation. Works without either side.
import { useCallback, useSyncExternalStore } from "react";
import { markerKey, type Marker, type ScreenAgent } from "./easy-gate";

type Listener = () => void;
type Toast = (message: string, error: boolean) => void;

let markerMap: ReadonlyMap<string, Marker> = new Map();
const markerListeners = new Set<Listener>();
let sidebar: ScreenAgent | undefined = undefined;
let sidebarSink: ((screen: ScreenAgent | undefined) => void) | null = null;
let toast: Toast | null = null;

export function setMarkers(next: ReadonlyMap<string, Marker>): void {
  if (next === markerMap) return;
  markerMap = next;
  for (const listener of markerListeners) listener();
}

function subscribeMarkers(listener: Listener): () => void {
  markerListeners.add(listener);
  return () => {
    markerListeners.delete(listener);
  };
}

export function readMarker(hostId: string, agentId: string): Marker | null {
  return markerMap.get(markerKey(hostId, agentId)) ?? null;
}

// The row's marker; re-renders the row only when its own marker changes.
export function usePendingMarker(hostId: string, agentId: string): Marker | null {
  const read = useCallback(() => readMarker(hostId, agentId), [hostId, agentId]);
  const marker = useSyncExternalStore(subscribeMarkers, read, read);
  return marker;
}

// The Cockpit view: the agent it shows as active, or undefined when the view unmounts.
export function reportSidebarScreen(screen: ScreenAgent | undefined): void {
  sidebar = screen;
  sidebarSink?.(screen);
}

export function connectSidebar(sink: (screen: ScreenAgent | undefined) => void): () => void {
  sidebarSink = sink;
  sink(sidebar);
  return () => {
    if (sidebarSink === sink) sidebarSink = null;
  };
}

export function setEasyToast(next: Toast | null): void {
  toast = next;
}

// Shows a short message when some Cockpit view is mounted; false when there is none.
export function easyToast(message: string, error = false): boolean {
  if (!toast) return false;
  try {
    toast(message, error);
    return true;
  } catch {
    return false;
  }
}
