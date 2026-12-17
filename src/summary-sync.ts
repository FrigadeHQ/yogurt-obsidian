import { adoptSummary, containsSummaryMarker, digest, readSummary, replaceSummary, summaryMarkdown, yogurtIdOf } from "./notes.ts";
import type { Vault } from "./sync.ts";
import { getSummary, YogurtError, type Yogurt } from "./yogurt.ts";

type Connection = Pick<Yogurt, "call" | "verifySummaryWrite">;
type Note = { id: string; path: string };

export type SummaryConflict = Note & { local: string; remote: string };
export type SummaryResolution = { side: "obsidian" | "yogurt" } | { side: "merge"; markdown: string };
type SummaryState = { baselines: Record<string, string>; lastSuccess?: number };
type Options = { paths?: ReadonlySet<string>; active: () => boolean; canPush?: (path: string) => boolean };

const stale = () => new YogurtError("The note or Yogurt summary changed during sync. Refresh and try again.");

export function loadSummaryState(value: unknown): SummaryState {
  const baselines: Array<[string, string]> = [];
  if (value && typeof value === "object" && "baselines" in value && value.baselines &&
      typeof value.baselines === "object" && !Array.isArray(value.baselines)) {
    for (const [id, hash] of Object.entries(value.baselines)) {
      if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) baselines.push([id, hash]);
    }
  }
  const lastSuccess = value && typeof value === "object" && "lastSuccess" in value &&
    typeof value.lastSuccess === "number" && Number.isFinite(value.lastSuccess) ? value.lastSuccess : undefined;
  return { baselines: Object.fromEntries(baselines), lastSuccess };
}

async function indexedNotes(vault: Vault) {
  const byId = new Map<string, string[]>();
  for (const note of vault.notes()) {
    const id = note.unread ? yogurtIdOf(await vault.read(note.path)) : note.id;
    if (!id) continue;
    const paths = byId.get(id);
    if (paths) paths.push(note.path);
    else byId.set(id, [note.path]);
  }
  return byId;
}

async function patch(vault: Vault, path: string, update: (text: string) => string | undefined) {
  let applied = false;
  await vault.process(path, (text) => {
    const next = update(text);
    if (next === undefined) return text;
    applied = true;
    return next;
  });
  if (!applied) throw stale();
}

export class SummarySync {
  private baselines: Map<string, string>;
  private lastSuccess?: number;
  readonly conflicts = new Map<string, SummaryConflict>();
  readonly errors = new Map<string, string>();
  readonly unlinked = new Set<string>();

  constructor(saved: SummaryState) {
    this.baselines = new Map(Object.entries(saved.baselines));
    this.lastSuccess = saved.lastSuccess;
  }

  state(): SummaryState {
    return { baselines: Object.fromEntries(this.baselines), lastSuccess: this.lastSuccess };
  }

  async run(yogurt: Connection, vault: Vault, options: Options) {
    const byId = await indexedNotes(vault);
    if (!options.paths) {
      this.conflicts.clear();
      this.errors.clear();
      this.unlinked.clear();
    }
    let failed = false;
    for (const [id, paths] of byId) {
      if (!options.active()) return;
      if (options.paths && !paths.some((path) => options.paths?.has(path))) continue;
      this.errors.delete(id);
      this.unlinked.delete(id);
      if (paths.length !== 1) {
        this.conflicts.delete(id);
        this.errors.set(id, "Multiple Obsidian notes have the same Yogurt ID. Keep the ID on only the note you want to sync.");
        failed = true;
        continue;
      }
      try {
        await this.reconcile(yogurt, vault, { id, path: paths[0] }, options);
      } catch (error) {
        this.errors.set(id, error instanceof YogurtError ? error.message : "Could not sync this meeting. Try again.");
        failed = true;
      }
    }
    if (!failed && options.active() && !options.paths) this.lastSuccess = Date.now();
  }

