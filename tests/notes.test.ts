import assert from "node:assert/strict";
import { test } from "node:test";
import {
  freePath,
  noteBody,
  noteContent,
  noteName,
  ownProperties,
  yogurtIdOf,
} from "../src/notes.ts";

process.env.TZ = "UTC";

const meeting = {
  id: "m-1",
  title: "Budget review: Q3/Q4",
  start: "2026-11-03T15:00:00.000Z",
  attendees: [{ name: "Priya Nair" }, { name: "Dana Lund" }],
  folders: [{ name: "Planning" }],
};
const own = ownProperties(meeting);
const exported =
  "# Budget review: Q3/Q4\n\nNovember 3, 2026 at 3:00 PM\n\n## Decisions\n\n- Launch moves to March.\n\n## Transcript\n\n**Priya Nair** (0:04)\n\nLet us move the launch to March.\n";

test("a new note: Yogurt's properties, then the meeting", () => {
  const note = noteContent(undefined, own, "# Body\n");
  assert.equal(note.preserved, false);
  assert.match(note.text, /^---\nyogurt-id: m-1\ndate: 2026-11-03T15:00\nattendees:\n  - Priya Nair\n  - Dana Lund\nfolders:\n  - Planning\n---\n\n<!-- yogurt:begin [a-f0-9]{64} -->\n# Body\n<!-- yogurt:end -->\n$/);
});

test("an empty list is written the way Obsidian writes it", () => {
  const lone = ownProperties({ ...meeting, attendees: [], folders: [] });
  assert.match(noteContent(undefined, lone, "").text, /attendees: \[\]\nfolders: \[\]\n/);
});

test("names that YAML would misread are quoted", () => {
  const odd = ownProperties({
    ...meeting,
    attendees: [{ name: "No" }, { name: "Okafor, Riley" }, { name: "#team" }, { name: "2024" }],
    folders: [{ name: "Clients: Acme" }],
  });
  const text = noteContent(undefined, odd, "").text;
  assert.match(text, /  - "No"\n  - Okafor, Riley\n  - "#team"\n  - "2024"\n/);
  assert.match(text, /  - "Clients: Acme"\n/);
});

test("re-import keeps every property the person added, in place, and replaces only Yogurt's", () => {
  const before = [
    "---",
    "tags:",
    "  - work",
    "  - q4",
    "attendees:",
    "  - Old Name",
    "status: done # my own comment",
    "yogurt-id: m-1",
    "related: \"[[Roadmap]]\"",
    "date: 2026-01-01",
    "nested:",
    "  key: value",
    "folders: []",
    "---",
    "",
    "Old body the person may have edited.",
  ].join("\n");
  const after = noteContent(before, own, "# New body\n");
  assert.equal(after.preserved, true);
  assert.equal(
    after.text,
    [
      "---",
      "tags:",
      "  - work",
      "  - q4",
      "attendees:",
      "  - Priya Nair",
      "  - Dana Lund",
      "status: done # my own comment",
      "yogurt-id: m-1",
      "related: \"[[Roadmap]]\"",
      "date: 2026-11-03T15:00",
      "nested:",
      "  key: value",
      'folders: ["Planning"]',
      "---",
      "",
      "Old body the person may have edited.",
    ].join("\n"),
  );
});

test("a property of Yogurt's that the person deleted comes back at the end", () => {
  const before = "---\ncssclasses: wide\nyogurt-id: m-1\n---\n\nbody";
  const result = noteContent(before, own, "body");
  assert.equal(result.preserved, false);
  assert.match(result.text, /^---\ncssclasses: wide\nyogurt-id: m-1\ndate: 2026-11-03T15:00\nattendees:\n  - Priya Nair\n  - Dana Lund\nfolders:\n  - Planning\n---\n\n<!-- yogurt:begin [a-f0-9]{64} -->\nbody\n<!-- yogurt:end -->\n$/);
});

test("unchanged in, the very same text out, so nothing needs writing", () => {
  const first = noteContent(undefined, own, noteBody(exported, false)).text;
  const withMine = first.replace("---\n\n", "rating: 5\n---\n\n");
  assert.equal(noteContent(first, own, noteBody(exported, false)).text, first);
  assert.equal(noteContent(withMine, own, noteBody(exported, false)).text, withMine);
});

test("Windows line endings in the person's note don't break the properties", () => {
  const before = "---\r\nmood: good\r\nyogurt-id: m-1\r\n---\r\n\r\nold";
  assert.match(noteContent(before, own, "new").text, /^---\r\nmood: good\r\nyogurt-id: m-1\r\ndate: /);
});

test("the transcript stays only when asked for", () => {
  assert.equal(noteBody(exported, true), exported.replace("# Budget review: Q3/Q4\n\n", ""));
  assert.equal(noteBody(exported, false), "November 3, 2026 at 3:00 PM\n\n## Decisions\n\n- Launch moves to March.\n");
  // a meeting with nothing said has no transcript heading to cut
  const quiet = "# Quiet\n\nNovember 3, 2026\n\n## Notes\n\nNothing said.\n";
  assert.equal(noteBody(quiet, false), "November 3, 2026\n\n## Notes\n\nNothing said.\n");
});

test("no title heading in the note: Obsidian already shows the file name as its title", () => {
  assert.doesNotMatch(noteBody(exported, false), /^# /);
  // a heading further down is the meeting's own and stays
  assert.equal(noteBody("Notes\n\n# Mine\n", false), "Notes\n\n# Mine\n");
});

test("file names: title and date, nothing a file system or a link can't hold", () => {
  assert.equal(noteName(meeting.title, meeting.start), "Budget review Q3 Q4 2026-11-03");
  assert.equal(noteName("  ..[Draft] #1 | notes?  ", meeting.start), "Draft 1 notes 2026-11-03");
  assert.equal(noteName("", meeting.start), "Meeting 2026-11-03");
  assert.equal(noteName("x".repeat(300), meeting.start), `${"x".repeat(80)} 2026-11-03`);
});

test("two meetings with the same name and day get their own notes", () => {
  const taken = new Set(["yogurt/weekly sync 2026-11-10.md"]);
  assert.equal(freePath("Yogurt", "Weekly sync 2026-11-10", taken), "Yogurt/Weekly sync 2026-11-10 (2).md");
  taken.add("yogurt/weekly sync 2026-11-10 (2).md");
  assert.equal(freePath("Yogurt", "Weekly sync 2026-11-10", taken), "Yogurt/Weekly sync 2026-11-10 (3).md");
  assert.equal(freePath("", "Solo 2026-11-10", taken), "Solo 2026-11-10.md");
});

test("a note's yogurt-id, read from its text, wherever it is in the front matter", () => {
  assert.equal(yogurtIdOf("---\ntags:\n  - a\nyogurt-id: m-1\n---\n\nbody"), "m-1");
  assert.equal(yogurtIdOf("---\r\n\"yogurt-id\": \"m-2\"\r\n---\r\n"), "m-2");
  assert.equal(yogurtIdOf("---\nyogurt-id: 'm-3' # mine\n---\n"), "m-3");
  assert.equal(yogurtIdOf("---\ntitle: x\n---\n\nyogurt-id: m-4\n"), undefined);
  assert.equal(yogurtIdOf("no front matter"), undefined);
});

test("keeps quoted custom keys, raw YAML and text outside the managed section", () => {
  const personal = "'Owner''s status': 'draft' # keep this\ncustom: { nested: [a, b] }\n";
  const first = noteContent(undefined, own, "Original\n").text
    .replace("yogurt-id: m-1\n", "yogurt-id: m-1\n" + personal)
    .replace("<!-- yogurt:begin", "My action item\n\n<!-- yogurt:begin") + "\nMy follow-up\n";
  const after = noteContent(first, { ...own, folders: ["New folder"] }, "New summary\n");
  assert.equal(after.preserved, false);
  assert.ok(after.text.includes(personal));
  assert.match(after.text, /My action item\n\n<!-- yogurt:begin/);
  assert.match(after.text, /New summary\n<!-- yogurt:end -->\n\nMy follow-up\n$/);
});

test("keeps a user's edit inside an imported section", () => {
  const first = noteContent(undefined, own, "Original\n").text.replace("Original", "My edit");
  for (const body of ["Original\n", "Remote edit\n"]) {
    assert.deepEqual(noteContent(first, own, body), { text: first, preserved: true });
  }
});

test("keeps flow-style custom YAML and adds missing managed keys", () => {
  const frontmatter = '---\n{yogurt-id: m-1, "Owner’s status": draft}\n---\n\nOriginal';
  const after = noteContent(frontmatter, own, "Original");
  assert.equal(after.preserved, false);
  assert.ok(after.text.includes('"Owner’s status": draft'));
  assert.ok(after.text.includes('attendees: ["Priya Nair","Dana Lund"]'));
  assert.equal(yogurtIdOf(after.text), "m-1");
});

test("leaves an invalid YAML document intact and reports preservation", () => {
  const text = "---\nyogurt-id: m-1\ncustom: [unclosed\n---\n\nOriginal";
  assert.deepEqual(noteContent(text, own, "Replacement"), { text, preserved: true });
});

test("removes a transcript that starts immediately after the title, even with CRLF", () => {
  const only = "# Meeting\r\n\r\n## Transkript\r\n\r\n**Dana** (0:04)\r\n\r\nHello.";
  assert.equal(noteBody(only, false), "");
  assert.match(noteBody(only, true), /Hello/);
});

test("leaves room for an extension and a collision suffix in UTF-8 filenames", () => {
  const stem = noteName("😀".repeat(80), meeting.start);
  const taken = new Set([stem + ".md"]);
  const path = freePath("", stem, taken);
  assert.match(path, / \(2\)\.md$/);
  assert.ok(Buffer.byteLength(path) <= 255);
});

test("adopts an unchanged legacy body and honors a new transcript setting", () => {
  const full = noteBody(exported, true);
  const withoutTranscript = noteBody(exported, false);
  const before = "---\nyogurt-id: m-1\n---\n\n" + full;
  const after = noteContent(before, own, withoutTranscript, full);
  assert.equal(after.preserved, false);
  assert.doesNotMatch(after.text, /Let us move the launch/);
  assert.match(after.text, /<!-- yogurt:begin [a-f0-9]{64} -->/);
});

test("adopts an explicitly marked section and preserves CRLF and adjacent text", () => {
  const before = "---\r\nyogurt-id: m-1\r\n---\r\n\r\nMy intro\r\n<!-- yogurt:begin -->\r\nOld\r\n<!-- yogurt:end -->\r\nMy follow-up\r\n";
  const result = noteContent(before, own, "New\n");
  assert.equal(result.preserved, false);
  assert.match(result.text, /My intro\r\n<!-- yogurt:begin [a-f0-9]{64} -->\r\nNew\r\n<!-- yogurt:end -->\r\nMy follow-up/);
  assert.deepEqual(noteContent(result.text, own, "New\n"), result);
});
