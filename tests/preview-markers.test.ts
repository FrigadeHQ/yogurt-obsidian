import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { hideYogurtMarkers } from "../src/preview-markers.ts";

test("Live Preview hides Yogurt marker lines while Source mode retains the original Markdown", () => {
  const toggle = StateEffect.define<boolean>();
  const livePreview = StateField.define<boolean>({
    create: () => true,
    update: (value, transaction) => transaction.effects.find((effect) => effect.is(toggle))?.value ?? value,
  });
  const hidden = hideYogurtMarkers(livePreview);
  const begin = `<!-- yogurt:begin ${"a".repeat(64)} -->`;
  const end = "<!-- yogurt:end -->";
  const adopt = "<!-- yogurt:begin -->";
  const summaryBegin = "<!-- yogurt:summary:begin -->";
  const summaryEnd = "<!-- yogurt:summary:end -->";
  const state = EditorState.create({
    doc: [begin, summaryBegin, "Summary", summaryEnd, "<!-- my comment -->", `Inline ${end}`, "~~~markdown", begin, "~~~", end, adopt].join("\n"),
    extensions: [livePreview, hidden],
  });
  const decorated: string[] = [];
  state.field(hidden).between(0, state.doc.length, (from, to) => {
    assert.equal(from, to);
    decorated.push(state.doc.lineAt(from).text);
  });
  assert.deepEqual(decorated, [begin, summaryBegin, summaryEnd, end, adopt]);

  const source = state.update({ effects: toggle.of(false) }).state;
  assert.equal(source.field(hidden).size, 0);
  assert.equal(source.doc.toString(), state.doc.toString());
  const preview = source.update({ effects: toggle.of(true) }).state;
  assert.equal(preview.field(hidden).size, 5);

  const changed = preview.update({ changes: { from: 0, to: begin.length, insert: "My own text" } }).state;
  assert.equal(changed.field(hidden).size, 4);
});
