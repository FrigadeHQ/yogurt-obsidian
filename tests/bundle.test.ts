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
    },
  ]),
);
const helper = join(dir, "yogurt-mcp");
writeFileSync(
  helper,
  `#!/bin/sh\nFAKE_MEETINGS='${meetings}' exec '${process.execPath}' '${fileURLToPath(new URL("fake-yogurt.mjs", import.meta.url))}'\n`,
);
chmodSync(helper, 0o755);
process.env.YOGURT_MCP_HELPER = helper;

const notices: string[] = [];
const files = new Map<string, string>();
const unindexed = new Set<string>();
const file = (path: string) => (files.has(path) ? { path } : null);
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
    async loadData() {
      return null;
    }
    async saveData() {}
  },
  PluginSettingTab: class {},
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
};
const app = {
  workspace: { onLayoutReady: (f: () => void) => f() },
  metadataCache: {
    getFileCache: (f: { path: string }) => {
      if (unindexed.has(f.path)) return null;
      const id = /^yogurt-id: (.+)$/m.exec(files.get(f.path) ?? "")?.[1];
      return { frontmatter: id ? { "yogurt-id": id } : undefined };
    },
  },
  vault: {
    getMarkdownFiles: () => [...files.keys()].map((path) => ({ path })),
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
  },
  fileManager: { generateMarkdownLink: (f: { path: string }) => `[[${f.path.replace(/\.md$/, "")}]]` },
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

test("it offers the two commands and starts with the agreed settings", () => {
  assert.deepEqual(plugin.commands.map((c: { id: string }) => c.id), ["import", "insert"]);
  assert.deepEqual(plugin.settings, { folder: "Yogurt", includeTranscript: false, syncOnStartup: false, insert: "summary" });
  assert.equal(files.size, 0, "nothing is imported on start unless asked");
});

test("Import meetings from Yogurt writes a note and says what it did", async () => {
  await plugin.import();
  assert.deepEqual([...files.keys()], ["Yogurt/Garden planning 2026-11-03.md"]);
  assert.match(files.get("Yogurt/Garden planning 2026-11-03.md")!, /^---\nyogurt-id: m-1\n/);
  assert.equal(notices.at(-1), "Yogurt meetings: 1 new, 0 updated.");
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

test("without Yogurt it says to install it", async () => {
  process.env.YOGURT_MCP_HELPER = join(dir, "nothing-here");
  await plugin.import();
  assert.match(notices.at(-1)!, /^Yogurt isn't installed on this computer/);
});
