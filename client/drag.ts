import { Platform } from "react-native";
import type { AgentRef } from "@getpaseo/plugin/client";
import { parkValue, type ListSection, type ParkValue } from "./model";

// L9: drag a waiting row onto the "Parked" section to park it, or onto "Working" to mark it as
// waiting on its helper; drag a parked or marked row onto "Waiting for you" to send it back, a
// marked row onto "Parked" to park it. Rows that really work cannot be dragged. Works on the DOM nodes
// behind the views (web and the desktop app only; the plugin API has none), in two ways:
// - plain browser drag and drop (draggable, dragstart, dragover, drop);
// - a pointer fallback for when the host window swallows browser drag and drop (reported on
//   29.11.2026 in the desktop app): once the mouse has moved DRAG_THRESHOLD pixels with the
//   button held and no browser drag has started, the row follows the pointer and the section
//   under it is found by its on-screen box.
// Whichever starts first wins. Best effort: when the nodes are not DOM elements, nothing is
// attached and the P button and key w remain.
//
// K7: a row can also be dropped on a category chip (the user's own pick). Chips take every row,
// also rows no section takes ("fixed": a session that really works); while a row is being
// dragged the chip row shows every category (see isDragging / subscribeDragging).

// Where a dragged row comes from: a waiting row, a parked row, a row marked "helper" that sits in
// Working, or a row only a category chip takes (K7).
export type DragFrom = "waiting" | "parked" | "working" | "fixed";

// A row may be dropped on a band when that moves it to another section.
export function dropAllowed(band: ListSection, from: DragFrom | null): boolean {
  if (band === "parked") return from === "waiting" || from === "working";
  if (band === "working") return from === "waiting";
  return from === "parked" || from === "working";
}

// What a drop writes under the park key: a value to put (Parked, Working) or null to remove it
// (Waiting for you). Undefined when the drop is not allowed.
export function dropValue(band: ListSection, from: DragFrom | null, now: Date): ParkValue | null | undefined {
  if (!dropAllowed(band, from)) return undefined;
  if (band === "waiting") return null;
  return parkValue(band === "working" ? "working" : "parked", now);
}

// The row being dragged right now. Kept here rather than in the browser's drag data, which
// cannot be read during dragover.
let dragging: { reference: AgentRef; from: DragFrom } | null = null;

// K7: whether a row is being dragged, for the chip row. Listeners hear about it a moment later,
// never inside the browser's dragstart (changing the page there can cancel the drag).
const dragListeners = new Set<() => void>();
let dragNotice: ReturnType<typeof setTimeout> | null = null;
let dragShown = false;

function setDragging(next: { reference: AgentRef; from: DragFrom } | null) {
  dragging = next;
  if (dragNotice !== null) return;
  dragNotice = setTimeout(() => {
    dragNotice = null;
    const now = dragging !== null;
    if (now === dragShown) return;
    dragShown = now;
    for (const listener of dragListeners) listener();
  }, 0);
}

export function isDragging(): boolean {
  return dragShown;
}

// G2: the row being dragged, once listeners have heard about it (null otherwise).
export function draggedRow(): { reference: AgentRef; from: DragFrom } | null {
  return dragShown ? dragging : null;
}

export function subscribeDragging(listener: () => void): () => void {
  dragListeners.add(listener);
  return () => {
    dragListeners.delete(listener);
  };
}

const DRAG_TYPE = "application/x-session-cockpit-row";

interface Listening {
  addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: any) => void, capture?: boolean): void;
}

interface DocLike extends Listening {
  body?: { style?: Record<string, string> } | null;
  getSelection?(): { removeAllRanges?(): void } | null;
}

interface DomNode extends Listening {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  contains?(other: unknown): boolean;
  style?: Record<string, string>;
  getBoundingClientRect?(): { left: number; top: number; right: number; bottom: number };
  ownerDocument?: DocLike | null;
}

function asDom(node: unknown): DomNode | null {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return null;
  const value = node as Partial<DomNode>;
  if (
    typeof value.addEventListener !== "function" ||
    typeof value.removeEventListener !== "function" ||
    typeof value.setAttribute !== "function" ||
    typeof value.removeAttribute !== "function"
  )
    return null;
  return value as DomNode;
}

// Pixels the mouse must move with the button held before the pointer fallback takes over. Above
// the browser's own drag threshold, so a working browser drag always starts first.
export const DRAG_THRESHOLD = 8;

// The drop targets on screen (sections and category chips), for the pointer fallback.
interface DropTarget {
  dom: DomNode;
  accepts(from: DragFrom, reference: AgentRef): boolean;
  light(on: boolean): void;
  onDrop(reference: AgentRef, from: DragFrom): void;
}
const targets = new Set<DropTarget>();

