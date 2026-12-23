import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { enterOf } from "./enter-input.ts";

/**
 * Enter from an on-screen keyboard. On Chrome for Android ProseMirror ignores
 * the Enter key itself and guesses it from what the browser then did to the
 * page, which our blocks (a box, a marker and a text part in one) do not
 * survive. What every keyboard sends in the end is `beforeinput`: a new
 * paragraph, a line break, or text with a line end in it. That is stopped here
 * and handled as the key it stands for.
 */
export const softEnter = () => new Plugin({
  props: {
    handleDOMEvents: {
      beforeinput: (view, event) => {
        const input = event as InputEvent;
        const key = enterOf(input);
        if (!key || !view.editable) return false;
        if (!input.cancelable) return false;
        input.preventDefault();
        // The word being composed is on the page, not in the document yet.
        afterComposition(view, () => {
          const at = key.text.split("\n");
          at.forEach((words, index) => {
            if (index) press(view, key.shift);
            if (words) type(view, words);
          });
        });
        return true;
      },
    },
  },
});

/** ProseMirror's own reader of the page and its memory of the last key; neither is in its types. */
type Internals = { domObserver: { forceFlush(immediate?: boolean): void }; input: { lastKeyCode: number | null; lastIOSEnter: number } };

function afterComposition(view: EditorView, run: () => void): void {
  const internals = view as unknown as Internals;
  const now = () => {
    if (view.isDestroyed) return;
    internals.domObserver.forceFlush(true);
    // Else ProseMirror takes the caret's move for the same Enter and does it twice.
    internals.input.lastKeyCode = null;
    // On an iPhone it waits a moment and then presses Enter itself, if nobody has.
    internals.input.lastIOSEnter = 0;
    run();
  };
  if (!view.composing) { now(); return; }
  let waiting = true;
  const once = () => {
    if (!waiting) return;
    waiting = false;
    window.clearTimeout(limit);
    view.dom.removeEventListener("compositionend", ended);
    now();
  };
  const ended = () => { window.setTimeout(once, 0); };
  view.dom.addEventListener("compositionend", ended);
  // A keyboard that keeps composing over its own Enter.
  const limit = window.setTimeout(once, 120);
}

function press(view: EditorView, shiftKey: boolean): void {
  const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, shiftKey, bubbles: true, cancelable: true } as KeyboardEventInit);
  view.someProp("handleKeyDown", (handle) => handle(view, event));
}

function type(view: EditorView, text: string): void {
  const { from, to } = view.state.selection;
  if (!view.someProp("handleTextInput", (handle) => handle(view, from, to, text, () => view.state.tr.insertText(text, from, to)))) {
    view.dispatch(view.state.tr.insertText(text, from, to).scrollIntoView());
  }
}
