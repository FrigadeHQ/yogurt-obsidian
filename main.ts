import {
  type App,
  type Editor,
  editorLivePreviewField,
  FuzzySuggestModal,
  type MarkdownFileInfo,
  type MarkdownView,
  Modal,
  Notice,
  normalizePath,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
} from "obsidian";
import { ImportPreview, loadImportFilters, noFilters } from "./src/import-preview.ts";
import { yogurtIdOf, type Meeting } from "./src/notes.ts";
import { hideYogurtMarkers } from "./src/preview-markers.ts";
import { importRecording } from "./src/recordings.ts";
import { loadSummaryState, SummarySync, type SummaryConflict, type SummaryResolution } from "./src/summary-sync.ts";
import { allMeetings, filterMeetings, importMeetings, type ImportFilters, type MeetingList, type Vault } from "./src/sync.ts";
import { templateCreator, type TemplateEngine } from "./src/templates.ts";
import { openYogurt, YogurtError, type Yogurt } from "./src/yogurt.ts";

type Settings = {
  folder: string;
  includeTranscript: boolean;
  syncOnStartup: boolean;
  insert: "summary" | "link";
  twoWaySummary: boolean;
  summaryPollMinutes: number;
  templatePath: string;
  templateEngine: TemplateEngine;
  autoImportRecordings: boolean;
};
const DEFAULTS: Settings = {
  folder: "Yogurt", includeTranscript: false, syncOnStartup: false, insert: "summary",
  twoWaySummary: false, summaryPollMinutes: 5,
  templatePath: "", templateEngine: "markdown",
  autoImportRecordings: false,
};
const SAVE_DEBOUNCE_MS = 900;

function pollMinutes(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1440
    ? value : DEFAULTS.summaryPollMinutes;
}

export default class YogurtPlugin extends Plugin {
  settings: Settings = { ...DEFAULTS };
  private importing = false;
  private loadingPreview = false;
  private importPreview?: ImportPreview;
  private importFilters?: ImportFilters;
  private sync = new SummarySync(loadSummaryState(undefined));
  private jobs: Promise<void> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();
  private ready = false;
  private stopped = false;
  private pollTimer?: number;
  private editTimer?: number;
  private pendingPaths = new Set<string>();
  private connectionRetries = new Set<string>();
  private syncStatus?: HTMLElement;
  private connectionError?: string;
  private syncing = false;

  private syncEnabled = () => this.ready && !this.stopped && this.settings.twoWaySummary;

