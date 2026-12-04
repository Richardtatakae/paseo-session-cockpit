// Easy output (B2): an agent's answer text (Markdown-ish) becomes one self-contained, readable
// HTML page. Pure: no imports, no I/O, no model calls, so node can test it and the server can run
// it after every turn in milliseconds.
//
// Safety: every piece of agent text is HTML-escaped. Raw HTML in the answer is shown as text,
// never passed through. Links survive only for http(s) URLs. The page carries no script and loads
// nothing (inline CSS only).

export const EASY_MIN_LINES = 5;
// Longer input is cut; an answer this long is far beyond anything readable anyway.
export const EASY_INPUT_MAX = 400_000;
const MAX_DEPTH = 8;
const TITLE_MAX = 90;

// Placeholders for already-rendered inline pieces. Input never contains these characters (they
// are stripped first), so agent text cannot forge one.
const OPEN = "";
const CLOSE = "";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clean(text: string): string {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-]/g, "")
    .slice(0, EASY_INPUT_MAX);
}

// Lines that carry something (D3: fewer than EASY_MIN_LINES means "stays chat only").
export function contentLineCount(text: string): number {
  let count = 0;
  for (const line of String(text ?? "").split(/\r\n|\r|\n/)) if (line.trim() !== "") count += 1;
  return count;
}

