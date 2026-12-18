import { createHash } from "node:crypto";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";

// What a meeting's note says: its file name, the properties Yogurt owns and its text. Pure, so it is tested on its own.

export type Meeting = {
  id: string;
  title: string;
  start: string;
  attendees: Array<{ name: string }>;
  folders: Array<{ id?: string; name: string }>;
  link?: string;
  recording?: boolean;
};

/** The properties Yogurt writes. Every other property in a note is the person's and is never touched. */
type Own = { "yogurt-id": string; date: string; attendees: string[]; folders: string[] };

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function meetingDay(start: string): string {
  const date = new Date(start);
  return Number.isFinite(date.getTime()) ? day(date) : "";
}

export function ownProperties(m: Meeting): Own {
  const d = new Date(m.start);
  return {
    "yogurt-id": m.id,
    // Obsidian's own date-and-time property format, in this computer's time
    date: `${day(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
    attendees: m.attendees.map((a) => a.name.trim()).filter(Boolean),
    folders: m.folders.map((f) => f.name),
  };
}

/** "<title> <day>": nothing a file name can't hold, nor what breaks an Obsidian link ([ ] # ^ |) */
export function noteName(title: string, start: string): string {
  const clean = title
    // eslint-disable-next-line no-control-regex -- Filesystem names cannot contain control characters.
    .replace(/[\\/:*?"<>|[\]#^\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  // cut by whole characters, never through an emoji
  // Reserve room for the date, extension, and a collision suffix within 255 UTF-8 bytes.
  let short = "";
  for (const character of Array.from(clean).slice(0, 80)) {
    if (Buffer.byteLength(short + character) > 220) break;
    short += character;
  }
  short = short.trim();
  return `${short || "Meeting"} ${day(new Date(start))}`;
}

/** The first path in the folder no other file has. taken: every path in the vault, lowercase (Mac and Windows ignore case). */
export function freePath(folder: string, stem: string, taken: Set<string>): string {
  for (let i = 1; ; i++) {
    const path = `${folder ? `${folder}/` : ""}${stem}${i === 1 ? "" : ` (${i})`}.md`;
    if (!taken.has(path.toLowerCase())) return path;
  }
}

/**
 * Export Markdown's text, without its transcript unless asked for. The transcript is always last: a heading, then a
 * speaker in bold with a time, like "**Dana Lund** (0:04)". The heading is in Yogurt's language, so it is found by that shape.
 */
export function noteBody(markdown: string, includeTranscript: boolean): string {
  // no title heading: Obsidian already shows the file name, which is the title, above the note
  const exported = markdown.replace(/\r\n/g, "\n").replace(/^# [^\n]*\n+/, "");
  if (includeTranscript) return exported;
  const starts = [...exported.matchAll(/(?:^|\n)## [^\n]+\n\n\*\*[^\n]+\*\* \(\d+:\d\d(?::\d\d)?\)(?:\n|$)/g)];
  const at = starts.at(-1)?.index;
  return at === undefined ? exported : exported.slice(0, at);
}

const keys = ["yogurt-id", "date", "attendees", "folders"] as const;
function scalar(value: string) {
  // Quote anything that could be interpreted as YAML syntax or a non-string scalar.
  // eslint-disable-next-line no-control-regex -- Control characters require YAML escaping.
  if (!value || /^[\s\-?:,[\]{}#&*!|>'"%@`]|\s$|: | #|:$|[\u0000-\u001f\u007f]/.test(value) ||
      /^(yes|no|on|off)$/i.test(value)) return JSON.stringify(value);
  const parsed = parseDocument(value);
  return parsed.errors.length === 0 && isScalar(parsed.contents) && parsed.contents.value === value
    ? value
    : JSON.stringify(value);
}
const inlineValue = (value: Own[keyof Own]) => JSON.stringify(value);

function newProperty(key: keyof Own, value: Own[keyof Own], indent = ""): string {
  if (Array.isArray(value) && value.length) {
    return `${indent}${key}:\n${value.map((item) => `${indent}  - ${scalar(item)}\n`).join("")}`;
  }
  return `${indent}${key}: ${typeof value === "string" ? (key === "date" ? value : scalar(value)) : inlineValue(value)}\n`;
}

function frontMatter(text: string) {
  const match = /^(\uFEFF?---[ \t]*\r?\n)((?:[\s\S]*?\r?\n)?)(---[ \t]*(?:\r?\n|$))/.exec(text);
  if (!match) return;
  return { open: match[1], yaml: match[2], close: match[3], body: text.slice(match[0].length) };
}