  private async reconcile(yogurt: Connection, vault: Vault, note: Note, options: Options) {
    const before = await vault.read(note.path);
    if (yogurtIdOf(before) !== note.id) throw stale();
    let local = readSummary(before);
    const baseline = this.baselines.get(note.id);
    // A save outside the summary (including the plugin's own writes) needs no remote call.
    if (options.paths && local !== undefined && baseline === digest(local) && !this.conflicts.has(note.id)) return;

    const remote = await getSummary(yogurt, note.id);
    if (!options.active()) return;
    if (local === undefined) {
      this.conflicts.delete(note.id);
      if (baseline !== undefined || containsSummaryMarker(before) || containsSummaryMarker(remote)) {
        this.unlinked.add(note.id);
        return;
      }
      const exported = await yogurt.call("export_meeting", { id: note.id });
      if (!adoptSummary(before, remote, exported)) {
        this.unlinked.add(note.id);
        return;
      }
      if (!options.active()) return;
      await patch(vault, note.path, (current) =>
        yogurtIdOf(current) === note.id ? adoptSummary(current, remote, exported) : undefined,
      );
      local = remote;
    }

    if (local === remote) {
      this.agree(note.id, remote);
    } else if (baseline === digest(local)) {
      this.conflicts.delete(note.id);
      await this.updateLocal(vault, note, local, remote, options.active);
      this.agree(note.id, remote);
    } else if (baseline === digest(remote)) {
      if (options.canPush?.(note.path) === false) return;
      this.conflicts.delete(note.id);
      const active = () => options.active() && options.canPush?.(note.path) !== false;
      await this.updateRemote(yogurt, vault, note, local, remote, local, active);
      this.agree(note.id, local);
    } else {
      this.conflicts.set(note.id, { ...note, local, remote });
    }
  }

  async resolve(yogurt: Connection, vault: Vault, conflict: SummaryConflict, choice: SummaryResolution, active: () => boolean) {
    if (!active()) throw stale();
    const paths = (await indexedNotes(vault)).get(conflict.id);
    if (paths?.length !== 1) throw stale();
    const note = { id: conflict.id, path: paths[0] };
    const local = await vault.read(note.path);
    if (yogurtIdOf(local) !== note.id || readSummary(local) !== conflict.local ||
        await getSummary(yogurt, note.id) !== conflict.remote) throw stale();
    const text = choice.side === "merge" ? summaryMarkdown(choice.markdown) :
      choice.side === "obsidian" ? conflict.local : conflict.remote;
    if (containsSummaryMarker(text)) throw new YogurtError("Remove the reserved Yogurt marker lines from the summary.");
    if (text !== conflict.remote) await this.updateRemote(yogurt, vault, note, conflict.local, conflict.remote, text, active);
    if (text !== conflict.local) await this.updateLocal(vault, note, conflict.local, text, active);
    this.agree(note.id, text);
  }

  private agree(id: string, text: string) {
    this.baselines.set(id, digest(text));
    this.conflicts.delete(id);
    this.errors.delete(id);
  }

  private async updateLocal(vault: Vault, note: Note, local: string, remote: string, active: () => boolean) {
    if (containsSummaryMarker(remote)) throw new YogurtError("The Yogurt summary contains reserved sync markers.");
    await patch(vault, note.path, (current) =>
      active() && yogurtIdOf(current) === note.id && readSummary(current) === local ? replaceSummary(current, remote) : undefined,
    );
  }

  private async updateRemote(yogurt: Connection, vault: Vault, note: Note, local: string, remote: string, next: string, active: () => boolean) {
    await yogurt.verifySummaryWrite();
    const latest = await getSummary(yogurt, note.id);
    const current = await vault.read(note.path);
    if (!active() || latest !== remote || yogurtIdOf(current) !== note.id || readSummary(current) !== local) throw stale();
    await yogurt.call("set_summary", { id: note.id, markdown: next });
    if (await getSummary(yogurt, note.id) !== next) throw stale();
  }
}
