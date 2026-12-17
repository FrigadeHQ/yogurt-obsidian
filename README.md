# Yogurt for Obsidian

[Yogurt](https://yogurt.so) is a free, open source meeting notes app. It records your calls without adding a bot, then transcribes and summarizes them on your computer.

This plugin brings your Yogurt meetings into your Obsidian vault.

- **Import meetings:** one note per meeting, in a folder of your choice (`Yogurt` to start). Run it again any time: new meetings get a note, changed ones are updated, and the rest are left alone.
- **Insert a meeting:** pick one of your recent meetings and put its summary where your cursor is, or a link to its note.

Each note has these properties, which Yogurt keeps up to date:

| Property | What it holds |
| --- | --- |
| `yogurt-id` | The meeting in Yogurt. This is how the plugin finds the note again. |
| `date` | When the meeting started. |
| `attendees` | Who was invited. |
| `folders` | The Yogurt folders the meeting is in. |

Other properties you add, such as tags, status, and links, stay as you wrote them. You can move or rename a note and the next import still finds it by `yogurt-id`.

The plugin updates only the meeting section between the Yogurt comments. The markers are hidden in Live Preview and Reading view. To see or edit them, switch to Source mode. Put personal writing outside that section. If you also edit inside the meeting section, the plugin preserves your version and reports that the note needs review.

Older notes get those comments automatically when their body matches the current Yogurt export. If an older note differs, the plugin preserves its body. To resume updates, move any text you want to keep outside the meeting section, then put `<!-- yogurt:begin -->` and `<!-- yogurt:end -->` on their own lines around the portion Yogurt can replace. For an edited, previously marked section, replace its opening comment with the same plain opening comment.

An import may report an incomplete history if a full page of meetings shares one start time. Yogurt's current pagination cannot distinguish additional meetings at that timestamp.

## Setup

1. Install Yogurt from [yogurt.so](https://yogurt.so) and open it.
2. In Yogurt, open Settings › Connections and turn on "Let AI apps read your meetings".
3. In Obsidian, install this plugin and turn it on. Yogurt needs to be open when you import or insert.

## Settings

- **Folder:** where new meeting notes go.
- **Include the transcript:** add what was said under its own heading at the end of each note. Off to start.
- **Import when Obsidian opens:** bring in new and changed meetings each time you open Obsidian. Off to start.
- **Insert a meeting as:** its summary, or a link to its note (once the meeting is imported).

## Two-way summary sync

Enable **Two-way summary sync** in the plugin settings and **Let AI apps make changes** in Yogurt. Write-back is off by default. Obsidian waits briefly after each save before sending a changed summary. The plugin checks Yogurt every five minutes by default. Change the interval in settings or run **Sync summaries now** at any time.

Only the section between `<!-- yogurt:summary:begin -->` and `<!-- yogurt:summary:end -->` syncs in both directions. The markers are visible in Source mode. Keep personal notes and any text intended only for the vault outside that section.

New imports made with two-way sync enabled have a dedicated summary section. The first sync can link an older marked import if its original text still matches the Yogurt export. For other existing notes, put the two summary markers on their own lines around the portion you want to sync. If the versions differ on first link, resolve the conflict before either side changes.

Use **Review sync conflicts** to compare the two summaries when both changed. Choose **Keep Obsidian**, **Keep Yogurt**, or edit and save a merged summary. **Show summary sync status** lists failures and unlinked notes and offers a retry. The last agreed summary digest is stored with the plugin settings, so saved edits can be retried after a restart.

The plugin rechecks Yogurt before writing. Its current summary setter cannot make the write conditional on a specific revision, so simultaneous changes can still occur between that check and the write.

## Already saving a copy of each meeting to your vault?

Yogurt's own "Save a copy of each meeting to a folder" writes the same kind of notes. Use one or the other for the same vault: both would update the same notes.

## Privacy

The plugin talks only to Yogurt on this computer through its bundled helper. Imports are read-only by default. Two-way summary sync writes only the selected meeting summary and does not send notes over the network. Desktop only (Mac, Windows and Linux).

## Build

```sh
npm ci
npm run lint    # Obsidian community plugin rules
npm run typecheck
npm run build   # main.js
npm test        # builds, then runs the tests against a stand-in for Yogurt
```
