// Where the installed Yogurt keeps its helper, the program AI apps start to read meetings.
// The same places as integrations/mcp/src/find.mjs in the Yogurt repo, kept in step with it.
import { accessSync, constants, readFileSync } from "node:fs";
import nodePath from "node:path";

type Env = Record<string, string | undefined>;

function profileFolder(platform: string, env: Env, home: string): string | undefined {
  const path = platform === "win32" ? nodePath.win32 : nodePath.posix;
  if (env.YOGURT_USER_DATA) return env.YOGURT_USER_DATA;
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "Yogurt");
  if (platform === "win32") return env.APPDATA ? path.join(env.APPDATA, "Yogurt") : undefined;
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Yogurt");
}

function helperPlaces(platform: string, env: Env, home: string, read: (file: string) => string | undefined): string[] {
  const path = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const profile = profileFolder(platform, env, home);
  if (platform === "darwin") {
    const inside = ["Yogurt.app", "Contents", "Resources", "bin", "yogurt-mcp"];
    return [path.join("/Applications", ...inside), path.join(home, "Applications", ...inside)];
  }
  if (platform === "win32") {
    const inside = ["resources", "bin", "yogurt-mcp.exe"];
    // Yogurt writes where it was installed each time it opens, which covers a folder the person chose
    const exe = profile && read(path.join(profile, "mcp-launch"))?.trim();
    return [
      exe && path.join(path.dirname(exe), ...inside),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "Yogurt", ...inside),
    ].filter((p): p is string => !!p);
  }
  // Linux: the AppImage mounts somewhere new each time, so Yogurt keeps a copy of the helper in its profile folder
  return profile ? [path.join(profile, "bin", "yogurt-mcp")] : [];
}

/** The helper, or undefined when Yogurt isn't installed (or, on Windows and Linux, hasn't been opened yet). YOGURT_MCP_HELPER wins. */
export function findHelper({
  platform = process.platform as string,
  env = process.env as Env,
  home = env.HOME || env.USERPROFILE || "",
  runs = canRun,
  read = readText,
}: {
  platform?: string;
  env?: Env;
  home?: string;
  runs?: (file: string) => boolean;
  read?: (file: string) => string | undefined;
} = {}): string | undefined {
  const places = env.YOGURT_MCP_HELPER ? [env.YOGURT_MCP_HELPER] : helperPlaces(platform, env, home, read);
  return places.find(runs);
}

function canRun(file: string) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readText(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
