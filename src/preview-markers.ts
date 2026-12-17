import { RangeSetBuilder, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { isYogurtMarker } from "./notes.ts";

const markerLine = Decoration.line({ class: "yogurt-marker-line" });

function decorateMarkers(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let fence = "";
  for (let number = 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line.text);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) {
        fence = "";
      }
    } else if (delimiter) {
      fence = delimiter[1];
    } else if (isYogurtMarker(line.text)) {
      builder.add(line.from, line.from, markerLine);
    }
  }
  return builder.finish();
}

export function hideYogurtMarkers(livePreview: StateField<boolean>): StateField<DecorationSet> {
  const isLive = (state: EditorState) => state.field(livePreview, false) === true;
  return StateField.define({
    create: (state) => isLive(state) ? decorateMarkers(state) : Decoration.none,
    update(decorations, transaction) {
      if (!isLive(transaction.state)) return Decoration.none;
      return transaction.docChanged || !isLive(transaction.startState) ? decorateMarkers(transaction.state) : decorations;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}
