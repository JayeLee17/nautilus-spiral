import { defaultHost } from "../host/desktop-adapter.js";
import { redirectHiddenWidgetIdTransaction, widgetBlockIdRanges } from "../core/tokens.js";

/**
 * Visually hide trailing widget block IDs (` ^nw-xxxxxx`) across Live Preview and Source Mode
 * while keeping cursor movement, typing, and Enter behavior natural around the hidden tail.
 */
export function createWidgetIdHideExtension(plugin = null) {
  const host = plugin?.host || defaultHost;
  const cmView = host.safeNode("@codemirror/view");
  const cmState = host.safeNode("@codemirror/state");
  if (!cmView?.Decoration || !cmView?.EditorView || !cmState?.EditorState || !cmState?.StateField) return [];
  const { Decoration, EditorView } = cmView;
  const { EditorState, StateField } = cmState;

  const build = (doc) => {
    const ranges = widgetBlockIdRanges(doc.toString()).map((r) =>
      Decoration.replace({ inclusive: false }).range(r.from, r.to),
    );
    return Decoration.set(ranges, true);
  };

  const field = StateField.define({
    create(state) {
      return build(state.doc);
    },
    update(deco, tr) {
      return tr.docChanged ? build(tr.state.doc) : deco;
    },
    provide: (f) => [
      EditorView.decorations.from(f),
      EditorView.atomicRanges.of((view) => view.state.field(f)),
    ],
  });

  const guardHiddenTail = EditorState.transactionFilter.of((tr) => {
    const startDoc = tr.startState.doc;
    const prevSel = tr.startState.selection.main;
    const redirectAt = (pos, options) => {
      const line = startDoc.lineAt(pos);
      const text = line.text + (line.to < startDoc.length ? "\n" : "");
      const local = options.change
        ? { change: { ...options.change, from: options.change.from - line.from, to: options.change.to - line.from } }
        : { ...options, prevHead: options.prevHead - line.from, nextHead: options.nextHead - line.from };
      const result = redirectHiddenWidgetIdTransaction(text, local);
      if (!result) return null;
      return {
        ...result,
        head: result.head + line.from,
        ...(result.change
          ? { change: { ...result.change, from: result.change.from + line.from, to: result.change.to + line.from } }
          : {}),
      };
    };

    if (tr.docChanged) {
      if (typeof tr.isUserEvent === "function" && (tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.isUserEvent("delete"))) {
        return tr;
      }
      let count = 0;
      let single = null;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        count++;
        single = { from: fromA, to: toA, insert: inserted.toString() };
      });
      if (count !== 1 || !single || single.from !== single.to || !single.insert) return tr;
      const redirected = redirectAt(single.from, { change: single });
      if (!redirected?.change) return tr;
      return [{ changes: redirected.change, selection: { anchor: redirected.head } }];
    }

    if (tr.selection && tr.newSelection.ranges.length === 1 && tr.newSelection.main.empty) {
      const redirected = redirectAt(tr.newSelection.main.head, {
        prevHead: prevSel.empty ? prevSel.head : -1,
        nextHead: tr.newSelection.main.head,
        selectionEmpty: true,
      });
      if (redirected?.head != null) return [tr, { selection: { anchor: redirected.head } }];
    }
    return tr;
  });

  return [field, guardHiddenTail];
}

/**
 * Visually hide trailing ` ^nw-xxxxxx` block IDs in Reading View, embeds, and hover previews.
 */
export function registerWidgetIdMarkdownPostProcessor(plugin) {
  plugin.registerMarkdownPostProcessor((el) => {
    const doc = el.ownerDocument;
    if (!doc) return;
    for (const span of el.querySelectorAll(".cm-blockid")) {
      if (/^\s*\^nw-[a-z0-9]{4,}\s*$/i.test(span.textContent || "")) {
        span.classList.add("naut-block-id-hidden");
      }
    }
    const walk = doc.createTreeWalker(el, 4);
    const nodes = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
    for (const node of nodes) {
      if (node.parentElement?.closest("pre, code, script, style, textarea, input, .naut-block-id-hidden")) continue;
      const m = /(?:[ \t]+|^)\^nw-[a-z0-9]{4,}[ \t]*$/i.exec(node.nodeValue || "");
      if (!m) continue;
      const tail = node.splitText(m.index);
      const hidden = doc.createElement("span");
      hidden.className = "naut-block-id-hidden";
      tail.replaceWith(hidden);
      hidden.appendChild(tail);
    }
  });
}
