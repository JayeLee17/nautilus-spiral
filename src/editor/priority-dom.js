import * as OB from "obsidian";
import { t } from "../i18n/index.js";
import { defaultHost } from "../host/desktop-adapter.js";
import { findFuzzyPrioInLine, expandPriorityLine, findPriorityTokens } from "../core/priority.js";
import { BLOCK_ID_RE, PRIO_TAG_G_RE, PRIO_TAG_RE, TODOS_HEAD_RE, TODOS_KID_RE, indW } from "../core/tokens.js";

export function createPriorityBadgeEl(doc, prio, attached = false) {
  const p = String(prio || "").toUpperCase();
  const el = doc.createElement("span");
  el.className = `naut-prio-badge is-prio-${p.toLowerCase()}${attached ? " is-attached" : ""}`;
  el.setAttribute("data-priority", p);
  el.setAttribute("aria-label", t("journal.priority_tpl", { v0: p }));
  el.textContent = p;
  return el;
}

export function appendPriorityBadge(parent, prio) {
  if (!prio || !parent) return;
  parent.appendChild(createPriorityBadgeEl(parent.ownerDocument || document, prio, false));
}

export function createPriorityAutoExtension(plugin = null) {
  const cmView = (plugin?.host || defaultHost).safeNode("@codemirror/view");
  if (!cmView?.EditorView) return [];
  const { EditorView } = cmView;
  return EditorView.updateListener.of((u) => {
    if (!u.selectionSet && !u.docChanged) return;
    if (u.view.composing) return;
    if (u.transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.isUserEvent("input.paste") || tr.isUserEvent("input.naut-priority"))) return;
    const doc = u.state.doc;
    const curLine = doc.lineAt(u.state.selection.main.head);
    const prevHead = u.docChanged ? u.changes.mapPos(u.startState.selection.main.head, -1) : u.startState.selection.main.head;
    if (prevHead < 0 || prevHead > doc.length) return;
    const prevLine = doc.lineAt(prevHead);
    if (prevLine.number === curLine.number) return;
    if (!TODOS_KID_RE.test(prevLine.text) || expandPriorityLine(prevLine.text, true) == null) return;
    let inFrontmatter = false, fenceChar = "", fenceLen = 0, inTodos = false;
    const todoStack = [];
    for (let ln = 1; ln <= prevLine.number; ln++) {
      const lineText = doc.line(ln).text;
      if (ln === 1 && /^---\s*$/.test(lineText)) {
        let hasClose = false;
        for (let k = 2; k <= doc.lines; k++) {
          if (/^(?:---|\.\.\.)\s*$/.test(doc.line(k).text)) { hasClose = true; break; }
        }
        if (hasClose) { inFrontmatter = true; continue; }
      }
      if (inFrontmatter) {
        if (/^(?:---|\.\.\.)\s*$/.test(lineText)) inFrontmatter = false;
        if (ln === prevLine.number) return;
        continue;
      }
      const fm = /^\s*(`{3,}|~{3,})/.exec(lineText);
      if (!fenceChar && fm && !(fm[1][0] === "`" && lineText.slice(fm[0].length).includes("`"))) {
        fenceChar = fm[1][0];
        fenceLen = fm[1].length;
        if (ln === prevLine.number) return;
        continue;
      }
      if (fenceChar) {
        if (new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`).test(lineText)) { fenceChar = ""; fenceLen = 0; }
        if (ln === prevLine.number) return;
        continue;
      }
      const lm = TODOS_KID_RE.exec(lineText);
      if (lm) {
        const w = indW(lineText);
        while (todoStack.length && todoStack[todoStack.length - 1].w >= w) todoStack.pop();
        inTodos = !!(todoStack.length && todoStack[todoStack.length - 1].head);
        todoStack.push({ w, head: TODOS_HEAD_RE.test(lineText) });
      } else if (lineText.trim() && !BLOCK_ID_RE.test(lineText)) {
        todoStack.length = 0;
        inTodos = false;
      }
    }
    const next = expandPriorityLine(prevLine.text, inTodos);
    if (!next || next === prevLine.text) return;
    const { from, text } = prevLine, view = u.view;
    window.setTimeout(() => {
      if (from + text.length > view.state.doc.length) return;
      if (view.state.doc.sliceString(from, from + text.length) !== text) return;
      view.dispatch({ changes: { from, to: from + text.length, insert: next }, userEvent: "input.naut-priority" });
    }, 0);
  });
}

