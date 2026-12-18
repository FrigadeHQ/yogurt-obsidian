import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import type { App, TFile } from "obsidian";
import { digest, yogurtIdOf } from "./notes.ts";
import { YogurtError, type Yogurt } from "./yogurt.ts";

const labels = { me: "Microphone", them: "Call audio" };
type Track = keyof typeof labels;
const audioExtensions = new Set([".aac", ".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".webm"]);
const importedTracks = /^!.* <!-- yogurt:recording:(me|them) -->(?:\r?\n|$)/gm;

function trackOf(file: unknown): file is { track: Track; path: string } {
  return !!file && typeof file === "object" && "track" in file && (file.track === "me" || file.track === "them") &&
    "path" in file && typeof file.path === "string" && isAbsolute(file.path);
}

async function copyTrack(app: App, note: TFile, id: string, track: Track, source: string): Promise<TFile> {
  const extension = extname(source).toLowerCase();
  if (!audioExtensions.has(extension) || !(await stat(source)).isFile()) throw new Error("Invalid recording file");
  const bytes = await readFile(source);
  if (!bytes.length) throw new Error("Empty recording file");

  // A meeting- and content-specific name also locates a copy left behind if linking the note failed.
  const content = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  const stem = `Yogurt ${digest(id).slice(0, 16)} ${labels[track]} ${content}`;
  const existing = app.vault.getFiles().find((file) => file.extension === extension.slice(1) &&
    (file.basename === stem || (file.basename.startsWith(stem + " ") && /^\(?\d+\)?$/.test(file.basename.slice(stem.length + 1)))));
  if (existing) return existing;

  const path = await app.fileManager.getAvailablePathForAttachment(stem + extension, note.path);
  const data = bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : new Uint8Array(bytes).buffer;
  return app.vault.createBinary(path, data);
}

export async function importRecording(app: App, yogurt: Pick<Yogurt, "call">, note: TFile, id: string) {
  const initial = await app.vault.read(note);
  if (yogurtIdOf(initial) !== id) throw new YogurtError("The note's Yogurt meeting changed. Reopen the meeting note and retry.");
  const linked = new Set([...initial.matchAll(importedTracks)].map((match) => match[1]));
  const errors: string[] = [];
  if (linked.size === 2) return { added: 0, missing: false, errors };

  const response: unknown = JSON.parse(await yogurt.call("get_audio", { id }));
  if (!response || typeof response !== "object" || !("files" in response) || !Array.isArray(response.files)) {
    throw new YogurtError("Yogurt returned an invalid recording list.");
  }
  const copied = new Map<Track, TFile>();
  for (const track of response.files) {
    if (!trackOf(track)) {
      errors.push("Yogurt returned an invalid recording track.");
      continue;
    }
    if (linked.has(track.track) || copied.has(track.track)) continue;
    try {
      copied.set(track.track, await copyTrack(app, note, id, track.track, track.path));
    } catch {
      errors.push(`Could not copy the ${labels[track.track].toLowerCase()} track.`);
    }
  }

  let added = 0;
  if (copied.size) {
    await app.vault.process(note, (current) => {
      if (yogurtIdOf(current) !== id) throw new YogurtError("The note's Yogurt meeting changed before the recording could be linked.");
      const matches = [...current.matchAll(importedTracks)];
      const alreadyLinked = new Set(matches.map((match) => match[1]));
      const eol = current.includes("\r\n") ? "\r\n" : "\n";
      const additions = [...copied].filter(([track]) => !alreadyLinked.has(track)).map(([track, file]) => {
        const embed = "!" + app.fileManager.generateMarkdownLink(file, note.path);
        return `**${labels[track]}**${eol}${eol}${embed} <!-- yogurt:recording:${track} -->`;
      });
      added = additions.length;
      if (!added) return current;

      const block = additions.join(eol + eol) + eol;
      const last = matches.at(-1);
      if (!last) {
        const separation = current.endsWith(eol + eol) ? "" : current.endsWith(eol) ? eol : eol + eol;
        return current + separation + "## Recording" + eol + eol + block;
      }
      const at = last.index + last[0].length;
      const separation = last[0].endsWith(eol) ? eol : eol + eol;
      return current.slice(0, at) + separation + block + current.slice(at);
    });
  }

  return { added, missing: response.files.length === 0 && linked.size === 0, errors };
}