/** Read the ID when Obsidian hasn't indexed the note yet. */
export function yogurtIdOf(text: string): string | undefined {
  const front = frontMatter(text);
  if (!front) return;
  const doc = parseDocument(front.yaml);
  const id = doc.get("yogurt-id");
  if (typeof id === "string" || typeof id === "number") return String(id);
}

function updateProperties(source: string, own: Own, eol: string): string | undefined {
  const doc = parseDocument(source);
  const map = doc.contents;
  if (doc.errors.length) return;
  if (!map) return source + keys.map((key) => newProperty(key, own[key])).join("").replaceAll("\n", eol);
  if (!isMap(map)) return;

  // Use YAML's ranges to replace managed values without reserializing the user's YAML.
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const missing: Array<keyof Own> = [];
  for (const key of keys) {
    const pair = map.items.find((item) => isScalar(item.key) && item.key.value === key);
    if (!pair) {
      missing.push(key);
      continue;
    }
    const node = pair.value;
    const value = own[key];
    if (!node?.range) return;
    if (isScalar(node) && node.value === value) continue;
    if (Array.isArray(value) && isSeq(node) && node.items.length === value.length &&
        node.items.every((item, index) => isScalar(item) && item.value === value[index])) continue;

    const [start, end] = node.range;
    const previous = source.slice(start, end);
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const prefix = source.slice(lineStart, start);
    let text = key === "date" ? own.date : inlineValue(value);
    if (!map.flow && typeof value === "string" && key !== "date") text = scalar(value);
    if (isSeq(node) && !node.flow && Array.isArray(value)) {
      if (value.length) text = value.map((item) => `- ${scalar(item)}`).join(eol + prefix);
      else if (!prefix) text = "  " + text;
    }
    if (!previous && source[start - 1] === ":") text = " " + text;
    if (previous.endsWith("\n")) text += eol;
    edits.push({ start, end, text });
  }

  if (missing.length && map.flow) {
    // Flow mappings can contain comments and trailing commas. Insert after the opening brace.
    const start = map.range[0] + 1;
    const properties = missing.map((key) => `${key}: ${key === "date" ? own.date : inlineValue(own[key])}`);
    edits.push({ start, end: start, text: properties.join(", ") + (map.items.length ? ", " : "") });
  } else if (missing.length) {
    const indent = /^[ \t]*/.exec(source.slice(map.range[0]))?.[0] ?? "";
    const lineStart = source.lastIndexOf("\n", map.range[0] - 1) + 1;
    const prefix = source.slice(lineStart, map.range[0]);
    const padding = /^[ ]*$/.test(prefix) ? prefix : indent;
    const text = missing.map((key) => newProperty(key, own[key], padding)).join("").replaceAll("\n", eol);
    edits.push({ start: source.length, end: source.length, text });
  }
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return parseDocument(result).errors.length ? undefined : result;
}

const begin = "<!-- yogurt:begin";
const end = "<!-- yogurt:end -->";
const beginLine = /^<!-- yogurt:begin(?: ([a-f0-9]{64}))? -->\r?$/;
const endLine = /^<!-- yogurt:end -->\r?$/;
const summaryBegin = "<!-- yogurt:summary:begin -->";
const summaryEnd = "<!-- yogurt:summary:end -->";
const summaryBeginLine = /^<!-- yogurt:summary:begin -->\r?$/;
const summaryEndLine = /^<!-- yogurt:summary:end -->\r?$/;

export function isYogurtMarker(line: string): boolean {
  return beginLine.test(line) || endLine.test(line) || summaryBeginLine.test(line) || summaryEndLine.test(line);
}
const canonical = (text: string) => text.replace(/\r\n/g, "\n");
export const digest = (text: string) => createHash("sha256").update(canonical(text)).digest("hex");
const blockText = (text: string) => (text && !text.endsWith("\n") ? text + "\n" : text);
function block(body: string, eol: string) {
  const text = blockText(body).replace(/^<!-- (yogurt:(?:begin|end)\b)/gm, "&lt;!-- $1");
  return `${begin} ${digest(text)} -->\n${text}${end}`.replaceAll("\n", eol);
}

export function summaryMarkdown(text: string): string {
  return canonical(text).trim();
}

