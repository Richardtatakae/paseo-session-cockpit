import { Platform } from "react-native";
import type { AgentRef } from "@getpaseo/plugin/client";

// Keys a/b/c set a grade on the row under the mouse (or the row last clicked, if nothing
// else was clicked since); 0 clears it; w parks / un-parks it (L9). Only a row that is on screen
// counts: a row in a folded section is not mounted, and a row that leaves the screen is
// forgotten (rowGone). Web and the desktop app only.

type Target = { reference: AgentRef; at: number };

let hovered: AgentRef | null = null;
let clicked: Target | null = null;
let lastPointerDown = 0;

export function rowHoverIn(reference: AgentRef) {
  hovered = reference;
}

export function rowHoverOut(reference: AgentRef) {
  if (hovered?.key === reference.key) hovered = null;
}

export function rowClicked(reference: AgentRef) {
  clicked = { reference, at: Date.now() + 1 };
}

// The row left the screen (unmounted, e.g. its section was folded): no key acts on it any more.
export function rowGone(reference: AgentRef) {
  if (hovered?.key === reference.key) hovered = null;
  if (clicked?.reference.key === reference.key) clicked = null;
}

function keyTarget(): AgentRef | null {
  if (hovered) return hovered;
  if (clicked && clicked.at > lastPointerDown) return clicked.reference;
  return null;
}

interface DomElement {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
  closest?(selector: string): unknown;
}

export function isTypingTarget(element: DomElement | null | undefined): boolean {
  if (!element) return false;
  const tag = (element.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable) return true;
  if (element.getAttribute?.("role") === "textbox") return true;
  return Boolean(element.closest?.("[contenteditable]:not([contenteditable='false'])"));
}

export type GradeKey = "A" | "B" | "C" | null;

// Key w. `toggle` answers whether the row could be parked or un-parked; if not, the key is left
// to the rest of the app.
export interface ParkKey {
  enabled(): boolean;
  toggle(reference: AgentRef): boolean;
}

// `enabled` is asked on every key press (F3), so switching the keys off needs no reinstall.
export function installGradeKeys(
  apply: (reference: AgentRef, grade: GradeKey) => void,
  log: (message: string) => void,
  enabled: () => boolean = () => true,
  park?: ParkKey,
): () => void {
  if (Platform.OS !== "web") return () => {};
  const scope = globalThis as unknown as {
    document?: {
      activeElement?: DomElement | null;
      hasFocus?(): boolean;
      addEventListener?(type: string, listener: (event: any) => void, capture?: boolean): void;
      removeEventListener?(type: string, listener: (event: any) => void, capture?: boolean): void;
    };
  };
  const doc = scope.document;
  if (!doc?.addEventListener || !doc.removeEventListener || typeof doc.hasFocus !== "function") {
    log("grade keys skipped: no document focus API here");
    return () => {};
  }
  const onPointerDown = () => {
    lastPointerDown = Date.now();
  };
  const onKeyDown = (event: any) => {
    if (!event || event.defaultPrevented || event.repeat || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    if (key === "w" && park) {
      if (!park.enabled()) return;
      if (!doc.hasFocus?.()) return;
      if (isTypingTarget(doc.activeElement) || isTypingTarget(event.target)) return;
      const target = keyTarget();
      if (!target || !park.toggle(target)) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const grade: GradeKey | undefined =
      key === "a" ? "A" : key === "b" ? "B" : key === "c" ? "C" : key === "0" ? null : undefined;
    if (grade === undefined) return;
    if (!enabled()) return;
    if (!doc.hasFocus?.()) return;
    if (isTypingTarget(doc.activeElement) || isTypingTarget(event.target)) return;
    const target = keyTarget();
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    apply(target, grade);
  };
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown, false);
  return () => {
    doc.removeEventListener?.("pointerdown", onPointerDown, true);
    doc.removeEventListener?.("keydown", onKeyDown, false);
    hovered = null;
    clicked = null;
  };
}

// Key N opens the "New session" launcher. Same guards as the grade keys: never while typing,
// with a modifier, on key repeat or without window focus. Web and the desktop app only. One
// listener per window, even if the plugin runs on several hosts: the listener is reference
// counted (added with the first registration, removed with the last disposal), and the
// registration made first answers the key, so disposing one instance never kills key N for
// the others.
const LAUNCHER_KEY_FLAG = "__sessionCockpitLauncherKey";

interface LauncherKeyInstance {
  open: () => void;
  enabled: () => boolean;
}
interface LauncherKeyShared {
  instances: LauncherKeyInstance[];
  remove: () => void;
}

export function installLauncherKey(
  open: () => void,
  log: (message: string) => void,
  enabled: () => boolean = () => true,
): () => void {
  if (Platform.OS !== "web") return () => {};
  const scope = globalThis as unknown as Record<string, unknown> & {
    document?: {
      activeElement?: DomElement | null;
      hasFocus?(): boolean;
      addEventListener?(type: string, listener: (event: any) => void, capture?: boolean): void;
      removeEventListener?(type: string, listener: (event: any) => void, capture?: boolean): void;
    };
  };
  const doc = scope.document;
  if (!doc?.addEventListener || !doc.removeEventListener || typeof doc.hasFocus !== "function") {
    log("launcher key skipped: no document focus API here");
    return () => {};
  }
  const instance: LauncherKeyInstance = { open, enabled };
  let shared = scope[LAUNCHER_KEY_FLAG] as LauncherKeyShared | undefined;
  if (shared) {
    shared.instances.push(instance);
  } else {
    const created: LauncherKeyShared = { instances: [instance], remove: () => {} };
    const onKeyDown = (event: any) => {
      const first = created.instances[0];
      if (!first) return;
      if (!event || event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
      if (key !== "n") return;
      if (!first.enabled()) return;
      if (!doc.hasFocus?.()) return;
      if (isTypingTarget(doc.activeElement) || isTypingTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      first.open();
    };
    doc.addEventListener("keydown", onKeyDown, false);
    created.remove = () => doc.removeEventListener?.("keydown", onKeyDown, false);
    scope[LAUNCHER_KEY_FLAG] = created;
    shared = created;
  }
  const mine = shared;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const at = mine.instances.indexOf(instance);
    if (at >= 0) mine.instances.splice(at, 1);
    if (mine.instances.length === 0) {
      mine.remove();
      if (scope[LAUNCHER_KEY_FLAG] === mine) delete scope[LAUNCHER_KEY_FLAG];
    }
  };
}