  async onload() {
    const saved: unknown = await this.loadData();
    if (saved && typeof saved === "object") {
      this.settings = {
        folder: "folder" in saved && typeof saved.folder === "string" ? saved.folder : DEFAULTS.folder,
        includeTranscript: "includeTranscript" in saved && saved.includeTranscript === true,
        syncOnStartup: "syncOnStartup" in saved && saved.syncOnStartup === true,
        insert: "insert" in saved && saved.insert === "link" ? "link" : DEFAULTS.insert,
        twoWaySummary: "twoWaySummary" in saved && saved.twoWaySummary === true,
        summaryPollMinutes: pollMinutes("summaryPollMinutes" in saved ? saved.summaryPollMinutes : undefined),
        templatePath: "templatePath" in saved && typeof saved.templatePath === "string" ? saved.templatePath : DEFAULTS.templatePath,
        templateEngine: "templateEngine" in saved && saved.templateEngine === "templater" ? "templater" : DEFAULTS.templateEngine,
        autoImportRecordings: "autoImportRecordings" in saved && saved.autoImportRecordings === true,
      };
    }
    this.sync = new SummarySync(loadSummaryState(
      saved && typeof saved === "object" && "summarySync" in saved ? saved.summarySync : undefined,
    ));
    this.importFilters = loadImportFilters(saved && typeof saved === "object" && "importFilters" in saved ? saved.importFilters : undefined);
    this.addCommand({ id: "import", name: "Import meetings", callback: () => void this.previewImport() });
    this.addCommand({
      id: "import-recording", name: "Import recording for this meeting",
      checkCallback: (checking) => {
        const note = this.app.workspace.getActiveFile();
        if (!note || note.extension !== "md") return false;
        if (!checking) void this.attachRecording(note);
        return true;
      },
    });
    this.addCommand({
      id: "insert",
      name: "Insert a meeting",
      editorCallback: (editor, view) => this.pickMeeting(editor, view),
    });
    this.addCommand({
      id: "sync-summaries", name: "Sync summaries now",
      callback: () => void this.syncSummaries(true),
    });
    this.addCommand({ id: "review-summary-conflicts", name: "Review sync conflicts", callback: () => this.reviewConflicts() });
    this.addCommand({ id: "summary-sync-status", name: "Show summary sync status", callback: () => this.showSyncStatus() });
    this.addSettingTab(new YogurtSettings(this.app, this));
    this.registerEditorExtension(hideYogurtMarkers(editorLivePreviewField));
    this.syncStatus = this.addStatusBarItem();
    this.syncStatus.addEventListener("click", () => this.showSyncStatus());
    this.renderStatus();
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file instanceof TFile && file.extension === "md" && this.syncEnabled()) this.queueEdit(file.path);
    }));
    this.app.workspace.onLayoutReady(() => {
      this.ready = true;
      if (this.settings.syncOnStartup) {
        if (this.importFilters) void this.import(undefined, this.importFilters).then(() => this.syncSummaries());
        else void this.previewImport();
      }
      this.configureSummaryPolling();
      if (this.syncEnabled() && !this.importing) void this.syncSummaries();
    });
  }

  saveSettings() {
    const save = this.saving.then(() => this.saveData({
      ...this.settings, importFilters: this.importFilters, summarySync: this.sync.state(),
    }));
    this.saving = save.catch(() => undefined);
    return save;
  }

  onunload() {
    this.stopped = true;
    this.importPreview?.close();
    this.configureSummaryPolling();
  }

  configureSummaryPolling() {
    if (this.pollTimer !== undefined) window.clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (this.syncEnabled()) {
      this.pollTimer = window.setInterval(() => {
        if (!this.syncing && !this.importing) void this.syncSummaries();
      }, this.settings.summaryPollMinutes * 60_000);
    } else {
      this.pendingPaths.clear();
      this.connectionRetries.clear();
      if (this.editTimer !== undefined) window.clearTimeout(this.editTimer);
      this.editTimer = undefined;
      this.connectionError = undefined;
    }
    this.renderStatus();
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.jobs.then(job);
    this.jobs = result.then(() => undefined, () => undefined);
    return result;
  }

  private queueEdit(path: string) {
    this.pendingPaths.add(path);
    if (this.editTimer !== undefined) window.clearTimeout(this.editTimer);
    this.editTimer = window.setTimeout(() => {
      this.editTimer = undefined;
      const paths = this.pendingPaths;
      this.pendingPaths = new Set();
      void this.syncSummaries(false, paths);
    }, SAVE_DEBOUNCE_MS);
    this.renderStatus();
  }

  private async syncSummaries(manual = false, paths?: ReadonlySet<string>) {
    if (!this.syncEnabled()) {
      if (manual) new Notice("Enable two-way summary sync in the plugin settings first.");
      return;
    }
    await this.enqueue(async () => {
      if (!this.syncEnabled()) return;
      this.syncing = true;
      this.renderStatus();
      try {
        await withYogurt((yogurt) => this.sync.run(yogurt, this.vault(), {
          paths,
          active: this.syncEnabled,
          canPush: (path) => !this.pendingPaths.has(path),
        }));
        this.connectionError = undefined;
        if (!paths) this.connectionRetries.clear();
        else for (const path of paths) this.connectionRetries.delete(path);
        await this.saveSettings();
        if (manual) this.showSyncStatus();
      } catch (error) {
        this.connectionError = error instanceof YogurtError ? error.message : "Summary sync failed. Try again.";
        if (paths) for (const path of paths) this.connectionRetries.add(path);
        if (manual) tell(error);
      } finally {
        this.syncing = false;
        this.renderStatus();
      }
    });
  }

  private renderStatus() {
    if (!this.syncStatus) return;
    this.syncStatus.toggle(this.settings.twoWaySummary);
    const count = this.sync.conflicts.size;
    this.syncStatus.setText(this.syncing ? "Yogurt: syncing" :
      this.connectionError || this.sync.errors.size ? "Yogurt: sync needs attention" :
      count ? `Yogurt: ${count} conflicts` :
      this.pendingPaths.size ? "Yogurt: edits pending" : "Yogurt sync");
  }

  private showSyncStatus() {
    const last = this.sync.state().lastSuccess;
    const modal = new Modal(this.app);
    modal.setTitle("Summary sync status");
    modal.contentEl.createEl("p", { text: last ? `Last successful poll: ${new Date(last).toLocaleString()}` : "No successful poll yet." });
    modal.contentEl.createEl("p", {
      text: `${new Set([...this.pendingPaths, ...this.connectionRetries]).size} edits pending, ${this.sync.conflicts.size} conflicts, ${this.sync.errors.size} failed, ${this.sync.unlinked.size} notes need linking.`,
    });
    if (this.connectionError) modal.contentEl.createEl("p", { text: this.connectionError });
    if (this.sync.errors.size || this.sync.unlinked.size) {
      const notes = new Map(this.vault().notes().map((note) => [note.id, note.path]));
      const issueList = modal.contentEl.createEl("ul");
      for (const [id, message] of this.sync.errors) {
        issueList.createEl("li", { text: `${notes.get(id) ?? id}: ${message}` });
      }
      for (const id of this.sync.unlinked) {
        issueList.createEl("li", { text: `${notes.get(id) ?? id}: Mark the summary in Source mode to link it.` });
      }
    }
    new Setting(modal.contentEl)
      .addButton((button) => button.setButtonText("Retry sync").onClick(() => {
        modal.close();
        void this.syncSummaries(true);
      }))
      .addButton((button) => button.setButtonText("Review conflicts").onClick(() => {
        modal.close();
        this.reviewConflicts();
      }));
    modal.open();
  }

  private reviewConflicts() {
    const conflicts = [...this.sync.conflicts.values()];
    if (!conflicts.length) {
      new Notice("There are no summary conflicts to review.");
      return;
    }
    new ConflictPicker(this.app, conflicts, (conflict) => {
      new ReviewSummaryModal(this.app, conflict, async (choice) => {
        await this.enqueue(async () => {
          try {
            await withYogurt((yogurt) => this.sync.resolve(yogurt, this.vault(), conflict, choice, this.syncEnabled));
            await this.saveSettings();
          } finally {
            this.renderStatus();
          }
        });
      }).open();
    }).open();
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

  private async previewImport() {
    if (this.stopped || this.importing || this.importPreview || this.loadingPreview) return;
    this.loadingPreview = true;
    const working = new Notice("Loading Yogurt meetings…", 0);
    try {
      const catalog = await this.enqueue(() => withYogurt(allMeetings));
      if (this.stopped) return;
      this.importPreview = new ImportPreview(this.app, catalog, { ...(this.importFilters ?? noFilters) },
        (selection, filters) => void this.import(selection, filters),
        () => { this.importPreview = undefined; },
      );
      this.importPreview.open();
    } catch (error) {
      tell(error);
    } finally {
      working.hide();
      this.loadingPreview = false;
    }
  }

  async import(selection?: MeetingList, filters?: ImportFilters) {
    if (this.importing || this.stopped) return;
    this.importing = true;
    const working = new Notice("Bringing in your meetings from Yogurt…", 0);
    const paths = new Set<string>();
    try {
      const vault = this.vault();
      const templatePath = this.settings.templatePath.trim();
      const createFromTemplate = templatePath ? templateCreator(this.app, vault, templatePath, this.settings.templateEngine) : undefined;
      const { created, updated, preserved, incomplete, tracks, recordingFailures } = await this.enqueue(() => withYogurt(async (yogurt) => {
        const recordingNotes: Array<{ id: string; path: string }> = [];
        const matching = selection ?? (filters ? filterMeetings(await allMeetings(yogurt), filters) : undefined);
        const result = await importMeetings(yogurt, vault, {
          folder: normalizePath(this.settings.folder.trim() || DEFAULTS.folder),
          includeTranscript: this.settings.includeTranscript,
          twoWaySummary: this.settings.twoWaySummary,
          createFromTemplate,
          onImported: (meeting, path) => {
            paths.add(path);
            if (this.settings.autoImportRecordings && !meeting.recording) recordingNotes.push({ id: meeting.id, path });
          },
        }, matching);
        let tracks = 0;
        let recordingFailures = 0;
        for (const { id, path } of recordingNotes) {
          if (!this.settings.autoImportRecordings || this.stopped) break;
          try {
            const file = this.app.vault.getFileByPath(path);
            if (!file) { recordingFailures++; continue; }
            const audio = await importRecording(this.app, yogurt, file, id);
            tracks += audio.added;
            if (audio.errors.length) recordingFailures++;
          } catch {
            recordingFailures++;
          }
        }
        return { ...result, tracks, recordingFailures };
      }));
      const status = created || updated || preserved || incomplete
        ? `Yogurt meetings: ${created} new, ${updated} updated.`
        : "Your Yogurt meetings are up to date.";
      const details = [status];
      if (preserved) details.push(`Preserved existing content for ${preserved} meetings that need review.`);
      if (incomplete) details.push("Some meetings may be missing because too many share the same start time.");
      if (tracks) details.push(`Recording tracks added: ${tracks}.`);
      if (recordingFailures) details.push(`Could not import all recording tracks for ${recordingFailures} meetings. Open a meeting note to retry its recording.`);
      new Notice(details.join(" "), preserved || incomplete || recordingFailures ? 10_000 : undefined);
      if (selection && filters) {
        this.importFilters = filters;
        await this.saveSettings();
      }
    } catch (e) {
      tell(e);
    } finally {
      working.hide();
      this.importing = false;
    }
    if (paths.size && this.syncEnabled() && (selection || !filters)) await this.syncSummaries(false, paths);
  }

  private async attachRecording(note: TFile) {
    try {
      const result = await this.enqueue(async () => {
        const id = yogurtIdOf(await this.app.vault.read(note));
        if (!id) throw new YogurtError("Open an imported Yogurt meeting note to attach its recording.");
        return withYogurt((yogurt) => importRecording(this.app, yogurt, note, id));
      });
      const details: string[] = [];
      if (result.added) details.push(`Recording tracks added: ${result.added}.`);
      details.push(...result.errors);
      if (!details.length) details.push(result.missing ? "Yogurt has no saved recording for this meeting." : "The available recording tracks are already attached.");
      new Notice(details.join(" "), result.errors.length ? 10_000 : undefined);
    } catch (error) {
      tell(error);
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

class ConflictPicker extends FuzzySuggestModal<SummaryConflict> {
  private conflicts: SummaryConflict[];
  private select: (conflict: SummaryConflict) => void;

  constructor(app: App, conflicts: SummaryConflict[], select: (conflict: SummaryConflict) => void) {
    super(app);
    this.conflicts = conflicts;
    this.select = select;
    this.setPlaceholder("Find a conflicted meeting note");
  }

  getItems() { return this.conflicts; }
  getItemText(conflict: SummaryConflict) { return conflict.path; }
  onChooseItem(conflict: SummaryConflict) { this.select(conflict); }
}

class ReviewSummaryModal extends Modal {
  private conflict: SummaryConflict;
  private resolve: (choice: SummaryResolution) => Promise<void>;

  constructor(app: App, conflict: SummaryConflict, resolve: (choice: SummaryResolution) => Promise<void>) {
    super(app);
    this.conflict = conflict;
    this.resolve = resolve;
  }

  onOpen() {
    this.setTitle("Review summary conflict");
    this.contentEl.createEl("p", { text: this.conflict.path });
    const comparison = this.contentEl.createDiv({ cls: "yogurt-summary-comparison" });
    for (const [label, text] of [["Obsidian", this.conflict.local], ["Yogurt", this.conflict.remote]]) {
      const column = comparison.createDiv();
      column.createEl("h3", { text: label });
      column.createEl("pre", { text, cls: "yogurt-summary-version" });
    }
    let markdown = this.conflict.local;
    new Setting(this.contentEl).setName("Merged summary")
      .addTextArea((area) => area.setValue(markdown).onChange((value) => { markdown = value; }));
    const actions = new Setting(this.contentEl);
    let busy = false;
    const choose = async (choice: SummaryResolution) => {
      if (busy) return;
      busy = true;
      try {
        await this.resolve(choice);
        this.close();
        new Notice("Summary conflict resolved.");
      } catch (error) {
        tell(error);
      } finally {
        busy = false;
      }
    };
    actions
      .addButton((button) => button.setButtonText("Keep Obsidian").onClick(() => void choose({ side: "obsidian" })))
      .addButton((button) => button.setButtonText("Keep Yogurt").onClick(() => void choose({ side: "yogurt" })))
      .addButton((button) => button.setButtonText("Save merged summary").onClick(() => void choose({ side: "merge", markdown })));
  }

  onClose() { this.contentEl.empty(); }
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
        name: "Template file",
        desc: "Vault-relative path to a Markdown template for new meeting notes. Leave blank for the built-in layout.",
        render: (setting: Setting) => {
          setting.addText((field) => field.setPlaceholder("Templates/Meeting.md").setValue(s.templatePath).onChange((value) => {
            s.templatePath = value;
            void save();
          }));
        },
      },
      {
        name: "Template engine",
        desc: "Use plain markdown or run the selected template once with Templater.",
        render: (setting: Setting) => {
          setting.addDropdown((dropdown) => dropdown
            .addOptions({ markdown: "Plain markdown", templater: "Templater" })
            .setValue(s.templateEngine)
            .onChange((value) => {
              s.templateEngine = value === "templater" ? "templater" : "markdown";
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
        desc: "Use the filters from your last confirmed import. On first use, review the preview to choose filters. Yogurt needs to be open.",
        render: (setting: Setting) => {
          setting.addToggle((t) => t.setValue(s.syncOnStartup).onChange((v) => {
            s.syncOnStartup = v;
            void save();
          }));
        },
      },
      {
        name: "Import recordings automatically",
        desc: "Copy available audio to the vault when importing meetings. To attach audio on demand, use “Import recording for this meeting”.",
        render: (setting: Setting) => {
          setting.addToggle((toggle) => toggle.setValue(s.autoImportRecordings).onChange((value) => {
            s.autoImportRecordings = value;
            void save();
          }));
        },
      },
      {
        name: "Two-way summary sync",
        desc: "Sync the marked summary when you save a note. This requires “Let AI apps make changes” in Yogurt.",
        render: (setting: Setting) => {
          setting.addToggle((toggle) => toggle.setValue(s.twoWaySummary).onChange(async (value) => {
            s.twoWaySummary = value;
            this.plugin.configureSummaryPolling();
            await save();
          }));
        },
      },
      {
        name: "Yogurt polling interval",
        desc: "Minutes between checks for updated summaries, from 1 to 1440. The default is 5.",
        render: (setting: Setting) => {
          setting.addText((field) => field.setValue(String(s.summaryPollMinutes)).onChange(async (value) => {
            const minutes = Number(value.trim());
            if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
            s.summaryPollMinutes = minutes;
            this.plugin.configureSummaryPolling();
            await save();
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
