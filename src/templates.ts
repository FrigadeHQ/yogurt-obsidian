import { normalizePath, requireApiVersion, TFile, type App } from "obsidian";
import type { CreateFromTemplate, Vault } from "./sync.ts";
import { YogurtError } from "./yogurt.ts";

export type TemplateEngine = "markdown" | "templater";

type TemplaterPlugin = {
  settings: {
    trigger_on_file_creation?: boolean;
    ignore_folders_on_creation?: { folder: string }[];
  };
  templater: {
    create_new_note_from_template(template: TFile, folder: string, filename: string, open: boolean): Promise<TFile | undefined>;
  };
};

/** Obsidian does not expose a public cross-plugin registry. Keep this integration here. */
function installedTemplater(app: App): TemplaterPlugin | undefined {
  const registry: unknown = Reflect.get(app, "plugins");
  if (!registry || typeof registry !== "object") return;
  const getPlugin: unknown = Reflect.get(registry, "getPlugin");
  if (typeof getPlugin !== "function") return;
  const plugin: unknown = Reflect.apply(getPlugin, registry, ["templater-obsidian"]);
  if (!plugin || typeof plugin !== "object") return;
  const core: unknown = Reflect.get(plugin, "templater");
  const settings: unknown = Reflect.get(plugin, "settings");
  if (!core || typeof core !== "object" || typeof Reflect.get(core, "create_new_note_from_template") !== "function" ||
      !settings || typeof settings !== "object") {
    throw new YogurtError("The installed Templater interface is unsupported. Update Templater before importing with a template.");
  }
  return plugin as TemplaterPlugin;
}

function assertSingleTemplateRun(app: App, plugin: TemplaterPlugin, folder: string) {
  const local: unknown = requireApiVersion("1.8.7") ? app.loadLocalStorage("templater-local-settings") : undefined;
  const automatic: unknown = local && typeof local === "object" ? Reflect.get(local, "trigger_on_file_creation") : undefined;
  if (!(typeof automatic === "boolean" ? automatic : plugin.settings.trigger_on_file_creation)) return;
  const exclusions = plugin.settings.ignore_folders_on_creation;
  const excluded = Array.isArray(exclusions) && exclusions.some((entry) => {
    if (!entry || typeof entry.folder !== "string" || !entry.folder.trim()) return false;
    const path = normalizePath(entry.folder);
    return path === "/" || folder === path || folder.startsWith(path + "/");
  });
  if (!excluded) {
    throw new YogurtError(`Add “${folder}” to Templater’s excluded folders for file creation before importing with a template.`);
  }
}

export function templateCreator(
  app: App,
  vault: Pick<Vault, "create">,
  templatePath: string,
  engine: TemplateEngine,
): CreateFromTemplate {
  return async (path, render) => {
    const template = app.vault.getFileByPath(normalizePath(templatePath));
    if (!(template instanceof TFile) || template.extension !== "md") {
      throw new YogurtError("Select an existing Markdown file as the meeting template.");
    }

    const slash = path.lastIndexOf("/");
    const folder = slash < 0 ? "/" : path.slice(0, slash);
    const templater = installedTemplater(app);
    if (templater) assertSingleTemplateRun(app, templater, folder);

    if (engine === "markdown") {
      const shell = await app.vault.read(template);
      if (shell.includes("<%")) {
        throw new YogurtError("The meeting template contains Templater commands. Select the Templater engine to run them.");
      }
      let note: string;
      try {
        note = render(shell);
      } catch (error) {
        if (error instanceof Error) throw new YogurtError(error.message);
        throw error;
      }
      await vault.create(path, note);
      return path;
    }

    if (!templater) throw new YogurtError("Enable Templater before importing with the Templater engine.");
    if (folder !== "/" && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
    const filename = path.slice(slash + 1, -".md".length);
    // Only the chosen template goes through Templater. Meeting content is added after it finishes.
    const created = await templater.templater.create_new_note_from_template(template, folder, filename, false);
    if (!(created instanceof TFile) || created.extension !== "md" || app.vault.getFileByPath(created.path) !== created ||
        created === template) {
      throw new YogurtError("Templater did not return a new Markdown note. The template may have failed or been cancelled.");
    }
    try {
      await app.vault.process(created, render);
    } catch (error) {
      const reason = error instanceof Error ? ` ${error.message}` : "";
      throw new YogurtError(`Templater created “${created.path}” but Yogurt could not add the meeting.${reason}`);
    }
    return created.path;
  };
}