// The target under a point that takes a row from `from`, by on-screen box; null when none.
function targetAt(x: number, y: number, from: DragFrom, reference: AgentRef): DropTarget | null {
  for (const target of targets) {
    if (!target.accepts(from, reference)) continue;
    const box = target.dom.getBoundingClientRect?.();
    if (box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return target;
  }
  return null;
}

// After a pointer drag the button's release would also count as a click on the row (open the
// session). The next click, in this same turn of the event loop, is swallowed before the page
// sees it.
function swallowNextClick(doc: DocLike) {
  const swallow = (event: any) => {
    event?.stopPropagation?.();
    event?.preventDefault?.();
    doc.removeEventListener("click", swallow, true);
  };
  doc.addEventListener("click", swallow, true);
  setTimeout(() => doc.removeEventListener("click", swallow, true), 0);
}

// Makes a row draggable. `from` null (a running session, or a row being renamed) attaches nothing.
export function attachRowDrag(node: unknown, reference: AgentRef, from: DragFrom | null): () => void {
  const dom = from ? asDom(node) : null;
  if (!dom || !from) return () => {};
  const doc = dom.ownerDocument ?? null;

  // Pointer fallback: where the button went down, whether the row is following the pointer, and
  // which section is lit.
  let track: { id: unknown; x: number; y: number; active: boolean; over: DropTarget | null; cursor: string; select: string } | null = null;

  const stopTracking = () => {
    if (!track || !doc) return;
    const was = track;
    track = null;
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("pointerup", onUp, true);
    doc.removeEventListener("pointercancel", onCancel, true);
    was.over?.light(false);
    if (was.active) {
      const style = doc.body?.style;
      if (style) {
        style.cursor = was.cursor;
        style.userSelect = was.select;
      }
      if (dragging?.reference.key === reference.key) setDragging(null);
    }
  };
  const onDown = (event: any) => {
    // Left button only; touch keeps scrolling the list.
    if (!doc || (event?.button ?? 0) !== 0 || event?.pointerType === "touch") return;
    stopTracking();
    track = { id: event?.pointerId, x: event?.clientX ?? 0, y: event?.clientY ?? 0, active: false, over: null, cursor: "", select: "" };
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onCancel, true);
  };
  const onMove = (event: any) => {
    if (!track || event?.pointerId !== track.id) return;
    // Button no longer held (the release was missed, e.g. after a browser drag).
    if (typeof event?.buttons === "number" && (event.buttons & 1) === 0) return stopTracking();
    const x = event?.clientX ?? 0;
    const y = event?.clientY ?? 0;
    if (!track.active) {
      if (Math.hypot(x - track.x, y - track.y) < DRAG_THRESHOLD) return;
      track.active = true;
      setDragging({ reference, from });
      const style = doc?.body?.style;
      if (style) {
        track.cursor = style.cursor ?? "";
        track.select = style.userSelect ?? "";
        style.cursor = "grabbing";
        style.userSelect = "none";
      }
      doc?.getSelection?.()?.removeAllRanges?.();
    }
    const over = targetAt(x, y, from, reference);
    if (over !== track.over) {
      track.over?.light(false);
      over?.light(true);
      track.over = over;
    }
  };
  const onUp = (event: any) => {
    if (!track || event?.pointerId !== track.id) return;
    const active = track.active;
    const target = active ? targetAt(event?.clientX ?? 0, event?.clientY ?? 0, from, reference) : null;
    stopTracking();
    if (!active || !doc) return;
    swallowNextClick(doc);
    target?.onDrop(reference, from);
  };
  const onCancel = (event: any) => {
    if (track && event?.pointerId === track.id) stopTracking();
  };

  const onStart = (event: any) => {
    // The pointer fallback is already carrying the row: no second, browser drag.
    if (track?.active) {
      event?.preventDefault?.();
      return;
    }
    // Keep the drag to this row: a handler further up (for example a sortable list in the host
    // window) could otherwise cancel it.
    event?.stopPropagation?.();
    setDragging({ reference, from });
    try {
      event?.dataTransfer?.setData?.(DRAG_TYPE, reference.key);
      if (event?.dataTransfer) event.dataTransfer.effectAllowed = "move";
    } catch {
      // Some hosts refuse custom drag data; the module variable still carries the row.
    }
  };
  const onEnd = () => {
    if (dragging?.reference.key === reference.key) setDragging(null);
  };
  dom.setAttribute("draggable", "true");
  dom.addEventListener("dragstart", onStart);
  dom.addEventListener("dragend", onEnd);
  dom.addEventListener("pointerdown", onDown);
  return () => {
    dom.removeAttribute("draggable");
    dom.removeEventListener("dragstart", onStart);
    dom.removeEventListener("dragend", onEnd);
    dom.removeEventListener("pointerdown", onDown);
    stopTracking();
    onEnd();
  };
}

