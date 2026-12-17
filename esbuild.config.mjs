// Bundles main.ts into main.js, the one script Obsidian loads. Obsidian and Node's own modules come from Obsidian itself.
import { builtinModules } from "node:module";
import esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
  format: "cjs",
  platform: "node",
  target: "es2022",
  outfile: "main.js",
  logLevel: "warning",
});
