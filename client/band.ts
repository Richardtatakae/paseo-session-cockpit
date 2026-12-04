// Colours for the section header bands. The theme's warning colour is a muted brown and its
// accent changes from theme to theme, so neither is a dependable amber or blue. Parked is grey. These pairs
// keep a contrast of at least 5:1 (WCAG) in light and dark mode.

export type Section = "waiting" | "working" | "parked";
export interface Band {
  background: string;
  foreground: string;
}

const BANDS: Record<"light" | "dark", Record<Section, Band>> = {
  light: {
    waiting: { background: "#f59e0b", foreground: "#1c1917" },
    working: { background: "#dbeafe", foreground: "#1e3a8a" },
    parked: { background: "#e5e7eb", foreground: "#374151" },
  },
  dark: {
    waiting: { background: "#d97706", foreground: "#1c1917" },
    working: { background: "#1e3a8a", foreground: "#dbeafe" },
    parked: { background: "#374151", foreground: "#e5e7eb" },
  },
};

// The red, green and blue parts (0-255) of #rgb, #rgba, #rrggbb, #rrggbbaa or rgb()/rgba(); null
// otherwise.
export function parseRgb(color: string): [number, number, number] | null {
  const value = color.trim().toLowerCase();
  let rgb: number[] | null = null;
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4)
      rgb = [0, 1, 2].map((i) => parseInt(digits[i] + digits[i], 16));
    else if (digits.length === 6 || digits.length === 8)
      rgb = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
  } else {
    const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(value);
    if (fn) rgb = [fn[1], fn[2], fn[3]].map((part) => Math.min(255, Number(part)));
  }
  return rgb ? [rgb[0], rgb[1], rgb[2]] : null;
}

// `color` laid over `base` at the given strength (0 = base, 1 = color), as #rrggbb. Null when
// either colour cannot be read.
export function mixColors(color: string, base: string, strength: number): string | null {
  const top = parseRgb(color);
  const under = parseRgb(base);
  if (!top || !under) return null;
  const t = Math.min(1, Math.max(0, strength));
  return (
    "#" +
    [0, 1, 2]
      .map((i) => Math.round(under[i] + (top[i] - under[i]) * t).toString(16).padStart(2, "0"))
      .join("")
  );
}

// Relative luminance (WCAG) of a colour parseRgb reads; null otherwise.
export function luminance(color: string): number | null {
  const rgb = parseRgb(color);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const la = luminance(a) ?? 0;
  const lb = luminance(b) ?? 0;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// The theme carries no light/dark flag: judge by the background, else by the text colour.
export function isDarkTheme(surface: string, foreground: string): boolean {
  const back = luminance(surface);
  if (back !== null) return back < 0.179;
  const text = luminance(foreground);
  return text !== null && text > 0.179;
}

export function sectionBand(section: Section, surface: string, foreground: string): Band {
  return BANDS[isDarkTheme(surface, foreground) ? "dark" : "light"][section];
}
