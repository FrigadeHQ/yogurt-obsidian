// The built main.js, loaded the way Obsidian loads it, against a small stand-in for Obsidian's API and the fake Yogurt.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.TZ = "UTC";
const dir = mkdtempSync(join(tmpdir(), "yogurt-obsidian-bundle-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// Made-up meetings; the plugin finds the fake through YOGURT_MCP_HELPER, the way it finds the installed app's helper.
const meetings = join(dir, "meetings.json");
writeFileSync(
  meetings,
  JSON.stringify([
    {
      id: "m-1",
      title: "Garden planning",
      start: "2026-11-03T15:00:00.000Z",
      attendees: [{ name: "Priya Nair", email: null }],
      folders: [],
      exported: "# Garden planning\n\nPlant herbs.\n",
      summary: "Plant herbs by the path.",
      link: "yogurt://meeting/m-1",
    },
  ]),
);
const helper = join(dir, "yogurt-mcp");
const toolLog = join(dir, "mcp-tools.log");
writeFileSync(
  helper,
  `#!/bin/sh\nFAKE_MEETINGS='${meetings}' FAKE_LOG='${toolLog}' exec '${process.execPath}' '${fileURLToPath(new URL("fake-yogurt.mjs", import.meta.url))}'\n`,
);
chmodSync(helper, 0o755);
process.env.YOGURT_MCP_HELPER = helper;

const notices: string[] = [];
const files = new Map<string, string>();
const binaries = new Map<string, ArrayBuffer>();
const attachmentSources: string[] = [];
const unindexed = new Set<string>();
class File {
  path: string;
  constructor(path: string) { this.path = path; }
  get name() { return this.path.split("/").at(-1)!; }
  get basename() { return this.name.slice(0, this.name.lastIndexOf(".")); }
  get extension() { return this.name.slice(this.name.lastIndexOf(".") + 1); }
}
let onModify: ((file: File) => void) | undefined;
let activeFile: File | null = null;
const fileRefs = new Map<string, File>();
const file = (path: string) => {
  if (!files.has(path) && !binaries.has(path)) return null;
  if (!fileRefs.has(path)) fileRefs.set(path, new File(path));
  return fileRefs.get(path)!;
};
let templater: unknown;
let templaterLocalSettings: unknown;
let picker: { getItems(): Array<{ id: string }>; onChooseItem(m: unknown): void } | undefined;
const chain = new Proxy({}, { get: () => () => chain });
const obsidian = {
  Plugin: class {
    app: unknown;
    commands: Array<{ id: string; callback?: () => void; editorCallback?: (e: unknown, v: unknown) => void }> = [];
    constructor(app: unknown) {
      this.app = app;
    }
    addCommand(c: never) {
      this.commands.push(c);
    }
    addSettingTab() {}
    registerEditorExtension() {}
    registerEvent() {}
    addStatusBarItem() { return { addEventListener() {}, toggle() {}, setText() {} }; }
    async loadData() {
      return null;
    }
    async saveData() {}
  },
  PluginSettingTab: class {},
  Modal: class {},
  TFile: File,
  Setting: class {
    constructor() {
      return chain;
    }
  },
  FuzzySuggestModal: class {
    setPlaceholder() {}
    open() {
      picker = this as never;
    }
  },
  Notice: class {
    constructor(text: string) {
      notices.push(text);
    }
    hide() {}
  },
  normalizePath: (p: string) => p.replace(/^\/+|\/+$/g, ""),
  requireApiVersion: () => true,
};
const app = {
  plugins: { getPlugin: (id: string) => id === "templater-obsidian" ? templater : undefined },
  loadLocalStorage: (key: string) => key === "templater-local-settings" ? templaterLocalSettings : undefined,
  workspace: { onLayoutReady: (f: () => void) => f(), getActiveFile: () => activeFile },
  metadataCache: {
    getFileCache: (f: { path: string }) => {
      if (unindexed.has(f.path)) return null;
      const id = /^yogurt-id: (.+)$/m.exec(files.get(f.path) ?? "")?.[1];
      return { frontmatter: id ? { "yogurt-id": id } : undefined };
    },
  },
  vault: {
    on: (_name: string, callback: (file: File) => void) => { onModify = callback; return {}; },
    getMarkdownFiles: () => [...files.keys()].map((path) => ({ path })),
    getFiles: () => [...files.keys(), ...binaries.keys()].map((path) => file(path)!),
    getFileByPath: file,
    getFolderByPath: () => null,
    createFolder: async () => undefined,
    read: async (f: { path: string }) => files.get(f.path)!,
    process: async (f: { path: string }, update: (text: string) => string) => {
      const text = update(files.get(f.path)!);
      files.set(f.path, text);
      return text;
    },
    create: async (path: string, text: string) => void files.set(path, text),
    createBinary: async (path: string, data: ArrayBuffer) => {
      assert.equal(binaries.has(path), false);
      binaries.set(path, data);
      return file(path)!;
    },
  },
  fileManager: {
    generateMarkdownLink: (f: { path: string }) => `[[${f.path.replace(/\.md$/, "")}]]`,
    async getAvailablePathForAttachment(filename: string, sourcePath: string) {
      attachmentSources.push(sourcePath);
      return "Audio/" + filename;
    },
  },
};

// Obsidian runs main.js as CommonJS with its own require, which hands out the obsidian module
const require = createRequire(import.meta.url);
const bundle = { exports: {} as { default: new (app: unknown) => any } };
new Function("require", "module", "exports", readFileSync(fileURLToPath(new URL("../main.js", import.meta.url)), "utf8"))(
  (name: string) => (name === "obsidian" ? obsidian : require(name)),
  bundle,
  bundle.exports,
);
const Plugin = bundle.exports.default;
const plugin = new Plugin(app);
await plugin.onload();
const command = (id: string) => plugin.commands.find((c: { id: string }) => c.id === id);

test("it offers the commands and starts with the agreed settings", () => {
  assert.deepEqual(plugin.commands.map((c: { id: string }) => c.id), ["import", "import-recording", "insert", "sync-summaries", "review-summary-conflicts", "summary-sync-status"]);
  assert.deepEqual(plugin.settings, {
    folder: "Yogurt", includeTranscript: false, syncOnStartup: false, insert: "summary",
    twoWaySummary: false, summaryPollMinutes: 5, templatePath: "", templateEngine: "markdown", autoImportRecordings: false,
  });
  assert.equal(files.size, 0, "nothing is imported on start unless asked");
});

test("Import meetings from Yogurt writes a note and says what it did", async () => {
  await plugin.import();
  assert.deepEqual([...files.keys()], ["Yogurt/Garden planning 2026-11-03.md"]);
  assert.match(files.get("Yogurt/Garden planning 2026-11-03.md")!, /^---\nyogurt-id: m-1\n/);
  assert.equal(notices.at(-1), "Yogurt meetings: 1 new, 0 updated.");
  assert.doesNotMatch(readFileSync(toolLog, "utf8"), /get_audio/);
  await plugin.import();
  assert.equal(notices.at(-1), "Your Yogurt meetings are up to date.");
  // Obsidian opening the vault with its index not built yet
  for (const path of files.keys()) unindexed.add(path);
  await plugin.import();
  assert.equal(notices.at(-1), "Your Yogurt meetings are up to date.");
  assert.equal(files.size, 1);
  unindexed.clear();
});

test("Insert a Yogurt meeting: the summary, or a link once imported if that's the choice", async () => {
  const inserted: string[] = [];
  const editor = { replaceSelection: (t: string) => inserted.push(t) };
  const pick = async () => {
    picker = undefined;
    const had = inserted.length;
    await command("insert").editorCallback(editor, { file: { path: "Daily.md" } });
    picker!.onChooseItem(picker!.getItems()[0]);
    while (inserted.length === had) await new Promise((r) => setTimeout(r, 20));
  };
  await pick();
  plugin.settings.insert = "link";
  await pick();
  assert.deepEqual(inserted, ["Plant herbs by the path.\n", "[[Yogurt/Garden planning 2026-11-03]]"]);
});

test("a Markdown layout applies only on creation and keeps the normal meeting region", async () => {
  const templatePath = "Templates/Meeting.md";
  const path = "Yogurt/Garden planning 2026-11-03.md";
  const layout = "---\nproject: herbs # keep this\n---\n\n# {{title}}\n{{attendees}} · {{meeting-link}}\n\n{{yogurt-content}}\n\nMy follow-up.\n";
  files.clear();
  files.set(templatePath, layout);
  plugin.settings.templatePath = templatePath;
  try {
    await plugin.import();
    const note = files.get(path)!;
    assert.match(note, /^---\nproject: herbs # keep this\nyogurt-id: m-1\n/);
    assert.match(note, /# Garden planning\nPriya Nair · \[Open in Yogurt\]\(<yogurt:\/\/meeting\/m-1>\)/);
    assert.match(note, /<!-- yogurt:begin [a-f0-9]{64} -->\nPlant herbs\.\n<!-- yogurt:end -->\n\nMy follow-up\./);
    assert.equal(files.get(templatePath), layout);
    files.delete(templatePath);
    await plugin.import();
    assert.equal(files.get(path), note);
    assert.equal(notices.at(-1), "Your Yogurt meetings are up to date.");
  } finally {
    plugin.settings.templatePath = "";
  }
});

test("a Templater note can move at creation and sync summaries on save and on the polling interval", async () => {
  const timers = new Map<number, () => void>();
  const observedIntervals = new Map<number, { callback: () => void; delay: number }>();
  let next = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setTimeout: (callback: () => void, delay: number) => {
        if (delay !== 900) return globalThis.setTimeout(callback, delay);
        const id = ++next;
        timers.set(id, callback);
        return id;
      },
      clearTimeout: (id: number | ReturnType<typeof setTimeout>) => {
        if (typeof id === "number") timers.delete(id);
        else globalThis.clearTimeout(id);
      },
      setInterval: (callback: () => void, delay: number) => {
        const id = ++next;
        observedIntervals.set(id, { callback, delay });
        return id;
      },
      clearInterval: (id: number) => observedIntervals.delete(id),
    },
  });
  const flushJobs = async () => { await plugin.jobs; };
  const path = "Projects/Moved meeting.md";
  const templatePath = "Templates/Meeting.md";
  const shell = "---\nproject: test\n---\n\nRendered template.\n\n{{yogurt-content}}\n\nLocal notes.\n";
  let templateRuns = 0;
  const exclusions: { folder: string }[] = [];
  templater = {
    settings: { ignore_folders_on_creation: exclusions },
    templater: {
      async create_new_note_from_template(template: File, folder: string, filename: string, open: boolean) {
        assert.deepEqual([template.path, folder, filename, open], [templatePath, "Yogurt", "Garden planning 2026-11-03", false]);
        assert.equal(files.get(template.path), "<% trusted template %>");
        templateRuns++;
        files.set(path, shell);
        return file(path);
      },
    },
  };
  templaterLocalSettings = { trigger_on_file_creation: true };
  try {
    plugin.settings.twoWaySummary = true;
    plugin.settings.summaryPollMinutes = 12;
    plugin.configureSummaryPolling();
    assert.deepEqual([...observedIntervals.values()].map(({ delay }) => delay), [720_000]);
    plugin.settings.summaryPollMinutes = 3;
    plugin.configureSummaryPolling();
    assert.deepEqual([...observedIntervals.values()].map(({ delay }) => delay), [180_000]);

    files.clear();
    files.set(templatePath, "<% trusted template %>");
    plugin.settings.templatePath = templatePath;
    plugin.settings.templateEngine = "templater";
    await plugin.import();
    assert.ok(notices.some((notice) => notice.includes("Templater’s excluded folders")));
    assert.equal(templateRuns, 0);
    assert.deepEqual([...files.keys()], [templatePath]);
    exclusions.push({ folder: "Yogurt" });
    await plugin.import();
    const first = files.get(path)!;
    assert.equal(templateRuns, 1);
    assert.match(first, /^---\nproject: test\nyogurt-id: m-1\n/);
    assert.match(first, /Rendered template\.[\s\S]*Local notes\./);
    assert.match(first, /<!-- yogurt:summary:begin -->\nPlant herbs by the path\./);
    await plugin.import();
    assert.equal(templateRuns, 1);
    assert.equal(files.get(path), first);

    files.set(path, first.replace("Plant herbs by the path.", "First save."));
    onModify!(new File(path));
    files.set(path, first.replace("Plant herbs by the path.", "Final save."));
    onModify!(new File(path));
    assert.equal(timers.size, 1);
    assert.doesNotMatch(readFileSync(toolLog, "utf8"), /set_summary/);
    const [[id, fire]] = [...timers];
    timers.delete(id);
    fire();
    await flushJobs();
    assert.equal(readFileSync(toolLog, "utf8").match(/set_summary/g)?.length, 1);
    assert.match(readFileSync(meetings, "utf8"), /Final save\./);

    const data = readFileSync(meetings, "utf8").replace("Final save.", "Polled from Yogurt.");
    writeFileSync(meetings, data);
    [...observedIntervals.values()][0].callback();
    await flushJobs();
    assert.equal(files.get(path), first.replace("Plant herbs by the path.", "Polled from Yogurt."));
  } finally {
    templater = undefined;
    templaterLocalSettings = undefined;
    plugin.settings.templatePath = "";
    plugin.settings.templateEngine = "markdown";
    plugin.settings.twoWaySummary = false;
    plugin.configureSummaryPolling();
    Reflect.deleteProperty(globalThis, "window");
  }
});

test("manual and automatic recording imports share the attachment destination and retry failed tracks", async () => {
  const path = "Projects/Moved meeting.md";
  activeFile = file(path);
  const before = files.get(path)!;
  const microphone = join(dir, "microphone.m4a");
  const call = join(dir, "call.ogg");
  writeFileSync(microphone, "microphone bytes");
  const original = readFileSync(meetings, "utf8");
  const data = JSON.parse(original);
  data[0].audio = [{ track: "me", path: microphone }, { track: "them", path: call }];
  writeFileSync(meetings, JSON.stringify(data));
  try {
    assert.equal(command("import-recording").checkCallback(true), true);
    command("import-recording").checkCallback(false);
    await plugin.jobs;
    assert.equal(binaries.size, 1);
    assert.match(notices.at(-1)!, /Could not copy the call audio track/);
    assert.equal(files.get(path)!.slice(0, before.length), before);

    writeFileSync(call, "call audio bytes");
    plugin.settings.autoImportRecordings = true;
    await plugin.import();
    assert.deepEqual([...binaries.values()].map((bytes) => Buffer.from(bytes).toString()), ["microphone bytes", "call audio bytes"]);
    assert.deepEqual(attachmentSources, [path, path]);
    const note = files.get(path)!;
    assert.match(note, /\*\*Microphone\*\*[\s\S]+\.m4a\]\][\s\S]+\*\*Call audio\*\*[\s\S]+\.ogg\]\]/);
    assert.equal(note.slice(0, before.length), before);
    await plugin.import();
    assert.equal(files.get(path), note);
    assert.equal(binaries.size, 2);
  } finally {
    plugin.settings.autoImportRecordings = false;
    activeFile = null;
    writeFileSync(meetings, original);
  }
});

test("without Yogurt it says to install it", async () => {
  process.env.YOGURT_MCP_HELPER = join(dir, "nothing-here");
  await plugin.import();
  assert.match(notices.at(-1)!, /^Yogurt isn't installed on this computer/);
});