// Only http and https, as a normalised absolute URL; anything else (javascript:, data:, file:,
// relative paths) gives null and the link text is shown without a link.
export function safeHref(raw: string): string | null {
  const value = String(raw ?? "").trim().replace(/^<(.*)>$/, "$1");
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

function trimUrlTail(url: string): string {
  let value = url;
  for (;;) {
    const last = value.slice(-1);
    if (/[.,;:!?'"*_]/.test(last)) value = value.slice(0, -1);
    else if (last === ")" && (value.match(/\(/g) ?? []).length < (value.match(/\)/g) ?? []).length) value = value.slice(0, -1);
    else return value;
  }
}

function link(href: string, inner: string): string {
  return '<a href="' + escapeHtml(href) + '" rel="noreferrer noopener">' + inner + "</a>";
}

function renderInline(raw: string, allowLinks = true): string {
  const slots: string[] = [];
  const hold = (html: string) => OPEN + (slots.push(html) - 1) + CLOSE;
  let text = raw;
  // Code spans first: nothing inside them is formatted.
  text = text.replace(/(`+)([\s\S]+?)\1(?!`)/g, (_m, _ticks: string, code: string) =>
    hold("<code>" + escapeHtml(code.replace(/^ (.*) $/s, "$1")) + "</code>"),
  );
  if (allowLinks) {
    text = text.replace(
      /\[([^\[\]\n]{0,500})\]\(\s*(<[^<>\n]{1,2000}>|[^\s()]{1,2000}(?:\([^\s()]{0,200}\)[^\s()]{0,200})?)(?:\s+"[^"\n]{0,300}")?\s*\)/g,
      (_m, label: string, target: string) => {
        const inner = renderInline(label, false) || escapeHtml(target);
        const href = safeHref(target);
        return hold(href ? link(href, inner) : inner);
      },
    );
    text = text.replace(/<(https?:\/\/[^\s<>]{1,2000})>/gi, (match, url: string) => {
      const href = safeHref(url);
      return href ? hold(link(href, escapeHtml(url))) : match;
    });
    text = text.replace(/\bhttps?:\/\/[^\s<>"'`]{1,2000}/gi, (match) => {
      const url = trimUrlTail(match);
      const href = safeHref(url);
      if (!href) return match;
      return hold(link(href, escapeHtml(url))) + match.slice(url.length);
    });
  }
  let html = escapeHtml(text);
  html = html
    // Spans are bounded so a paragraph full of stray markers stays linear.
    .replace(/\*\*(?=\S)([\s\S]{0,2000}?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([\s\S]{0,2000}?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/~~(?=\S)([\s\S]{0,2000}?\S)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]{0,2000}?[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]{0,2000}?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
    .replace(/(?: {2,}|\\)\n/g, "<br>")
    .replace(/\n/g, " ");
  return html.replace(/(\d+)/g, (_m, index: string) => slots[Number(index)] ?? "");
}

// Rough visible text of a Markdown line: markers and formatting characters removed.
export function plainText(raw: string): string {
  return String(raw ?? "")
    .replace(/!?\[([^\[\]\n]{0,500})\]\([^()\n]{0,2000}\)/g, "$1")
    .replace(/[`*_~#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

type BoxKind = "warn" | "check" | "question";

const WARN_WORDS =
  /^(achtung|warnung|vorsicht|wichtig|fehler|gefahr|risiko|hinweis|warning|caution|important|danger|error|heads-up)\b/i;
const CHECK_WORDS = /^(checkpoint|freigabe|approval|c[1-8])\b/i;
const QUESTION_WORDS = /^(frage|question|offene frage)\b/i;

// Warnings, checkpoint lines and questions to the reader get a tinted box.
export function boxKind(raw: string): BoxKind | null {
  const text = plainText(raw).replace(/^[\s\-–—:!⚠️❗🛑]+/u, "");
  if (!text) return null;
  if (WARN_WORDS.test(text)) return "warn";
  if (CHECK_WORDS.test(text)) return "check";
  if (QUESTION_WORDS.test(text) || /\?["'»“”)]*$/.test(text)) return "question";
  return null;
}

const BOX_LABEL: Record<BoxKind, string> = { warn: "Achtung", check: "Checkpoint", question: "Frage" };

function box(kind: BoxKind, raw: string, inner: string): string {
  const text = plainText(raw);
  const named =
    (kind === "warn" && WARN_WORDS.test(text)) ||
    (kind === "check" && /^(checkpoint|freigabe|approval)\b/i.test(text));
  const label = named ? "" : '<p class="box-label">' + BOX_LABEL[kind] + "</p>";
  return '<div class="box box-' + kind + '" role="note">' + label + inner + "</div>";
}

const ABBREVIATION = /(?:^|[\s(])(?:z\.\s?B|d\.\s?h|u\.\s?a|o\.\s?ä|bzw|ca|vgl|Nr|bspw|ggf|evtl|inkl|usw|Dr|Abs|e\.g|i\.e|vs|S)\.$/i;

// The first sentence of a paragraph, for the lead. Skips stops inside code spans, inside a
// link's brackets, after common abbreviations and after numbers ("3. Dezember", "1.5").
export function splitFirstSentence(raw: string): [string, string] {
  const stop = /[.!?…]["'»“”)*_]*(?=\s+\S)/g;
  let match: RegExpExecArray | null;
  while ((match = stop.exec(raw))) {
    const end = match.index + match[0].length;
    const before = raw.slice(0, end);
    if ((before.match(/`/g) ?? []).length % 2 === 1) continue;
    if ((before.match(/\[/g) ?? []).length > (before.match(/\]/g) ?? []).length) continue;
    if ((before.match(/\(/g) ?? []).length > (before.match(/\)/g) ?? []).length) continue;
    if (ABBREVIATION.test(before)) continue;
    if (/\d\.$/.test(before)) continue;
    return [before.trim(), raw.slice(end).trim()];
  }
  return [raw.trim(), ""];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const LIST = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const TABLE_RULE = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

function isTableStart(lines: string[], index: number): boolean {
  const head = lines[index];
  const rule = lines[index + 1];
  return head !== undefined && rule !== undefined && head.includes("|") && rule.includes("|") && TABLE_RULE.test(rule);
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    (LIST.test(line) && (LIST.exec(line)?.[3] ?? "") !== "") ||
    isTableStart(lines, index)
  );
}

function splitRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  return value.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function renderTable(lines: string[]): string {
  const head = splitRow(lines[0]);
  const aligns = splitRow(lines[1]).map((cell) =>
    cell.startsWith(":") && cell.endsWith(":") ? "al-c" : cell.endsWith(":") ? "al-r" : "",
  );
  const cell = (tag: string, value: string, index: number) =>
    "<" + tag + (aligns[index] ? ' class="' + aligns[index] + '"' : "") + ">" + renderInline(value) + "</" + tag + ">";
  let html = '<div class="table"><table><thead><tr>' + head.map((value, i) => cell("th", value, i)).join("") + "</tr></thead>";
  const rows = lines.slice(2).map(splitRow);
  if (rows.length) {
    html += "<tbody>";
    for (const row of rows) {
      html += "<tr>" + head.map((_h, i) => cell("td", row[i] ?? "", i)).join("") + "</tr>";
    }
    html += "</tbody>";
  }
  return html + "</table></div>";
}

interface Context {
  depth: number;
  // Lead (first sentence prominent) is given to the first block of the answer once.
  leadOpen: boolean;
}

function indentOf(line: string): number {
  return (/^ */.exec(line)?.[0].length ?? 0);
}

function renderList(lines: string[], start: number, ctx: Context): { html: string; next: number } {
  const first = LIST.exec(lines[start])!;
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: { head: string; body: string[] }[] = [];
  let i = start;
  let blank = false;
  while (i < lines.length) {
    const line = lines[i];
    const match = LIST.exec(line);
    if (match && match[1].length <= base + 1) {
      if (/\d/.test(match[2]) !== ordered) break;
      items.push({ head: match[3] ?? "", body: [] });
      blank = false;
      i += 1;
      continue;
    }
    if (line.trim() === "") {
      let next = i + 1;
      while (next < lines.length && lines[next].trim() === "") next += 1;
      if (next >= lines.length) break;
      const after = lines[next];
      const sibling = LIST.exec(after);
      if (indentOf(after) > base || (sibling && sibling[1].length <= base + 1 && /\d/.test(sibling[2]) === ordered)) {
        items[items.length - 1].body.push("");
        blank = true;
        i += 1;
        continue;
      }
      break;
    }
    const item = items[items.length - 1];
    if (indentOf(line) > base) {
      const cut = Math.min(indentOf(line), base + (ordered ? 3 : 2));
      item.body.push(line.slice(cut));
      i += 1;
      continue;
    }
    if (!blank && item.body.length === 0 && !startsBlock(lines, i)) {
      item.head += "\n" + line.trim();
      i += 1;
      continue;
    }
    break;
  }
  const tag = ordered ? "ol" : "ul";
  const number = ordered ? parseInt(first[2], 10) : 1;
  let html = "<" + tag + (ordered && number !== 1 ? ' start="' + number + '"' : "") + ">";
  for (const item of items) {
    let head = item.head;
    let check = "";
    const task = /^\[([ xX])\][ \t]+/.exec(head);
    if (task) {
      check = task[1] === " " ? "☐ " : "☑ ";
      head = head.slice(task[0].length);
    }
    const inner = ctx.depth < MAX_DEPTH ? renderBlocks(item.body, { depth: ctx.depth + 1, leadOpen: false }) : "";
    html += "<li>" + check + renderInline(head) + inner + "</li>";
  }
  return { html: html + "</" + tag + ">", next: i };
}

function renderParagraph(raw: string, ctx: Context): string {
  const kind = boxKind(raw);
  const lead = ctx.leadOpen && ctx.depth === 0;
  ctx.leadOpen = false;
  if (kind) return box(kind, raw, "<p>" + renderInline(raw) + "</p>");
  if (!lead) return "<p>" + renderInline(raw) + "</p>";
  const [first, rest] = splitFirstSentence(raw);
  return '<p class="lead">' + renderInline(first) + "</p>" + (rest ? "<p>" + renderInline(rest) + "</p>" : "");
}

function renderBlocks(lines: string[], ctx: Context): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const closing = new RegExp("^ {0,3}" + (marker[0] === "`" ? "`" : "~") + "{" + marker.length + ",}[ \\t]*$");
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !closing.test(lines[i])) code.push(lines[i++]);
      i += 1;
      out.push("<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>");
      ctx.leadOpen = false;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push("<h" + level + ">" + renderInline(heading[2]) + "</h" + level + ">");
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }
    if (isTableStart(lines, i)) {
      const rows = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) rows.push(lines[i++]);
      out.push(renderTable(rows));
      ctx.leadOpen = false;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      const kind = boxKind(inner.find((text) => text.trim() !== "") ?? "");
      const body =
        ctx.depth < MAX_DEPTH
          ? renderBlocks(inner, { depth: ctx.depth + 1, leadOpen: false })
          : "<p>" + renderInline(inner.join("\n")) + "</p>";
      out.push(kind ? box(kind, inner.join(" "), body) : "<blockquote>" + body + "</blockquote>");
      ctx.leadOpen = false;
      continue;
    }
    const item = LIST.exec(line);
    if (item && (item[3] ?? "") !== "") {
      const list = renderList(lines, i, ctx);
      out.push(list.html);
      i = list.next;
      ctx.leadOpen = false;
      continue;
    }
    const para = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines, i)) {
      para.push(lines[i].replace(/^[ \t]+/, ""));
      i += 1;
    }
    out.push(renderParagraph(para.join("\n"), ctx));
  }
  return out.join("\n");
}

