// Import: one note per Yogurt meeting, found again by its yogurt-id wherever the person moved or renamed it.
import { freePath, meetingDay, noteBody, noteContent, noteFromTemplate, noteName, ownProperties, summaryBlock, containsSummaryMarker, yogurtIdOf, type Meeting } from "./notes.ts";
import { getSummary, YogurtError, type Yogurt } from "./yogurt.ts";

/**
 * What import needs from the vault: every note with the yogurt-id in its properties, and reading and writing files.
 * unread: Obsidian hasn't indexed the note yet (its first start in a vault, or a rebuilt cache), so its id isn't known.
 */
export type Vault = {
  notes(): Array<{ path: string; id?: string; unread?: boolean }>;
  read(path: string): Promise<string>;
  process(path: string, update: (text: string) => string): Promise<void>;
  create(path: string, text: string): Promise<void>;
};

export type CreateFromTemplate = (path: string, render: (template: string) => string) => Promise<string>;

const PAGE = 100;

export type MeetingList = { meetings: Meeting[]; incomplete: number };
export type ImportFilters = { folder: string; from: string; to: string };

export function folderKey({ id, name }: Meeting["folders"][number]): string {
  return id ? `id:${id}` : `name:${name}`;
}

export function filterMeetings({ meetings, incomplete }: MeetingList, { folder, from, to }: ImportFilters): MeetingList {
  return {
    incomplete,
    meetings: meetings.filter((meeting) => {
      if (folder && !meeting.folders.some((entry) => folderKey(entry) === folder)) return false;
      if (!from && !to) return true;
      const date = meetingDay(meeting.start);
      return !!date && (!from || date >= from) && (!to || date <= to);
    }),
  };
}

/** Recover meetings that tie at a page boundary. An entire page of ties can still be truncated. */
export async function allMeetings(yogurt: Pick<Yogurt, "call">): Promise<MeetingList> {
  const all = new Map<string, Meeting>();
  let before: string | undefined;
  let incomplete = 0;
  const list = async (cursor?: string) =>
    JSON.parse(await yogurt.call("list_meetings", { limit: PAGE, ...(cursor ? { before: cursor } : {}) })) as Meeting[];
  for (;;) {
    const page = await list(before);
    for (const meeting of page) all.set(meeting.id, meeting);
    if (page.length < PAGE) return { meetings: [...all.values()], incomplete };

    const boundary = page[PAGE - 1].start;
    const time = Date.parse(boundary);
    if (!Number.isFinite(time) || (before && time >= Date.parse(before))) {
      throw new YogurtError("Yogurt returned an invalid meeting cursor. Update Yogurt and try again.");
    }
    const overlap = await list(new Date(time + 1).toISOString());
    const ties = overlap.filter((meeting) => Date.parse(meeting.start) === time);
    for (const meeting of ties) all.set(meeting.id, meeting);
    if (ties.length === PAGE) incomplete++;
    before = boundary;
  }
}

export async function importMeetings(
  yogurt: Pick<Yogurt, "call">,
  vault: Vault,
  settings: {
    folder: string;
    includeTranscript: boolean;
    twoWaySummary?: boolean;
    createFromTemplate?: CreateFromTemplate;
    onImported?: (meeting: Meeting, path: string) => void;
  },
  selection?: MeetingList,
): Promise<{ created: number; updated: number; preserved: number; incomplete: number }> {
  const { meetings, incomplete } = selection ?? await allMeetings(yogurt);
  if (!meetings.length) return { created: 0, updated: 0, preserved: 0, incomplete };
  const notes = vault.notes();
  const byId = new Map<string, string | null>();
  for (const note of notes) {
    const id = note.unread ? yogurtIdOf(await vault.read(note.path)) : note.id;
    if (id) byId.set(id, byId.has(id) ? null : note.path);
  }
  const taken = new Set(notes.map((note) => note.path.toLowerCase()));
  let created = 0;
  let updated = 0;
  let preserved = 0;
  for (const meeting of meetings) {
    const path = byId.get(meeting.id);
    // Duplicate IDs need a choice from the user before either note is updated.
    if (path === null) {
      preserved++;
      continue;
    }
    const own = ownProperties(meeting);
    if (path === undefined) {
      let body: string;
      if (settings.twoWaySummary) {
        const summary = await getSummary(yogurt, meeting.id);
        if (containsSummaryMarker(summary)) throw new YogurtError("A Yogurt summary contains reserved sync markers.");
        body = summaryBlock(summary);
        if (settings.includeTranscript) {
          const transcript = await yogurt.call("get_transcript", { id: meeting.id });
          if (transcript.trim()) body += "\n## Transcript\n\n" + transcript;
        }
      } else {
        const markdown = await yogurt.call("export_meeting", { id: meeting.id });
        body = noteBody(markdown, settings.includeTranscript);
      }
      const fresh = freePath(settings.folder, noteName(meeting.title, meeting.start), taken);
      let createdPath = fresh;
      if (settings.createFromTemplate) {
        createdPath = await settings.createFromTemplate(fresh, (template) => noteFromTemplate(template, meeting, body));
      } else {
        await vault.create(fresh, noteContent(undefined, own, body, undefined, false, meeting.link).text);
      }
      taken.add(createdPath.toLowerCase());
      settings.onImported?.(meeting, createdPath);
      created++;
      continue;
    }
    const before = await vault.read(path);
    const preserveBody = settings.twoWaySummary || containsSummaryMarker(before);
    const markdown = preserveBody ? "" : await yogurt.call("export_meeting", { id: meeting.id });
    const body = noteBody(markdown, settings.includeTranscript);
    const legacy = noteBody(markdown, !settings.includeTranscript);
    const render = (text: string) => noteContent(text, own, body, legacy, preserveBody, meeting.link);
    let result = render(before);
    if (result.text !== before) {
      await vault.process(path, (current) => {
        if (current !== before) result = render(current);
        if (result.text !== current) updated++;
        return result.text;
      });
    }
    if (result.preserved) preserved++;
    settings.onImported?.(meeting, path);
  }
  return { created, updated, preserved, incomplete };
}