// Makes a section a drop target. It lights up while an allowed row is over it. G2: `acceptsRow`
// narrows it further (a status label of one grade takes only rows of that grade).
export function attachBandDrop(
  node: unknown,
  band: ListSection,
  onDrop: (reference: AgentRef, from: DragFrom) => void,
  acceptsRow: (reference: AgentRef) => boolean = () => true,
): () => void {
  const dom = asDom(node);
  if (!dom) return () => {};
  let lit = false;
  const light = (on: boolean) => {
    if (lit === on || !dom.style) return;
    lit = on;
    dom.style.outline = on ? "2px dashed currentColor" : "";
    dom.style.outlineOffset = on ? "-2px" : "";
  };
  const allowed = (from: DragFrom, reference: AgentRef) => dropAllowed(band, from) && acceptsRow(reference);
  const target: DropTarget = { dom, accepts: allowed, light, onDrop };
  targets.add(target);
  const onOver = (event: any) => {
    if (!dragging || !allowed(dragging.from, dragging.reference)) return;
    event?.preventDefault?.();
    if (event?.dataTransfer) event.dataTransfer.dropEffect = "move";
    light(true);
  };
  const onLeave = (event: any) => {
    if (event?.relatedTarget && dom.contains?.(event.relatedTarget)) return;
    light(false);
  };
  const onDropEvent = (event: any) => {
    light(false);
    const current = dragging;
    if (!current || !allowed(current.from, current.reference)) return;
    event?.preventDefault?.();
    setDragging(null);
    onDrop(current.reference, current.from);
  };
  dom.addEventListener("dragover", onOver);
  dom.addEventListener("dragenter", onOver);
  dom.addEventListener("dragleave", onLeave);
  dom.addEventListener("drop", onDropEvent);
  return () => {
    targets.delete(target);
    light(false);
    dom.removeEventListener("dragover", onOver);
    dom.removeEventListener("dragenter", onOver);
    dom.removeEventListener("dragleave", onLeave);
    dom.removeEventListener("drop", onDropEvent);
  };
}

// K7: makes a category chip a drop target for any dragged row. It lights up clearly (a thick
// outline in `color` and a slight lift) while a row is over it.
export function attachChipDrop(node: unknown, color: string, onDrop: (reference: AgentRef) => void): () => void {
  const dom = asDom(node);
  if (!dom) return () => {};
  let lit = false;
  const light = (on: boolean) => {
    if (lit === on || !dom.style) return;
    lit = on;
    dom.style.outline = on ? "2px solid " + color : "";
    dom.style.outlineOffset = on ? "1px" : "";
    dom.style.transform = on ? "scale(1.12)" : "";
  };
  const target: DropTarget = { dom, accepts: () => true, light, onDrop: (reference) => onDrop(reference) };
  targets.add(target);
  const onOver = (event: any) => {
    if (!dragging) return;
    event?.preventDefault?.();
    if (event?.dataTransfer) event.dataTransfer.dropEffect = "move";
    light(true);
  };
  const onLeave = (event: any) => {
    if (event?.relatedTarget && dom.contains?.(event.relatedTarget)) return;
    light(false);
  };
  const onDropEvent = (event: any) => {
    light(false);
    const current = dragging;
    if (!current) return;
    event?.preventDefault?.();
    setDragging(null);
    onDrop(current.reference);
  };
  dom.addEventListener("dragover", onOver);
  dom.addEventListener("dragenter", onOver);
  dom.addEventListener("dragleave", onLeave);
  dom.addEventListener("drop", onDropEvent);
  return () => {
    targets.delete(target);
    light(false);
    dom.removeEventListener("dragover", onOver);
    dom.removeEventListener("dragenter", onOver);
    dom.removeEventListener("dragleave", onLeave);
    dom.removeEventListener("drop", onDropEvent);
  };
}

// Close button (×): reports when the mouse enters or leaves a row, on the DOM node behind the
// row's view (mouseenter/mouseleave do not fire when moving between the row's own parts). Returns
// null when the node is not a DOM element (native app): then there is no hover and the × stays
// visible, dimmed.
export function attachRowHover(node: unknown, onChange: (inside: boolean) => void): (() => void) | null {
  const dom = asDom(node);
  if (!dom) return null;
  const enter = () => onChange(true);
  const leave = () => onChange(false);
  dom.addEventListener("mouseenter", enter);
  dom.addEventListener("mouseleave", leave);
  return () => {
    dom.removeEventListener("mouseenter", enter);
    dom.removeEventListener("mouseleave", leave);
  };
}
