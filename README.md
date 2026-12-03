# Yogurt for Obsidian

[Yogurt](https://yogurt.so) is a free, open source meeting notes app. It records your calls without adding a bot, then transcribes and summarizes them on your computer.

This plugin brings your Yogurt meetings into your Obsidian vault.

- **Import meetings from Yogurt:** one note per meeting, in a folder of your choice (`Yogurt` to start). Run it again any time: new meetings get a note, changed ones are updated, and the rest are left alone.
- **Insert a Yogurt meeting:** pick one of your recent meetings and put its summary where your cursor is, or a link to its note.

Each note has these properties, which Yogurt keeps up to date:

| Property | What it holds |
| --- | --- |
| `yogurt-id` | The meeting in Yogurt. This is how the plugin finds the note again. |
| `date` | When the meeting started. |
| `attendees` | Who was invited. |
| `folders` | The Yogurt folders the meeting is in. |

Any other property you add (tags, status, links) stays exactly as you left it. You can rename a note or move it to another folder; the next import still finds it and updates it there. The note's text is rewritten when the meeting changes in Yogurt, so keep your own writing in the properties or in another note that links to it.

## Setup

1. Install Yogurt from [yogurt.so](https://yogurt.so) and open it.
2. In Yogurt, open Settings › Connections and turn on "Let AI apps read your meetings".
3. In Obsidian, install this plugin and turn it on. Yogurt needs to be open when you import or insert.

## Settings

- **Folder:** where new meeting notes go.
- **Include the transcript:** add what was said under its own heading at the end of each note. Off to start.
- **Import when Obsidian opens:** bring in new and changed meetings each time you open Obsidian. Off to start.
- **Insert a meeting as:** its summary, or a link to its note (once the meeting is imported).

## Already saving a copy of each meeting to your vault?

Yogurt's own "Save a copy of each meeting to a folder" writes the same kind of notes. Use one or the other for the same vault: both would keep rewriting the same notes.

## Privacy

The plugin talks only to Yogurt on this computer, through the helper program that comes with Yogurt. It never uses the network, sends nothing anywhere, and only reads from Yogurt: it can't change or delete your meetings. Desktop only (Mac, Windows and Linux).

## Build

```sh
npm ci
npm run build   # main.js
npm test        # builds, then runs the tests against a stand-in for Yogurt
```
