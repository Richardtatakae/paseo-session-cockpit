// A hover tooltip on web and in the desktop app: there the view's node is the DOM element itself,
// so its `title` attribute shows as the browser's tooltip. Elsewhere it does nothing.
export function setDomTitle(node: unknown, text: string): void {
  const element = node as { setAttribute?: (name: string, value: string) => void } | null;
  if (element && typeof element.setAttribute === "function") element.setAttribute("title", text);
}
