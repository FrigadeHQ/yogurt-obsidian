import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { allMeetings, filterMeetings, importMeetings } from "../src/sync.ts";
import { connect, problems } from "../src/yogurt.ts";
import { findHelper } from "../src/find.ts";

process.env.TZ = "UTC";
const fake = fileURLToPath(new URL("fake-yogurt.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yogurt-obsidian-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// Made-up meetings only.
const transcript = "\n\n## Transcript\n\n**Priya Nair** (0:04)\n\nLet us move the launch to March.\n";
type Fake = {
  id: string;
  title: string;
  start: string;
  attendees: Array<{ name: string; email: null }>;
  folders: Array<{ id: string; name: string }>;
  exported: string;
  summary: string | null;
};
let meetings: Fake[] = [
  {
    id: "m-budget",
    title: "Budget review: Q3/Q4",
    start: "2026-11-03T15:00:00.000Z",
    attendees: [{ name: "Priya Nair", email: null }, { name: "Dana Lund", email: null }],
    folders: [{ id: "f-1", name: "Planning" }],
    exported: `# Budget review: Q3/Q4\n\nNovember 3, 2026\n\n## Decisions\n\n- Launch moves to March.${transcript}`,
    summary: "## Decisions\n\n- Launch moves to March.",
  },
  ...[16, 18].map((hour) => ({
    id: `m-sync-${hour}`,
    title: "Weekly sync",
    start: `2026-11-10T${hour}:00:00.000Z`,
    attendees: [],
    folders: [],
    exported: `# Weekly sync\n\nNovember 10, 2026\n\nNothing new.\n`,
    summary: null,
  })),
];
let n = 0;
function yogurtWith(env: Record<string, string> = {}) {
  const file = join(dir, `meetings-${n++}.json`);
  writeFileSync(file, JSON.stringify(meetings));
  return connect(process.execPath, [fake], { ...process.env, FAKE_MEETINGS: file, FAKE_LOG: log, ...env });
}
const log = join(dir, "tools.log");

/** An Obsidian vault in memory: what the plugin reads from Obsidian's own metadata (each note's yogurt-id) and its files. */
function memoryVault() {
  const files = new Map<string, string>();
  const writes: string[] = [];
  // notes Obsidian hasn't indexed yet: its first start in a vault, or after its cache is rebuilt
  const unindexed = new Set<string>();
  const idOf = (text: string) => /^---\n[\s\S]*?^yogurt-id: (.+)$[\s\S]*?^---$/m.exec(text)?.[1];
  return {
    files,
    writes,
    unindexed,
    notes: () => [...files].map(([path, text]) => (unindexed.has(path) ? { path, unread: true } : { path, id: idOf(text) })),
    read: async (path: string) => files.get(path)!,
    process: async (path: string, update: (text: string) => string) => {
      const before = files.get(path)!;
      const after = update(before);
      if (before !== after) {
        writes.push(path);
        files.set(path, after);
      }
    },
    create: async (path: string, text: string) => void (writes.push(path), files.set(path, text)),
  };
}

async function run(vault: ReturnType<typeof memoryVault>, includeTranscript = false) {
  const yogurt = await yogurtWith();
  try {
    return await importMeetings(yogurt, vault, { folder: "Yogurt", includeTranscript });
  } finally {
    yogurt.close();
  }
}

test("the approved folder and local date snapshot controls which meetings are imported", async () => {
  const vault = memoryVault();
  const yogurt = await yogurtWith();
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    const catalog = await allMeetings(yogurt);
    const selected = catalog.meetings.find(({ id }) => id === "m-budget")!;
    selected.start = "2026-11-02T23:00:00.000Z";
    selected.link = "yogurt://meeting/m-budget";
    const other = catalog.meetings.find(({ id }) => id === "m-sync-16")!;
    other.start = "2026-11-03T22:59:59.999Z";
    other.folders = [{ id: "another-folder", name: "Planning" }];
    const filters = { folder: "id:f-1", from: "2026-11-03", to: "2026-11-03" };
    const selection = filterMeetings(catalog, filters);
    assert.deepEqual(selection.meetings.map(({ id }) => id), ["m-budget"]);
    assert.equal(filterMeetings(catalog, { ...filters, folder: "" }).meetings.length, 2);
    assert.equal(filterMeetings(catalog, { ...filters, from: "2026-11-04", to: "" }).meetings.length, 0);
    assert.equal(vault.files.size, 0);

    const options = { folder: "Meetings", includeTranscript: false };
    await importMeetings(yogurt, vault, options, selection);
    assert.equal(vault.files.size, 1);
    const [[path, note]] = [...vault.files];
    assert.match(note, /\[Open in Yogurt\]\(<yogurt:\/\/meeting\/m-budget>\)/);
    assert.equal((await importMeetings(yogurt, vault, options, selection)).updated, 0);
    assert.equal(vault.files.get(path), note);
  } finally {
    process.env.TZ = zone;
    yogurt.close();
  }
});

test("the first import makes a note per meeting, with Yogurt's properties and no transcript", async () => {
  const vault = memoryVault();
  vault.files.set("Yogurt/Weekly sync 2026-11-10.md", "Someone else's note");
  assert.deepEqual(await run(vault), { created: 3, updated: 0, preserved: 0, incomplete: 0 });
  assert.deepEqual([...vault.files.keys()].sort(), [
    "Yogurt/Budget review Q3 Q4 2026-11-03.md",
    "Yogurt/Weekly sync 2026-11-10 (2).md",
    "Yogurt/Weekly sync 2026-11-10 (3).md",
    "Yogurt/Weekly sync 2026-11-10.md",
  ]);
  assert.equal(vault.files.get("Yogurt/Weekly sync 2026-11-10.md"), "Someone else's note");
  assert.match(
    vault.files.get("Yogurt/Budget review Q3 Q4 2026-11-03.md")!,
    /^---\nyogurt-id: m-budget\ndate: 2026-11-03T15:00\nattendees:\n  - Priya Nair\n  - Dana Lund\nfolders:\n  - Planning\n---\n\n<!-- yogurt:begin [a-f0-9]{64} -->\nNovember 3, 2026\n\n## Decisions\n\n- Launch moves to March\.\n<!-- yogurt:end -->\n$/,
  );
});

test("importing again writes nothing when nothing changed", async () => {
  const vault = memoryVault();
  await run(vault);
  vault.writes.length = 0;
  assert.deepEqual(await run(vault), { created: 0, updated: 0, preserved: 0, incomplete: 0 });
  assert.deepEqual(vault.writes, []);
});

test("a renamed, moved note with the person's own properties is updated in place, keeping them", async () => {
  const vault = memoryVault();
  await run(vault);
  const old = vault.files.get("Yogurt/Budget review Q3 Q4 2026-11-03.md")!;
  vault.files.delete("Yogurt/Budget review Q3 Q4 2026-11-03.md");
  const mine = old.replace("---\nyogurt-id", "---\nproject: \"[[Launch]]\"\nyogurt-id");
  vault.files.set("Projects/Launch budget.md", mine);

  meetings = meetings.map((m) =>
    m.id === "m-budget" ? { ...m, folders: [...m.folders, { id: "f-2", name: "Finance" }], exported: m.exported.replace("March", "April") } : m,
  );
  vault.writes.length = 0;
  assert.deepEqual(await run(vault, true), { created: 0, updated: 1, preserved: 0, incomplete: 0 });
  assert.deepEqual(vault.writes, ["Projects/Launch budget.md"]);
  const now = vault.files.get("Projects/Launch budget.md")!;
  assert.match(now, /^---\nproject: "\[\[Launch\]\]"\nyogurt-id: m-budget\n/);
  assert.match(now, /folders:\n  - Planning\n  - Finance\n---/);
  assert.match(now, /Launch moves to April\.\n\n## Transcript\n\n\*\*Priya Nair\*\* \(0:04\)/);
  assert.ok(![...vault.files.keys()].some((p) => p.startsWith("Yogurt/Budget")));
});

test("notes Obsidian hasn't indexed yet are read, so they aren't imported twice", async () => {
  const vault = memoryVault();
  await run(vault);
  for (const path of vault.files.keys()) vault.unindexed.add(path);
  vault.writes.length = 0;
  assert.deepEqual(await run(vault), { created: 0, updated: 0, preserved: 0, incomplete: 0 });
  assert.deepEqual(vault.writes, []);
});

test("it only ever reads from Yogurt", () => {
  const called = new Set(readFileSync(log, "utf8").trim().split("\n"));
  assert.deepEqual([...called].sort(), ["export_meeting", "list_meetings"]);
});

test("AI apps access off: says where to turn it on", async () => {
  const yogurt = await yogurtWith({ FAKE_SCENARIO: "access-off" });
  try {
    await assert.rejects(importMeetings(yogurt, memoryVault(), { folder: "Yogurt", includeTranscript: false }), {
      message: problems.access,
    });
  } finally {
    yogurt.close();
  }
  assert.match(problems.access, /Settings › Connections/);
  assert.match(problems.access, /Let AI apps read your meetings/);
});

test("Yogurt closed: says to open it", async () => {
  await assert.rejects(yogurtWith({ FAKE_SCENARIO: "closed" }), { message: problems.closed });
});

test("no Yogurt on this computer: the helper isn't found, and the plugin says to install it", async () => {
  assert.equal(findHelper({ platform: "darwin", env: {}, home: "/Users/sam", runs: () => false }), undefined);
  assert.equal(
    findHelper({ platform: "darwin", env: {}, home: "/Users/sam", runs: (f) => f.startsWith("/Users/sam") }),
    "/Users/sam/Applications/Yogurt.app/Contents/Resources/bin/yogurt-mcp",
  );
  assert.equal(
    findHelper({ platform: "linux", env: { XDG_CONFIG_HOME: "/c" }, home: "/home/sam", runs: () => true }),
    "/c/Yogurt/bin/yogurt-mcp",
  );
  await assert.rejects(connect(join(dir, "no-such-helper")), { message: problems.missing });
});

test("a long history is read a page at a time, all of it", async () => {
  meetings = Array.from({ length: 230 }, (_, i) => ({
    id: `m-${i}`,
    title: `Standup ${i}`,
    start: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(),
    attendees: [],
    folders: [],
    exported: `# Standup ${i}\n`,
    summary: null,
  }));
  assert.deepEqual(await run(memoryVault()), { created: 230, updated: 0, preserved: 0, incomplete: 0 });
});

test("works with the browser's timers, which Obsidian's window has (numbers, no unref)", async () => {
  const real = globalThis.setTimeout;
  const browserLike = (f: () => void, ms?: number) => Number(real(f, ms));
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: browserLike, clearTimeout: globalThis.clearTimeout },
  });
  try {
    await assert.rejects(yogurtWith({ FAKE_SCENARIO: "closed" }), { message: problems.closed });
    const yogurt = await yogurtWith();
    yogurt.close();
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});

test("imports every meeting when a timestamp tie fits on one page", async () => {
  const template = meetings[0];
  meetings = Array.from({ length: 103 }, (_, index) => ({
    ...template,
    id: `tie-${index}`,
    start: new Date(index < 98 ? Date.UTC(2026, 1, 1, index) : Date.UTC(2026, 0, 1)).toISOString(),
  }));
  assert.deepEqual(await run(memoryVault()), { created: 103, updated: 0, preserved: 0, incomplete: 0 });
});

test("reports a saturated timestamp and still imports older meetings", async () => {
  const template = meetings[0];
  meetings = Array.from({ length: 102 }, (_, index) => ({
    ...template,
    id: `saturated-${index}`,
    start: index < 101 ? "2026-01-02T00:00:00.000Z" : "2026-01-01T00:00:00.000Z",
  }));
  const vault = memoryVault();
  assert.deepEqual(await run(vault), { created: 101, updated: 0, preserved: 0, incomplete: 1 });
  assert.ok([...vault.files.values()].some((note) => note.includes("yogurt-id: saturated-101")));
});
