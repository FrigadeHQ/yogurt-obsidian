import assert from "node:assert/strict";
import { test } from "node:test";
import { noteContent, ownProperties, readSummary, replaceSummary, summaryBlock, yogurtIdOf } from "../src/notes.ts";
import { loadSummaryState, SummarySync } from "../src/summary-sync.ts";
import { importMeetings, type Vault } from "../src/sync.ts";
import { YogurtError, type Yogurt } from "../src/yogurt.ts";

const meeting = { id: "m-1", title: "Test", start: "2026-04-04T00:00:00Z", attendees: [], folders: [] };
const path = "Meetings/Test.md";
const options = { active: () => true };
const original = "Initial summary";
const transcript = "## Transcript\n\n[00:04] Dana: Personal transcript text.\n";
const build = (summary: string) => noteContent(undefined, ownProperties(meeting), summaryBlock(summary) + "\n" + transcript).text;
const legacy = (summary: string) => noteContent(undefined, ownProperties(meeting), `April 4\n\n${summary}\n`).text;

function fixture(text: string | undefined = build(original)) {
  const files = new Map<string, string>(text === undefined ? [] : [[path, text]]);
  const writes: string[] = [];
  const calls: string[] = [];
  const callsWithArgs: Array<{ name: string; args: Record<string, unknown> }> = [];
  let remote = original;
  let closed = false;
  let writeAllowed = true;
  let beforeWriteCheck: (() => void) | undefined;
  let concurrentEdit: ((current: string) => string) | undefined;

  const vault: Vault = {
    notes: () => [...files].map(([p, content]) => ({ path: p, id: yogurtIdOf(content) })),
    read: async (p) => files.get(p)!,
    process: async (p, update) => {
      const current = files.get(p)!;
      const after = update(concurrentEdit ? concurrentEdit(current) : current);
      files.set(p, after);
      if (current !== after) writes.push(p);
    },
    create: async (p, content) => { files.set(p, content); writes.push(p); },
  };
  const yogurt: Pick<Yogurt, "call" | "verifySummaryWrite"> = {
    verifySummaryWrite: async () => {
      beforeWriteCheck?.();
      if (!writeAllowed) throw new YogurtError("Write access is off.");
    },
    call: async (name, args = {}) => {
      calls.push(name);
      callsWithArgs.push({ name, args });
      if (closed) throw new YogurtError("Yogurt isn't open.");
      switch (name) {
        case "list_meetings": return JSON.stringify([meeting]);
        case "get_meeting": return JSON.stringify({ summary: remote, myNotes: "Private Yogurt notes" });
        case "export_meeting": return `# Test\n\nApril 4\n\n${remote}\n`;
        case "get_transcript": return "[00:04] Dana: Personal transcript text.";
        case "get_audio": return JSON.stringify({ files: [] });
        case "set_summary":
          if (typeof args.markdown !== "string") throw new Error("Missing summary");
          remote = args.markdown;
          return "Saved";
      }
    },
  };
  return {
    files, writes, calls, callsWithArgs, vault, yogurt,
    readRemote: () => remote,
    setRemote: (summary: string) => { remote = summary; },
    setLocal: (summary: string, p = path) => { files.set(p, replaceSummary(files.get(p)!, summary)!); },
    closed: (value: boolean) => { closed = value; },
    allowWrites: (value: boolean) => { writeAllowed = value; },
    beforeWriteCheck: (callback: () => void) => { beforeWriteCheck = callback; },
    concurrentEdit: (callback: (text: string) => string) => { concurrentEdit = callback; },
  };
}

test("sync adopts a matching summary and pushes only the saved Obsidian summary", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  assert.ok(sync.state().lastSuccess);
  const local = f.files.get(path)!.replace("yogurt-id: m-1\n", "yogurt-id: m-1\ncustom: draft # keep\n");
  f.files.set(path, local + "\nPersonal text outside the summary.\n");
  f.setLocal("First save");
  f.setLocal("Latest save");
  await sync.run(f.yogurt, f.vault, { ...options, paths: new Set([path]) });

  assert.deepEqual(f.callsWithArgs.filter((call) => call.name === "set_summary"), [
    { name: "set_summary", args: { id: "m-1", markdown: "Latest save" } },
  ]);
  assert.match(f.files.get(path)!, /custom: draft # keep/);
  assert.match(f.files.get(path)!, /Personal text outside the summary/);
  assert.match(f.files.get(path)!, /Personal transcript text/);
  const count = f.calls.length;
  await sync.run(f.yogurt, f.vault, { ...options, paths: new Set([path]) });
  assert.equal(f.calls.length, count, "a save outside the summary or the plugin's own write requires no remote call");
});

test("polling updates only the marked summary and retains custom text on a concurrent outside edit", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  f.setRemote("Remote edit");
  f.concurrentEdit((text) => text + "\nConcurrent personal note.\n");
  await sync.run(f.yogurt, f.vault, options);
  assert.equal(readSummary(f.files.get(path)!), "Remote edit");
  assert.match(f.files.get(path)!, /Concurrent personal note/);
  assert.match(f.files.get(path)!, /Personal transcript text/);
  assert.ok(!f.calls.includes("set_summary"));
});

