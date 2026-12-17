import {
  type App,
  type Editor,
  editorLivePreviewField,
  FuzzySuggestModal,
  type MarkdownFileInfo,
  type MarkdownView,
  Notice,
  normalizePath,
  Plugin,
  PluginSettingTab,
  Setting,
} from "obsidian";
import type { Meeting } from "./src/notes.ts";
import { hideYogurtMarkers } from "./src/preview-markers.ts";
import { importMeetings, type Vault } from "./src/sync.ts";
import { openYogurt, YogurtError, type Yogurt } from "./src/yogurt.ts";

type Settings = { folder: string; includeTranscript: boolean; syncOnStartup: boolean; insert: "summary" | "link" };
const DEFAULTS: Settings = { folder: "Yogurt", includeTranscript: false, syncOnStartup: false, insert: "summary" };

export default class YogurtPlugin extends Plugin {
  settings: Settings = { ...DEFAULTS };
  private importing = false;

  async onload() {
    const saved: unknown = await this.loadData();
    if (saved && typeof saved === "object") {
      this.settings = {
        folder: "folder" in saved && typeof saved.folder === "string" ? saved.folder : DEFAULTS.folder,
        includeTranscript: "includeTranscript" in saved && saved.includeTranscript === true,
        syncOnStartup: "syncOnStartup" in saved && saved.syncOnStartup === true,
        insert: "insert" in saved && saved.insert === "link" ? "link" : DEFAULTS.insert,
      };
    }
    this.addCommand({ id: "import", name: "Import meetings", callback: () => this.import() });
    this.addCommand({
      id: "insert",
      name: "Insert a meeting",
      editorCallback: (editor, view) => this.pickMeeting(editor, view),
    });
    this.addSettingTab(new YogurtSettings(this.app, this));
    this.registerEditorExtension(hideYogurtMarkers(editorLivePreviewField));
    // after the vault's notes and their properties are loaded, so notes already imported are found
    if (this.settings.syncOnStartup) this.app.workspace.onLayoutReady(() => this.import());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /** the vault as import sees it: notes with their yogurt-id, read from Obsidian's own index of properties */
  private vault(): Vault {
    const { vault, metadataCache } = this.app;
    const file = (path: string) => {
      const found = vault.getFileByPath(path);
      if (!found) throw new YogurtError("A meeting note moved during import. Run the import again.");
      return found;
    };
    return {
      notes: () =>
        vault.getMarkdownFiles().map((f) => {
          const cache = metadataCache.getFileCache(f);
          const id: unknown = cache?.frontmatter?.["yogurt-id"];
          return { path: f.path, id: typeof id === "string" || typeof id === "number" ? String(id) : undefined, unread: !cache };
        }),
      read: (path) => vault.read(file(path)),
      process: async (path, update) => {
        await vault.process(file(path), update);
      },
      create: async (path, text) => {
        const folder = path.slice(0, path.lastIndexOf("/"));
        if (folder && !vault.getFolderByPath(folder)) await vault.createFolder(folder);
        await vault.create(path, text);
      },
    };
  }

  async import() {
    if (this.importing) return;
    this.importing = true;
    const working = new Notice("Bringing in your meetings from Yogurt…", 0);
    try {
      const { created, updated, preserved, incomplete } = await withYogurt((yogurt) =>
        importMeetings(yogurt, this.vault(), {
          folder: normalizePath(this.settings.folder.trim() || DEFAULTS.folder),
          includeTranscript: this.settings.includeTranscript,
        }),
      );
      const status = created || updated || preserved || incomplete
        ? `Yogurt meetings: ${created} new, ${updated} updated.`
        : "Your Yogurt meetings are up to date.";
      const details = [status];
      if (preserved) details.push(`Preserved existing content for ${preserved} meetings that need review.`);
      if (incomplete) details.push("Some meetings may be missing because too many share the same start time.");
      new Notice(details.join(" "), preserved || incomplete ? 10_000 : undefined);
    } catch (e) {
      tell(e);
    } finally {
      working.hide();
      this.importing = false;
    }
  }

  private async pickMeeting(editor: Editor, view: MarkdownView | MarkdownFileInfo) {
    try {
      const meetings = await withYogurt(async (y) => JSON.parse(await y.call("list_meetings", { limit: 100 })) as Meeting[]);
      if (!meetings.length) return void new Notice("There are no meetings in Yogurt yet.");
      new MeetingPicker(this.app, meetings, (m) => void this.insert(m, editor, view)).open();
    } catch (e) {
      tell(e);
    }
  }

  private async insert(m: Meeting, editor: Editor, view: MarkdownView | MarkdownFileInfo) {
    try {
      const note = this.settings.insert === "link" ? this.vault().notes().find((n) => n.id === m.id) : undefined;
      const file = note && this.app.vault.getFileByPath(note.path);
      if (file) {
        editor.replaceSelection(this.app.fileManager.generateMarkdownLink(file, view.file?.path ?? ""));
        return;
      }
      const got = await withYogurt(async (y) => {
        const response: unknown = JSON.parse(await y.call("get_meeting", { id: m.id }));
        if (!response || typeof response !== "object") throw new YogurtError("Yogurt returned an invalid meeting.");
        return response;
      });
      const summary = "summary" in got && typeof got.summary === "string" ? got.summary.trim() : "";
      const notes = "myNotes" in got && typeof got.myNotes === "string" ? got.myNotes.trim() : "";
      const text = summary || notes;
      if (!text) return void new Notice("This meeting has no summary yet.");
      editor.replaceSelection(text + "\n");
    } catch (e) {
      tell(e);
    }
  }
}

/** one helper for one job, always closed after */
async function withYogurt<T>(job: (yogurt: Yogurt) => Promise<T>): Promise<T> {
  const yogurt = await openYogurt();
  try {
    return await job(yogurt);
  } finally {
    yogurt.close();
  }
}

function tell(e: unknown) {
  if (!(e instanceof YogurtError)) console.error("Yogurt:", e);
  new Notice(e instanceof YogurtError ? e.message : "Something went wrong talking to Yogurt. Try again.", 10_000);
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

class MeetingPicker extends FuzzySuggestModal<Meeting> {
  private meetings: Meeting[];
  private chosen: (m: Meeting) => void;
  constructor(app: App, meetings: Meeting[], chosen: (m: Meeting) => void) {
    super(app);
    this.meetings = meetings;
    this.chosen = chosen;
    this.setPlaceholder("Find a meeting");
  }
  getItems() {
    return this.meetings;
  }
  getItemText(m: Meeting) {
    return `${m.title} · ${when(m.start)}`;
  }
  onChooseItem(m: Meeting) {
    this.chosen(m);
  }
}

class YogurtSettings extends PluginSettingTab {
  private plugin: YogurtPlugin;
  constructor(app: App, plugin: YogurtPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions() {
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();
    return [
      {
        name: "Folder",
        desc: "Where new meeting notes go. Notes you've moved elsewhere stay where you put them.",
        render: (setting: Setting) => {
          setting.addText((t) => t.setPlaceholder(DEFAULTS.folder).setValue(s.folder).onChange((v) => {
            s.folder = v;
            void save();
          }));
        },
      },
      {
        name: "Include the transcript",
        desc: "Add what was said, line by line, under its own heading at the end of each imported section.",
        render: (setting: Setting) => {
          setting.addToggle((t) => t.setValue(s.includeTranscript).onChange((v) => {
            s.includeTranscript = v;
            void save();
          }));
        },
      },
      {
        name: "Import when Obsidian opens",
        desc: "Bring in new and changed meetings each time you open Obsidian. Yogurt needs to be open.",
        render: (setting: Setting) => {
          setting.addToggle((t) => t.setValue(s.syncOnStartup).onChange((v) => {
            s.syncOnStartup = v;
            void save();
          }));
        },
      },
      {
        name: "Insert a meeting as",
        desc: "What “Insert a meeting” puts in your note. A link needs the meeting imported first; until then, you get its summary.",
        render: (setting: Setting) => {
          setting.addDropdown((d) => d
            .addOptions({ summary: "Its summary", link: "A link to its note" })
            .setValue(s.insert)
            .onChange((v) => {
              s.insert = v === "link" ? "link" : "summary";
              void save();
            }));
        },
      },
    ];
  }

  // Obsidian versions before 1.13 use the same definitions through the legacy tab.
  display() {
    this.containerEl.empty();
    for (const { name, desc, render } of this.getSettingDefinitions()) {
      render(new Setting(this.containerEl).setName(name).setDesc(desc));
    }
  }
}
