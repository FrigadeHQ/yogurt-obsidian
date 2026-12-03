// What a meeting's note says: its file name, the properties Yogurt owns and its text. Pure, so it is tested on its own.

export type Meeting = {
  id: string;
  title: string;
  start: string;
  attendees: Array<{ name: string }>;
  folders: Array<{ name: string }>;
};

/** The properties Yogurt writes. Every other property in a note is the person's and is never touched. */
export type Own = { "yogurt-id": string; date: string; attendees: string[]; folders: string[] };

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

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
    .replace(/[\\/:*?"<>|[\]#^\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  // cut by whole characters, never through an emoji
  const short = Array.from(clean).slice(0, 80).join("").trim();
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
  const exported = markdown.replace(/^# [^\n]*\n+/, "");
  if (includeTranscript) return exported;
  const starts = [...exported.matchAll(/\n## [^\n]+\n\n\*\*[^\n]+\*\* \(\d+:\d\d(?::\d\d)?\)\n/g)];
  const at = starts.at(-1)?.index;
  return at === undefined ? exported : exported.slice(0, at);
}

// a plain YAML word can't start with these, look like a number, true/false/null, or hold ": " or " #"
const needsQuotes = (s: string) =>
  !s ||
  /^[\s\-?:,[\]{}#&*!|>'"%@`]|\s$|: | #|:$|\n/.test(s) ||
  /^(true|false|yes|no|on|off|null|~|[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?)$/i.test(s);
const scalar = (s: string) => (needsQuotes(s) ? JSON.stringify(s) : s);

function render(key: keyof Own, value: Own[keyof Own]): string[] {
  // the date stays unquoted, so Obsidian reads it as a date
  if (!Array.isArray(value)) return [`${key}: ${key === "date" ? value : scalar(value)}`];
  if (!value.length) return [`${key}: []`];
  return [`${key}:`, ...value.map((v) => `  - ${scalar(v)}`)];
}

/** the key a top-level front matter line starts, or undefined for a line inside the one before it */
function keyOf(line: string): string | undefined {
  const m = /^(?:"([^"]*)"|'([^']*)'|([^\s#\-:'"][^:]*?))\s*:(?:\s|$)/.exec(line);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** The note's front matter lines; none when it has no front matter */
function frontMatter(text: string): string[] {
  const m = /^---\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? (m[1] ?? "").split(/\r?\n/).slice(0, -1) : [];
}

/** The meeting a note is of, from its text: for notes Obsidian hasn't indexed yet */
export function yogurtIdOf(text: string): string | undefined {
  for (const line of frontMatter(text)) {
    const m = /^(["']?)yogurt-id\1\s*:\s*(.*?)(?:\s+#.*)?$/.exec(line);
    if (m) return m[2].replace(/^(["'])(.*)\1$/, "$2") || undefined;
  }
}

/**
 * The whole note: the person's own properties exactly as they were, Yogurt's replaced where they stand (added at the
 * end when missing), then the meeting's text. Gives back the same text when nothing changed, so there is nothing to write.
 */
export function noteContent(existing: string | undefined, own: Own, body: string): string {
  const lines = existing === undefined ? [] : frontMatter(existing);
  const out: string[] = [];
  const written = new Set<string>();
  let skipping = false;
  for (const line of lines) {
    const key = keyOf(line);
    if (key === undefined) {
      // a list item or nested line belongs to the key above it; a comment is always the person's
      if (!skipping || line.startsWith("#")) out.push(line);
      continue;
    }
    skipping = key in own;
    if (!skipping) out.push(line);
    else if (!written.has(key)) {
      written.add(key);
      out.push(...render(key as keyof Own, own[key as keyof Own]));
    }
  }
  for (const key of Object.keys(own) as Array<keyof Own>)
    if (!written.has(key)) out.push(...render(key, own[key]));
  return `---\n${out.join("\n")}\n---\n\n${body}`;
}
