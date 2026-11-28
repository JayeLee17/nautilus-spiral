import * as OB from "obsidian";
import { t } from "../i18n/index.js";
import { VIEW_TYPE } from "../core/constants.js";
import { pastDayComputeSig } from "../core/cache-sig.js";
import { statusCls } from "../core/journal.js";
import { capacity } from "../core/schedule.js";
import { SPIRAL_LANES, forEachSpiralSegment, spiralGeometry, spiralSegmentPath, spiralTaskSpans } from "../core/spiral-math.js";
import { clock, clockRange, computeSpiralBounds, dur, normalize, workKey } from "../core/time.js";
import { svgEl } from "../ui/dom-helpers.js";

export function drawEmbeddedSpiral(host, plugin, file, date, data, { now, dayRel, bounds }) {
  const cfg = plugin.settings;
  const { items, plan, orphans } = data;
  const { S, E, S1, E1 } = computeSpiralBounds(cfg, bounds, spiralTaskSpans(items, plan, orphans));
  const { c, size, arc, pt, rad } = spiralGeometry(S, E);
  host.empty();
  const svg = svgEl("svg", {
    class: "naut-svg",
    viewBox: `0 0 ${size} ${size}`,
    role: "group",
    "aria-label": t("ai.nautilus_spiral"),
  }, host);
  svgEl("path", { d: arc(S1, E1), class: "naut-track" }, svg);
  if (S1 > S) svgEl("path", { d: arc(S, S1), class: "naut-off" }, svg);
  if (E1 < E) svgEl("path", { d: arc(E1, E), class: "naut-off" }, svg);

  forEachSpiralSegment(items, plan, orphans, { now, dayRel, hideDone: cfg.hideDoneOnSpiral }, (a, b, cls, item) => {
    const d = spiralSegmentPath(a, b, SPIRAL_LANES[item.lane] ?? 0, rad, arc);
    if (!d) return;
    const label = `${clockRange(a, b)} · ${workKey(item.label)}`;
    const segment = svgEl("path", { d, class: `naut-seg ${cls}${statusCls(item, "naut-kw-")}` }, svg);
    svgEl("title", {}, segment).textContent = label;
    if (item.cal?.color) segment.style.stroke = item.cal.color;
    if (!item.kind || ((item.line == null || item.line < 0) && !item.cal)) return;
    segment.setAttribute("role", "link");
    segment.setAttribute("tabindex", "0");
    segment.setAttribute("aria-label", label);
    const open = (e) => {
      e.preventDefault();
      e.stopPropagation();
      let leaf;
      plugin.app.workspace.iterateAllLeaves((candidate) => {
        if (candidate.view?.containerEl?.contains(host)) leaf = candidate;
      });
      plugin.openItem(file, item, leaf);
    };
    segment.onclick = open;
    segment.onkeydown = (e) => { if (e.key === "Enter") open(e); };
  });

  for (let minute = Math.ceil(S / 60) * 60; minute <= E; minute += 60) {
    const [x, y] = pt(minute, 12);
    svgEl("text", { x, y, class: "naut-hour" }, svg).textContent = `${Math.floor(minute / 60) % 24}`;
  }
  if (dayRel === 0 && now >= S && now <= E) {
    const [x, y] = pt(now);
    svgEl("circle", { cx: x, cy: y, r: 3.5, class: "naut-now-dot" }, svg);
  }
  svgEl("text", { x: c, y: c - 5, class: "naut-center" }, svg).textContent = dayRel === 0 ? clock(now) : date.format("M/D");
  if (dayRel >= 0) {
    const { status } = capacity(items, plan, cfg, now, dayRel, bounds);
    svgEl("text", { x: c, y: c + 12, class: "naut-center-sub" }, svg).textContent = `${status.label} ${dur(status.value)}`;
  }
}

export function registerSpiralEmbedsPlugin(plugin) {
  plugin.spiralEmbeds = new Set();
  class SpiralEmbed extends OB.MarkdownRenderChild {
    constructor(container, sourcePath) {
      super(container);
      this.sourcePath = sourcePath;
      this.seq = 0;
    }
    onload() {
      this.containerEl.addClass("naut-embed");
      plugin.spiralEmbeds.add(this);
      this.render();
    }
    onunload() {
      this.seq++;
      plugin.spiralEmbeds.delete(this);
      this.containerEl.empty();
    }
    async render() {
      const seq = ++this.seq;
      try {
        const cfg = plugin.settings;
        const file = plugin.app.vault.getAbstractFileByPath(this.sourcePath);
        const date = plugin.spiralEmbedDate(file);
        if (!date) {
          this.key = null;
          this.containerEl.setText(t("plugin.use_this_spiral_chart_in"));
          return;
        }
        const raw = await plugin.readLiveContent(file);
        const { content, mirrorMap, sig } = await plugin.resolveJournalMirrors(raw, file.path);
        if (seq !== this.seq || plugin._unloaded) return;
        const today = plugin.today();
        const dayRel = Math.sign(date.diff(today, "days"));
        const clockNow = OB.moment();
        const now = normalize(clockNow.hours() * 60 + clockNow.minutes(), cfg);
        const dayKey = date.format(cfg.format);
        const cal = plugin.calendarFor(date);
        const key = JSON.stringify([
          pastDayComputeSig({ dayKey, content, cfg, cal, mirrorSig: sig }),
          dayRel, dayRel === 0 ? now : null, cfg.parallelDoing, cfg.minChunk, cfg.hideDoneOnSpiral,
        ]);
        if (key === this.key) return;
        const bounds = cfg.dayBounds[dayKey] || {};
        const data = plugin.prepareSpiralDay(file, date, { content, mirrorMap, dayKey, bounds, now, dayRel, realNow: now, realRel: dayRel });
        drawEmbeddedSpiral(this.containerEl, plugin, file, date, data, { now, dayRel, bounds });
        this.key = key;
      } catch (e) {
        if (seq !== this.seq || plugin._unloaded) return;
        this.key = null;
        this.containerEl.setText(t("plugin.could_not_read_the_daily"));
        console.error("[Nautilus Spiral] Embed render failed", e);
      }
    }
  }
  plugin.registerMarkdownCodeBlockProcessor(VIEW_TYPE, (_source, el, ctx) => ctx.addChild(new SpiralEmbed(el, ctx.sourcePath)));
}