test("preserves both edits, rejects a stale review, then saves a merged summary", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  f.setLocal("Local edit");
  f.setRemote("Remote edit");
  await sync.run(f.yogurt, f.vault, options);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(sync.conflicts.get(meeting.id), { id: meeting.id, path, local: "Local edit", remote: "Remote edit" });
  const first = sync.conflicts.get(meeting.id)!;
  f.setRemote("Newer remote edit");
  await assert.rejects(sync.resolve(f.yogurt, f.vault, first, { side: "obsidian" }, options.active), /changed during sync/);
  assert.ok(!f.calls.includes("set_summary"));
  await sync.run(f.yogurt, f.vault, options);
  const refreshed = sync.conflicts.get(meeting.id)!;
  await sync.resolve(f.yogurt, f.vault, refreshed, { side: "merge", markdown: "Merged revision" }, options.active);
  assert.equal(readSummary(f.files.get(path)!), "Merged revision");
  assert.equal(f.readRemote(), "Merged revision");
  assert.equal(sync.conflicts.size, 0);
});

test("reload compares saved baselines by meeting ID and retries edits made while Yogurt is closed", async () => {
  const f = fixture();
  const initial = new SummarySync(loadSummaryState(undefined));
  await initial.run(f.yogurt, f.vault, options);
  f.setLocal("Saved while closed");
  const relocated = "A renamed note.md";
  f.files.set(relocated, f.files.get(path)!);
  f.files.delete(path);
  const restart = new SummarySync(loadSummaryState(JSON.parse(JSON.stringify(initial.state()))));
  f.closed(true);
  await restart.run(f.yogurt, f.vault, options);
  assert.match(restart.errors.get(meeting.id)!, /isn't open/);
  assert.equal(readSummary(f.files.get(relocated)!), "Saved while closed");
  f.closed(false);
  await restart.run(f.yogurt, f.vault, options);
  assert.equal(f.readRemote(), "Saved while closed");
  assert.equal(restart.errors.size, 0);
});

test("write permission errors and changes during the write preflight preserve pending local edits", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  f.setLocal("My edit");
  f.allowWrites(false);
  await sync.run(f.yogurt, f.vault, options);
  assert.match(sync.errors.get(meeting.id)!, /Write access is off/);
  f.allowWrites(true);
  f.beforeWriteCheck(() => f.setRemote("Concurrent Yogurt edit"));
  await sync.run(f.yogurt, f.vault, options);
  assert.ok(!f.calls.includes("set_summary"));
  assert.equal(readSummary(f.files.get(path)!), "My edit");
  await sync.run(f.yogurt, f.vault, options);
  assert.equal(sync.conflicts.get(meeting.id)?.remote, "Concurrent Yogurt edit");
});

test("links pristine legacy imports, preserves modified legacy text, and reviews a first-link mismatch", async () => {
  const intact = fixture(legacy(original));
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(intact.yogurt, intact.vault, options);
  assert.equal(readSummary(intact.files.get(path)!), original);

  const changedText = legacy(original).replace(original, "Local prose I wrote");
  const edited = fixture(changedText);
  const other = new SummarySync(loadSummaryState(undefined));
  await other.run(edited.yogurt, edited.vault, options);
  assert.equal(edited.files.get(path), changedText);
  assert.ok(other.unlinked.has(meeting.id));
  edited.files.set(path, changedText.replace("Local prose I wrote\n", summaryBlock("Local prose I wrote")));
  await other.run(edited.yogurt, edited.vault, options);
  assert.equal(other.conflicts.get(meeting.id)?.local, "Local prose I wrote");
  assert.ok(!edited.calls.includes("set_summary"));
});

test("new opt-in imports link only the structured summary and retain it if write-back is disabled later", async () => {
  const f = fixture();
  f.files.clear();
  await importMeetings(f.yogurt, f.vault, { folder: "Meetings", includeTranscript: true, twoWaySummary: true });
  const [[imported, first]] = [...f.files];
  assert.equal(readSummary(first), original);
  assert.match(first, /Personal transcript text/);
  assert.doesNotMatch(first, /Private Yogurt notes/);
  f.setLocal("My edit", imported);
  await importMeetings(f.yogurt, f.vault, { folder: "Meetings", includeTranscript: false });
  assert.equal(readSummary(f.files.get(imported)!), "My edit");
  assert.ok(!f.calls.includes("set_summary"));
});

test("a poll never writes when the plugin is disabled while fetching a summary", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  f.setLocal("Local edit");
  let active = true;
  f.beforeWriteCheck(() => { active = false; });
  await sync.run(f.yogurt, f.vault, { active: () => active });
  assert.ok(!f.calls.includes("set_summary"));
});

test("fenced marker examples do not link an Obsidian note", () => {
  const note = legacy(original) + "\n~~~markdown\n" + summaryBlock("An example") + "~~~\n";
  assert.equal(readSummary(note), undefined);
});

test("a poll leaves a freshly saved local edit for the debounce timer", async () => {
  const f = fixture();
  const sync = new SummarySync(loadSummaryState(undefined));
  await sync.run(f.yogurt, f.vault, options);
  f.setLocal("Still typing");
  await sync.run(f.yogurt, f.vault, { ...options, canPush: () => false });
  assert.equal(f.readRemote(), original);
  await sync.run(f.yogurt, f.vault, { ...options, paths: new Set([path]) });
  assert.equal(f.readRemote(), "Still typing");
});