function markedRegion(text: string, startPattern: RegExp, endPattern: RegExp) {
  const starts = [...text.matchAll(new RegExp(startPattern.source, "gm"))];
  const ends = [...text.matchAll(new RegExp(endPattern.source, "gm"))];
  if (starts.length !== 1 || ends.length !== 1) return;
  const from = starts[0].index + starts[0][0].length + 1;
  const to = ends[0].index;
  if (from > to) return;
  return { from, to, start: starts[0], eol: starts[0][0].endsWith("\r") ? "\r\n" : "\n" };
}

function isFenced(text: string, offset: number): boolean {
  let open = "";
  for (const match of text.slice(0, offset).matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
    const fence = match[1];
    if (!open) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length && !match[2].trim()) open = "";
  }
  return open.length > 0;
}

function summaryRegion(text: string) {
  const front = frontMatter(text);
  if (!front) return;
  const region = markedRegion(front.body, summaryBeginLine, summaryEndLine);
  if (!region || isFenced(front.body, region.start.index) || isFenced(front.body, region.to)) return;
  const offset = text.length - front.body.length;
  return { from: offset + region.from, to: offset + region.to, eol: region.eol };
}

export function readSummary(text: string): string | undefined {
  const region = summaryRegion(text);
  if (region) return summaryMarkdown(text.slice(region.from, region.to));
}

export function containsSummaryMarker(text: string): boolean {
  return /^<!-- yogurt:summary:(?:begin|end) -->\r?$/m.test(text);
}

export function summaryBlock(summary: string): string {
  return summaryBegin + "\n" + blockText(summaryMarkdown(summary)) + summaryEnd + "\n";
}

export function replaceSummary(text: string, summary: string): string | undefined {
  const region = summaryRegion(text);
  if (!region || containsSummaryMarker(summary)) return;
  const content = blockText(summaryMarkdown(summary)).replaceAll("\n", region.eol);
  return text.slice(0, region.from) + content + text.slice(region.to);
}

/** Adopt a legacy import only when its intact managed body still matches the live export. */
export function adoptSummary(text: string, summary: string, exported: string): string | undefined {
  if (containsSummaryMarker(text) || containsSummaryMarker(summary)) return;
  const front = frontMatter(text);
  if (!front) return;
  const region = markedRegion(front.body, beginLine, endLine);
  if (!region?.start[1]) return;
  const current = canonical(front.body.slice(region.from, region.to));
  if (digest(current) !== region.start[1] ||
      ![noteBody(exported, false), noteBody(exported, true)].some((body) => blockText(body) === current)) return;
  const clean = summaryMarkdown(summary);
  const position = clean ? current.indexOf(clean) : 0;
  if (position < 0 || (clean && (
    current.indexOf(clean, position + clean.length) >= 0 ||
    (position > 0 && current[position - 1] !== "\n") ||
    (position + clean.length < current.length && current[position + clean.length] !== "\n")
  ))) return;
  const after = position + (clean ? blockText(clean).length : 0);
  const body = current.slice(0, position) + summaryBlock(clean) + current.slice(after);
  return front.open + front.yaml + front.close +
    front.body.slice(0, region.start.index) + block(body, region.eol) +
    front.body.slice(region.to + end.length);
}

function updateBody(before: string, body: string, legacyVariant: string, eol: string) {
  const starts = [...before.matchAll(new RegExp(beginLine.source, "gm"))];
  const ends = [...before.matchAll(new RegExp(endLine.source, "gm"))];
  if (starts.length === 0 && ends.length === 0) {
    // Only adopt an unmarked body when it matches the current export byte for byte
    // (apart from line endings), with either value of the transcript setting.
    const old = canonical(before);
    if (old !== "\n" + body && old !== "\n" + legacyVariant) return;
    return eol + block(body, eol) + eol;
  }
  const [start] = starts;
  const [finish] = ends;
  if (starts.length !== 1 || ends.length !== 1 || start.index >= finish.index) return;
  const content = before.slice(start.index + start[0].length + 1, finish.index);
  if (start[1] && digest(content) !== start[1]) return;
  return before.slice(0, start.index) + block(body, eol) + before.slice(finish.index + end.length);
}