// The answer's body as HTML (no page around it).
export function markdownToHtml(text: string): string {
  return renderBlocks(clean(text).split("\n"), { depth: 0, leadOpen: true });
}

// A short plain title: the first heading if the answer opens with one, else its first sentence.
export function pageTitle(text: string): string {
  const lines = clean(text).split("\n").filter((line) => line.trim() !== "");
  let title = "";
  for (const line of lines) {
    if (FENCE.test(line)) break;
    const heading = HEADING.exec(line);
    const raw = heading ? heading[2] : splitFirstSentence(line.replace(/^ *(?:[-*+]|\d{1,9}[.)])[ \t]+/, ""))[0];
    title = plainText(raw);
    if (title) break;
  }
  if (!title) return "Antwort";
  const chars = Array.from(title);
  return chars.length > TITLE_MAX ? chars.slice(0, TITLE_MAX - 1).join("").trimEnd() + "…" : title;
}

function guessLang(text: string): "de" | "en" {
  const words = text.toLowerCase().match(/[a-zäöüß]+/g) ?? [];
  let de = 0;
  let en = 0;
  for (const word of words.slice(0, 2000)) {
    if (/^(der|die|das|und|ist|nicht|ich|du|wir|mit|für|auf|ein|eine|zu|den|dem|es|sich)$/.test(word)) de += 1;
    else if (/^(the|and|is|not|of|to|you|we|with|for|on|a|an|it|this|that|are)$/.test(word)) en += 1;
  }
  return en > de ? "en" : "de";
}

