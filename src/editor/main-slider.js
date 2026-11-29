import * as OB from "obsidian";
import { t } from "../i18n/index.js";
import { defaultHost } from "../host/desktop-adapter.js";
import { inJournalDir, mainOf, withProgress } from "../core/journal.js";
import { parseProgress } from "../core/time.js";

export function createMainSliderExtension(plugin) {
  const host = plugin?.host || defaultHost;
  const cmView = host.safeNode("@codemirror/view");
  const cmState = host.safeNode("@codemirror/state");
  if (!cmView?.ViewPlugin || !cmState?.RangeSetBuilder) return [];
  const { Decoration, ViewPlugin, WidgetType } = cmView;
  const { RangeSetBuilder } = cmState;
  const isJournal = (view) => {
    const info = view.state.field(OB.editorInfoField, false), f = info && info.file, cfg = plugin.settings;
    const key = f ? (plugin.journalKey?.(f) || f.basename) : "";
    return !!f && inJournalDir(f.path, cfg.folder, cfg.format) && OB.moment(key, cfg.format, true).isValid();
  };
  const commit = (view, label, pct) => {
    const doc = view.state.doc, tk = mainOf(doc.toString()).tasks.find((x) => x.label === label);
    if (!tk) return;
    const line = doc.line(tk.line + 1), next = withProgress(line.text, pct);
    if (next === line.text) return;
    view.dispatch({ changes: { from: line.from, to: line.to, insert: next } });
    plugin.sound("tick");
  };
  class SliderWidget extends WidgetType {
    constructor(rows) { super(); this.rows = rows; this.sig = JSON.stringify(rows); }
    eq(other) { return other.sig === this.sig; }
    toDOM(view) {
      const doc = view.dom.ownerDocument, el = doc.createElement("div");
      el.className = "naut-main-slider";
      for (const r of this.rows) {
        const row = el.appendChild(doc.createElement("div"));
        row.className = "naut-ms-row" + (r.done ? " is-done" : "");
        if (this.rows.length > 1) { const n = row.appendChild(doc.createElement("span")); n.className = "naut-ms-name"; n.textContent = r.label; }
        if (r.done) { const d = row.appendChild(doc.createElement("span")); d.className = "naut-ms-done"; d.textContent = t("plugin.done"); continue; }
        const input = row.appendChild(doc.createElement("input"));
        Object.assign(input, { type: "range", min: "0", max: "100", step: "5", value: String(r.pct), className: "naut-ms-range" });
        input.setAttribute("aria-label", t("plugin.progress_of_tpl", { v0: r.label }));
        const out = row.appendChild(doc.createElement("span"));
        out.className = "naut-ms-val";
        const show = () => { out.textContent = `${input.value}%`; input.style.setProperty("--v", `${input.value}%`); };
        show();
        input.addEventListener("input", show);
        input.addEventListener("change", () => commit(view, r.label, +input.value));
      }
      return el;
    }
    ignoreEvent() { return true; }
  }
  const mainDocCache = new WeakMap();
  const build = (view) => {
    const b = new RangeSetBuilder();
    if (plugin.settings.showMain === false || !isJournal(view)) return b.finish();
    const doc = view.state.doc;
    let parsed = mainDocCache.get(doc);
    if (!parsed) {
      const text = doc.toString();
      parsed = /\[#[aA]\]/.test(text) || /(?:^|\n)\s*(?:[-*+]|\d+[.)])\s+[^\n]*(?:\b(?:TODO|DOING|DONE|LATER|NOW|WAITING|WAIT|SUSPENDED|PAUSED|TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|\[ \]|\[\/\]|\[[xX]\])\s*(?:\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\s+|🤖\s+)*a\b|\b(?:TODO|DOING|DONE|LATER|NOW|WAITING|WAIT|SUSPENDED|PAUSED|TODOFORAI|TODO4AI|TODO2AI|TODOTOAI)a|\btodos?\s*[:：])/i.test(text)
        ? mainOf(text)
        : { blocks: [] };
      mainDocCache.set(doc, parsed);
    }
    for (const blk of parsed.blocks) {
      const rows = blk.tasks.map((tk) => ({ label: tk.label, done: tk.state === "done", pct: Math.round((parseProgress(doc.line(tk.line + 1).text) ?? 0) * 20) * 5 }));
      const top = doc.line(blk.line + 1);
      b.add(top.to, top.to, Decoration.widget({ widget: new SliderWidget(rows), side: 1 }));
    }
    return b.finish();
  };
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = build(view); }
    update(u) { if (u.docChanged) this.decorations = build(u.view); }
  }, { decorations: (v) => v.decorations });
}
