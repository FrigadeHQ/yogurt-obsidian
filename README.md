# Yogurt for Obsidian

[Yogurt](https://yogurt.so) is a free, open source meeting notes app. It records your calls without adding a bot, then transcribes and summarizes them on your computer.

This plugin brings your Yogurt meetings into your Obsidian vault.

- **Import meetings:** choose a Yogurt folder, a date range, or both. Review the matching meetings before confirming. Both dates are inclusive and use your computer's time zone. Matching meetings get one note each in your chosen vault folder (`Yogurt` to start), with an **Open in Yogurt** link when available.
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
- **Import when Obsidian opens:** apply the filters from your last confirmed import at startup. The first run opens the preview so you can choose the filters. Off to start.
- **Insert a meeting as:** its summary, or a link to its note (once the meeting is imported).

## Note templates

Set **Template file** to a vault-relative Markdown path, such as `Templates/Meeting.md`. Leave it blank for the built-in layout. Choose **Plain markdown** for a static file or **Templater** to run a trusted template with the Templater community plugin.

Put `{{yogurt-content}}` once on its own line where you want the imported meeting content. Without that line, the content goes at the end of the note. Use `{{title}}`, `{{date}}`, `{{attendees}}`, and `{{meeting-link}}` in the Markdown body. The link field is empty when Yogurt supplies no supported link. For example:

```markdown
---
status: to-review
---

# {{title}}

{{date}} · {{attendees}}

{{meeting-link}}

{{yogurt-content}}

## Follow-up
```

The template runs only when creating a meeting note. Custom properties and content outside the imported section stay in place on re-import. The plugin populates its meeting properties after the template runs, so they are unavailable to Templater's initial `tp.frontmatter`. Two-way sync still uses the dedicated summary section inside the imported content.

If Templater's **Trigger Templater on new file creation** is enabled, add the Yogurt import folder to Templater's **Excluded folders** before importing with either template engine. This prevents Templater from processing the completed note a second time.

## Two-way summary sync

Enable **Two-way summary sync** in the plugin settings and **Let AI apps make changes** in Yogurt. Write-back is off by default. Obsidian waits briefly after each save before sending a changed summary. The plugin checks Yogurt every five minutes by default. Change the interval in settings or run **Sync summaries now** at any time.

Only the section between `<!-- yogurt:summary:begin -->` and `<!-- yogurt:summary:end -->` syncs in both directions. The markers are visible in Source mode. Keep personal notes and any text intended only for the vault outside that section.

New imports made with two-way sync enabled have a dedicated summary section. The first sync can link an older marked import if its original text still matches the Yogurt export. For other existing notes, put the two summary markers on their own lines around the portion you want to sync. If the versions differ on first link, resolve the conflict before either side changes.

Use **Review sync conflicts** to compare the two summaries when both changed. Choose **Keep Obsidian**, **Keep Yogurt**, or edit and save a merged summary. **Show summary sync status** lists failures and unlinked notes and offers a retry. The last agreed summary digest is stored with the plugin settings, so saved edits can be retried after a restart.

The plugin rechecks Yogurt before writing. Its current summary setter cannot make the write conditional on a specific revision, so simultaneous changes can still occur between that check and the write.

## Recording attachments

Open an imported meeting note and run **Yogurt: Import recording for this meeting** from the command palette. The plugin copies any saved microphone and call-audio tracks into Obsidian's configured attachment location for that note. It preserves the audio format and adds labeled embeds under **Recording**.

Enable **Import recordings automatically** to do this when you import meetings, including re-imports. The setting is off by default. Importing again reuses existing attachments and can pick up a track that was unavailable before. You can retry a recording independently from its meeting text.

The copied audio lives in your vault and follows its backup and sync settings.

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