export function createPriorityBadgeExtension(plugin) {
  const host = plugin?.host || defaultHost;
  const cmView = host.safeNode("@codemirror/view");
  const cmState = host.safeNode("@codemirror/state");
  if (!cmView?.ViewPlugin || !cmState?.RangeSetBuilder) return [];
  const { Decoration, ViewPlugin, WidgetType } = cmView;
  const { RangeSetBuilder } = cmState;
  class PriorityBadgeWidget extends WidgetType {
    constructor(prio, attached = false) { super(); this.prio = prio; this.attached = attached; }
    eq(other) { return other.prio === this.prio && other.attached === this.attached; }
    toDOM(view) { return createPriorityBadgeEl(view.dom.ownerDocument, this.prio, this.attached); }
    ignoreEvent() { return false; }
  }
  const tokenDocCache = new WeakMap();
  const isLiveMode = (view) => {
    if (OB.editorLivePreviewField) {
      const v = view.state.field(OB.editorLivePreviewField, false);
      if (typeof v === "boolean") return v;
    }
    return !!view.dom.parentElement?.classList.contains("is-live-preview");
  };
  const build = (view) => {
    if (plugin.hasExternalPriorityRender()) return Decoration.none;
    const b = new RangeSetBuilder();
    const doc = view.state.doc;
    let tokens = tokenDocCache.get(doc);
    if (!tokens) {
      tokens = findPriorityTokens(doc.toString());
      tokenDocCache.set(doc, tokens);
    }
    if (!tokens.length) return b.finish();
    const live = isLiveMode(view);
    const ranges = view.state.selection.ranges;
    const curLines = new Set();
    for (const r of ranges) {
      const l1 = doc.lineAt(r.from).number - 1, l2 = doc.lineAt(r.to).number - 1;
      for (let ln = l1; ln <= l2; ln++) curLines.add(ln);
    }
    const vis = view.visibleRanges;
    let vi = 0;
    for (const tk of tokens) {
      while (vi < vis.length && vis[vi].to < tk.from) vi++;
      if (vi >= vis.length) break;
      if (tk.to < vis[vi].from) continue;
      if (!live) {
        if (!tk.fuzzy) b.add(tk.from, tk.to, Decoration.mark({ class: `naut-prio-raw is-prio-${tk.prio.toLowerCase()}` }));
        continue;
      }
      if (tk.fuzzy) {
        if (!curLines.has(tk.line)) b.add(tk.from, tk.to, Decoration.replace({ widget: new PriorityBadgeWidget(tk.prio, tk.attached) }));
        continue;
      }
      const touched = ranges.some((r) => r.from <= tk.to && r.to >= tk.from);
      if (touched) b.add(tk.from, tk.to, Decoration.mark({ class: `naut-prio-raw is-prio-${tk.prio.toLowerCase()}` }));
      else b.add(tk.from, tk.to, Decoration.replace({ widget: new PriorityBadgeWidget(tk.prio, false) }));
    }
    return b.finish();
  };
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.wasLive = isLiveMode(view);
      this.wasExt = plugin.hasExternalPriorityRender();
      this.decorations = build(view);
    }
    update(u) {
      const live = isLiveMode(u.view), ext = plugin.hasExternalPriorityRender();
      const modeChanged = live !== this.wasLive || ext !== this.wasExt;
      if (modeChanged) { this.wasLive = live; this.wasExt = ext; }
      if (u.docChanged || u.selectionSet || u.viewportChanged || modeChanged) this.decorations = build(u.view);
    }
  }, { decorations: (v) => v.decorations });
}

export function registerPriorityMarkdownPostProcessor(plugin) {
  plugin.registerMarkdownPostProcessor((el) => {
    if (plugin.hasExternalPriorityRender()) return;
    const doc = el.ownerDocument;
    const walk = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.nodeValue || !PRIO_TAG_RE.test(n.nodeValue)) continue;
      const p = n.parentElement;
      if (!p || p.closest("code, pre, script, style, textarea, input, .naut-prio-badge, .todoseq-priority-badge")) continue;
      textNodes.push(n);
    }
    for (const node of textNodes) {
      const val = node.nodeValue;
      const frag = doc.createDocumentFragment();
      let last = 0, m;
      PRIO_TAG_G_RE.lastIndex = 0;
      while ((m = PRIO_TAG_G_RE.exec(val))) {
        if (m.index > last) frag.appendChild(doc.createTextNode(val.slice(last, m.index)));
        frag.appendChild(createPriorityBadgeEl(doc, m[1].toUpperCase(), false));
        last = m.index + m[0].length;
      }
      if (last) {
        if (last < val.length) frag.appendChild(doc.createTextNode(val.slice(last)));
        node.replaceWith(frag);
      }
    }
    for (const li of el.querySelectorAll("li")) {
      const ownHasBadge = [...li.querySelectorAll(".naut-prio-badge, .todoseq-priority-badge")].some((b) => b.closest("li") === li);
      if (ownHasBadge) continue;
      const parentLi = li.parentElement?.closest("li");
      let inTodos = false;
      if (parentLi) {
        let headTxt = "";
        for (const ch of parentLi.childNodes) {
          if (ch.nodeType === 1 && (ch.tagName === "UL" || ch.tagName === "OL")) break;
          headTxt += ch.textContent || "";
        }
        inTodos = /^(?:\*\*)?todos(?:\*\*)?\s*(?:[:：]|$)/i.test(headTxt.trim());
      }
      const container = li.firstElementChild?.tagName === "P" ? li.firstElementChild : li;
      let hasCb = li.classList.contains("task-list-item") || !!container.querySelector(":scope > input.task-list-item-checkbox");
      let firstText = null;
      for (const ch of container.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.tagName === "UL" || ch.tagName === "OL") break;
          if (ch.tagName === "INPUT" && ch.type === "checkbox") { hasCb = true; continue; }
          if (ch.tagName === "STRONG" && /^\d{1,2}[:：]\d{2}$/.test(ch.textContent.trim())) continue;
          break;
        }
        if (ch.nodeType === 3) {
          if (!ch.nodeValue.trim()) continue;
          firstText = ch;
          break;
        }
      }
      if (!firstText) continue;
      const val = firstText.nodeValue;
      const leadWs = /^\s*/.exec(val)[0];
      const trimmed = val.slice(leadWs.length);
      const synth = (hasCb ? "- [ ] " : "- ") + trimmed;
      const fz = findFuzzyPrioInLine(synth, inTodos);
      if (!fz) continue;
      const off = leadWs.length + fz.start - (hasCb ? 6 : 2);
      if (off < 0 || off >= val.length) continue;
      const frag = doc.createDocumentFragment();
      if (off > 0) frag.appendChild(doc.createTextNode(val.slice(0, off)));
      frag.appendChild(createPriorityBadgeEl(doc, fz.prio, !!fz.attached));
      if (off + 1 < val.length) frag.appendChild(doc.createTextNode(val.slice(off + 1)));
      firstText.replaceWith(frag);
    }
  });
}