export function noteContent(
  existing: string | undefined,
  own: Own,
  body: string,
  legacyVariant = body,
  preserveBody = false,
  link?: string,
): { text: string; preserved: boolean } {
  if (existing === undefined) {
    const yaml = keys.map((key) => newProperty(key, own[key])).join("");
    return { text: withMeetingLink(`---\n${yaml}---\n\n${block(body, "\n")}\n`, link), preserved: false };
  }

  const front = frontMatter(existing);
  if (!front || yogurtIdOf(existing) !== own["yogurt-id"]) return { text: existing, preserved: true };
  const eol = front.open.endsWith("\r\n") ? "\r\n" : "\n";
  const yaml = updateProperties(front.yaml, own, eol);
  if (yaml === undefined) return { text: existing, preserved: true };
  const text = preserveBody || containsSummaryMarker(front.body)
    ? front.body : updateBody(front.body, body, legacyVariant, eol);
  return {
    text: withMeetingLink(front.open + yaml + front.close + (text ?? front.body), link),
    preserved: text === undefined,
  };
}

const templateFields = /{{(title|date|attendees|meeting-link)}}/g;
const templateContent = /^{{yogurt-content}}[ \t]*(?:\r?\n|$)/gm;

function markdownField(value: string) {
  return value.replace(/\s+/g, " ").trim().replace(/[\\`*_{}[\]()#+.!|<>~&]/g, "\\$&");
}

function meetingLink(link?: string) {
  if (!link) return "";
  try {
    const url = new URL(link);
    if (url.protocol === "yogurt:" || url.protocol === "https:") {
      return `[Open in Yogurt](<${url.href.replaceAll("<", "%3C").replaceAll(">", "%3E")}>)`;
    }
  } catch {
    // Older helpers and meetings without a link leave this field empty.
  }
  return "";
}

// Keep the link outside the managed meeting and summary regions.
function withMeetingLink(text: string, url?: string): string {
  const link = meetingLink(url);
  if (!link || text.includes(link)) return text;
  const front = frontMatter(text);
  if (!front) return text;
  const eol = front.open.endsWith("\r\n") ? "\r\n" : "\n";
  const marker = " <!-- yogurt:link -->";
  const line = link + marker;
  const current = /^\[Open in Yogurt\]\(<[^>\r\n]+>\) <!-- yogurt:link -->(?=\r?$)/m.exec(front.body);
  const body = current && !isFenced(front.body, current.index)
    ? front.body.slice(0, current.index) + line + front.body.slice(current.index + current[0].length)
    : eol + line + eol + (front.body.startsWith(eol) ? front.body : eol + front.body);
  return front.open + front.yaml + (front.close.endsWith("\n") ? front.close : front.close + eol) + body;
}

/** Place the regular import block in a new note without treating the template as Yogurt-owned. */
export function noteFromTemplate(template: string, meeting: Meeting, body: string): string {
  const front = frontMatter(template);
  if (!front && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(template)) {
    throw new Error("The template has an unclosed frontmatter block.");
  }
  const eol = (front?.open ?? template).match(/\r?\n/)?.[0] ?? "\n";
  const own = ownProperties(meeting);
  const yaml = updateProperties(front?.yaml ?? "", own, eol);
  if (yaml === undefined) throw new Error("The template needs valid YAML properties.");
  const close = front?.close ?? "---";
  const prefix = (front?.open ?? "---" + eol) + yaml + (close.endsWith("\n") ? close : close + eol);
  const layout = front?.body ?? template;
  if (layout.split(/\r?\n/).some(isYogurtMarker)) {
    throw new Error("Use {{yogurt-content}} to place the import. The template already contains Yogurt note markers.");
  }
  const slots = [...layout.matchAll(templateContent)];
  const slot = slots[0];
  if (slots.length > 1 || isFenced(layout, slot?.index ?? layout.length)) {
    throw new Error("Use at most one {{yogurt-content}} on its own line outside code fences.");
  }
  const fields: Record<string, string> = {
    title: markdownField(meeting.title),
    date: own.date,
    attendees: own.attendees.map(markdownField).join(", "),
    "meeting-link": meetingLink(meeting.link),
  };
  const replaceFields = (text: string) => text.replace(templateFields, (_, key: string) => fields[key]);
  const imported = block(body, eol);
  if (slot) {
    return withMeetingLink(prefix + replaceFields(layout.slice(0, slot.index)) + imported +
      eol + replaceFields(layout.slice(slot.index + slot[0].length)), meeting.link);
  }
  const rendered = replaceFields(layout);
  const separation = rendered.endsWith(eol + eol) ? "" : !rendered || rendered.endsWith(eol) ? eol : eol + eol;
  return withMeetingLink(prefix + rendered + separation + imported + eol, meeting.link);
}
