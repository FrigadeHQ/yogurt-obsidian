import { type App, Modal, Setting } from "obsidian";
import { meetingDay } from "./notes.ts";
import { filterMeetings, folderKey, type ImportFilters, type MeetingList } from "./sync.ts";

export const noFilters: ImportFilters = { folder: "", from: "", to: "" };

export function loadImportFilters(value: unknown): ImportFilters | undefined {
  if (!value || typeof value !== "object" ||
      !("folder" in value) || typeof value.folder !== "string" ||
      !("from" in value) || typeof value.from !== "string" ||
      !("to" in value) || typeof value.to !== "string" ||
      ![value.from, value.to].every((date) => !date || /^\d{4}-\d{2}-\d{2}$/.test(date)) ||
      (value.from && value.to && value.from > value.to)) return;
  return { folder: value.folder, from: value.from, to: value.to };
}

export class ImportPreview extends Modal {
  private readonly catalog: MeetingList;
  private readonly filters: ImportFilters;
  private readonly onConfirm: (selection: MeetingList, filters: ImportFilters) => void;
  private readonly onDismiss: () => void;

  constructor(
    app: App,
    catalog: MeetingList,
    filters: ImportFilters,
    onConfirm: (selection: MeetingList, filters: ImportFilters) => void,
    onDismiss: () => void,
  ) {
    super(app);
    this.catalog = catalog;
    this.filters = filters;
    this.onConfirm = onConfirm;
    this.onDismiss = onDismiss;
  }

  onOpen() {
    this.setTitle("Import Yogurt meetings");
    const folders = new Map(this.catalog.meetings.flatMap((meeting) =>
      meeting.folders.map((entry) => [folderKey(entry), entry.name] as const)));
    const names = new Map<string, number>();
    for (const name of folders.values()) names.set(name, (names.get(name) ?? 0) + 1);
    new Setting(this.contentEl).setName("Yogurt folder").addDropdown((dropdown) => {
      dropdown.addOption("", "All folders");
      for (const [key, name] of [...folders].sort((a, b) => a[1].localeCompare(b[1]))) {
        dropdown.addOption(key, names.get(name) === 1 ? name : `${name} (${key.slice(key.indexOf(":") + 1)})`);
      }
      if (this.filters.folder && !folders.has(this.filters.folder)) {
        dropdown.addOption(this.filters.folder, "Previously selected folder (unavailable)");
      }
      dropdown.setValue(this.filters.folder).onChange((folder) => {
        this.filters.folder = folder;
        render();
      });
    });
    const dates: Array<["from" | "to", string]> = [["from", "From date"], ["to", "Through date"]];
    for (const [key, label] of dates) {
      new Setting(this.contentEl).setName(label).addText((field) => {
        field.inputEl.type = "date";
        field.inputEl.setAttribute("aria-label", label);
        field.setValue(this.filters[key]).onChange((date) => {
          this.filters[key] = date;
          render();
        });
      });
    }

    if (this.catalog.incomplete) {
      this.contentEl.createEl("p", { text: "Some meetings may be missing because too many share the same start time." });
    }
    const status = this.contentEl.createEl("p", { attr: { role: "status" } });
    const rows = this.contentEl.createEl("ul", { cls: "yogurt-import-preview" });
    const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    footer.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    const confirm = footer.createEl("button", { cls: "mod-cta" });
    let selection: MeetingList;
    const render = () => {
      const { from, to } = this.filters;
      const invalid = !!from && !!to && from > to;
      selection = filterMeetings(this.catalog, this.filters);
      const count = selection.meetings.length;
      const label = `${count} ${count === 1 ? "meeting" : "meetings"}`;
      status.setText(invalid ? "The start date must be on or before the end date." :
        count ? `${label} to import or update.` : "No meetings match these filters.");
      rows.empty();
      for (const meeting of selection.meetings) {
        const details = [meetingDay(meeting.start), ...meeting.folders.map(({ name }) => name)].filter(Boolean);
        const row = rows.createEl("li");
        row.createDiv({ text: meeting.title || "Untitled meeting" });
        if (details.length) row.createEl("small", { text: details.join(" · ") });
      }
      confirm.disabled = invalid || !count;
      confirm.setText(count ? `Import ${label}` : "Import");
    };
    confirm.addEventListener("click", () => {
      if (confirm.disabled) return;
      this.close();
      this.onConfirm(selection, this.filters);
    });
    render();
  }

  onClose() {
    this.contentEl.empty();
    this.onDismiss();
  }
}