export const EASY_CSS = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1d1b;--mut:#5f5d57;--line:#e3e0d7;--code:#f1efe8;--link:#0b57c2;--warn:#b45309;--warn-bg:#fff4e5;--q:#1d4ed8;--q-bg:#eef4ff;--chk:#7c3aed;--chk-bg:#f5f0ff}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#e8e7e3;--mut:#a5a29a;--line:#34343a;--code:#232327;--link:#8ab8ff;--warn:#f59e0b;--warn-bg:#2b2112;--q:#8ab8ff;--q-bg:#172033;--chk:#c4a7ff;--chk-bg:#221a33}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:18px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:break-word}
main{max-width:46rem;margin:0 auto;padding:2.25rem 1.25rem 4rem}
main>:first-child{margin-top:0}
.lead{font-size:1.3rem;line-height:1.45;font-weight:600;margin:0 0 1.2rem}
p{margin:0 0 1rem}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.9rem 0 .6rem}
h1{font-size:1.5rem}h2{font-size:1.25rem}h3{font-size:1.1rem}h4,h5,h6{font-size:1rem}
ul,ol{padding-left:1.4rem;margin:0 0 1rem}li{margin:.35rem 0}li>p{margin:.35rem 0}li>ul,li>ol{margin:.3rem 0}
code{font:.88em/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);padding:.1em .35em;border-radius:4px}
pre{background:var(--code);padding:.9rem 1rem;border-radius:8px;overflow-x:auto;margin:0 0 1rem}
pre code{padding:0;background:none;font-size:.85rem;white-space:pre}
a{color:var(--link);text-underline-offset:2px}
blockquote{margin:0 0 1rem;padding:.2rem 0 .2rem 1rem;border-left:3px solid var(--line);color:var(--mut)}
hr{border:0;border-top:1px solid var(--line);margin:2rem 0}
.table{overflow-x:auto;margin:0 0 1rem}
table{border-collapse:collapse;width:100%;font-size:.95rem}
th,td{border-bottom:1px solid var(--line);padding:.45rem .6rem;text-align:left;vertical-align:top}
th{font-weight:600}.al-c{text-align:center}.al-r{text-align:right}
.box{border-left:4px solid var(--warn);background:var(--warn-bg);border-radius:6px;padding:.75rem 1rem;margin:0 0 1rem}
.box>:last-child,.box>:last-child>:last-child{margin-bottom:0}
.box-question{border-color:var(--q);background:var(--q-bg)}
.box-check{border-color:var(--chk);background:var(--chk-bg)}
.box-label{font-size:.78rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;margin:0 0 .25rem}
footer{margin-top:3rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--mut);font-size:.85rem}
`.trim();

// Same policy as the server's header, so a saved copy stays inert too.
export const EASY_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export interface EasyPage {
  html: string;
  title: string;
}

// The whole page. `footer` is plain text (escaped here), e.g. time and session name.
export function renderEasyPage(text: string, options: { footer?: string } = {}): EasyPage {
  const source = clean(text);
  const title = pageTitle(source);
  const footer = options.footer ? "<footer>" + escapeHtml(clean(options.footer).replace(/\s+/g, " ").trim()) + "</footer>" : "";
  const html =
    '<!doctype html><html lang="' +
    guessLang(source) +
    '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="' +
    escapeHtml(EASY_PAGE_CSP) +
    '"><title>' +
    escapeHtml(title) +
    "</title><style>" +
    EASY_CSS +
    "</style></head><body><main>\n" +
    markdownToHtml(source) +
    "\n" +
    footer +
    "</main></body></html>\n";
  return { html, title };
}
