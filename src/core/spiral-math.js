import { getHooks } from "./hooks.js";
import { isCountedDoneTask } from "./journal.js";
import { clockRange, dur } from "./time.js";

export function truncText(s, maxLen = 20) {
  const str = String(s || "");
  const chars = [...str];
  return chars.length > maxLen ? chars.slice(0, Math.max(1, maxLen - 1)).join("") + "…" : str;
}

export function displayWidth(s) {
  let w = 0;
  for (const ch of String(s || "")) w += (ch.codePointAt(0) || 0) > 255 ? 2 : 1;
  return w;
}

export function truncDisplay(s, maxCols = 20) {
  if (maxCols === Infinity) return String(s || "");
  let out = "", w = 0;
  for (const ch of String(s || "")) {
    const cw = (ch.codePointAt(0) || 0) > 255 ? 2 : 1;
    if (w + cw > maxCols) return out + "…";
    out += ch;
    w += cw;
  }
  return out;
}

const spiralGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const fallbackSpiralMeasure = (text, kind) => displayWidth(text) * (kind === "title" ? 5.88 : 4.68);

export function truncateSpiralText(text, width, measure) {
  if (measure(text) <= width) return text;
  if (measure("…") > width) return "";
  const parts = [...spiralGraphemes.segment(text)];
  let lo = 0, hi = parts.length - 1;
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2);
    if (measure(text.slice(0, parts[n].index) + "…") <= width) lo = n;
    else hi = n - 1;
  }
  return text.slice(0, parts[lo].index) + "…";
}

export function resolveSpiralLabelPolicy(mode = "auto", containerW = 0, { dayRel = 0, debug = false } = {}) {
  const m = ["auto", "active", "on", "off"].includes(mode) ? mode : "auto";
  const w = Number(containerW) || 0;
  const narrow = w > 0 && w < 540;
  if (debug) return { mode: m, show: true, includeDone: true, narrow };
  if (m === "off") return { mode: m, show: false, includeDone: false, narrow: false };
  if (m === "on") return { mode: m, show: true, includeDone: true, narrow };
  if (m === "active") return { mode: m, show: true, includeDone: false, narrow };
  if (w < 360) return { mode: m, show: false, includeDone: false, narrow: true };
  if (w >= 540) return { mode: m, show: true, includeDone: true, narrow: false };
  return { mode: m, show: true, includeDone: dayRel < 0, narrow: true };
}

export function computeSpiralLabelScale(containerW, vbWidth, { targetTitlePx = 10.8, baseTitlePx = 10.5, maxScale = 1.34 } = {}) {
  if (!(containerW > 0) || !(vbWidth > 0) || containerW >= vbWidth) return 1;
  const renderScale = containerW / vbWidth;
  const needed = targetTitlePx / (baseTitlePx * renderScale);
  return Math.round(Math.min(maxScale, Math.max(1, needed)) * 100) / 100;
}

export function msToNextMinute(nowMs = Date.now()) {
  return Math.max(250, 60000 - (nowMs % 60000) + 50);
}

export function formatSpiralLabel(entry, maxCols = 18, compact = false) {
  const rawLabel = String(entry?.label || "").trim();
  const hadBot = /^🤖\s*/.test(rawLabel);
  let body = rawLabel.replace(/^🤖\s*/, "").trim();
  const pm = /^([^\s].{0,48}?)\s*->\s*(.+)$/.exec(body);
  if (pm && pm[2].trim()) body = pm[2].trim();
  const isDone = !!entry?.done;
  const isMirror = !!entry?.isMirror;
  const isAi = !!entry?.isAi || hadBot;
  const pfx = isDone ? "✓ " : isMirror ? "↗ " : "";
  const title = truncDisplay(body, Math.max(8, (Number(maxCols) || 18) - (pfx ? 2 : 0)));
  const text = `${pfx}${title}`;
  const hasSpan = entry?.start != null && entry?.end != null && Number.isFinite(entry.start) && Number.isFinite(entry.end);
  const spanMin = hasSpan ? Math.max(1, Math.round(entry.end - entry.start)) : 0;
  const showMin = entry?.totalDur > 0 ? Math.round(entry.totalDur) : spanMin;
  const durText = showMin > 0 ? dur(showMin) : "";
  const pctText = !isDone && entry?.progress > 0 && entry.progress < 1 ? `${Math.round(entry.progress * 100)}%` : "";
  let meta = "";
  if (!compact) {
    if (hasSpan) {
      meta = `${isAi ? "🤖 " : ""}${clockRange(entry.start, entry.end)}${durText ? ` · ${durText}` : ""}${pctText ? ` · ${pctText}` : ""}`;
    } else if (isAi || durText || pctText) {
      meta = [isAi ? "🤖" : "", durText, pctText].filter(Boolean).join(" · ");
    }
  }
  const inlineDur = compact ? [pctText, durText].filter(Boolean).join(" ") : "";
  return { text, meta, durText: inlineDur, isAi, isMirror };
}

export function layoutSpiralLabels(entries, opts = {}) {
  const { cx = 160, cy = 160, maxLabels = 10, containerW = 0, fontScale = 1, includeDone = true } = opts;
  const fs = Math.max(1, Number(fontScale) || 1);
  const measure = opts.measure || ((text, kind) => fallbackSpiralMeasure(text, kind) * fs);
  const source = includeDone === false ? (entries || []).filter((e) => e && !e.done) : (entries || []);
  if (!Array.isArray(source) || !source.length) return [];
  const bestByItem = new Map();
  for (const e of source) {
    if (!e || !e.label) continue;
    const span = Math.max(0, (e.end ?? 0) - (e.start ?? 0));
    const key = e.item ?? `${e.label}|${e.start}`;
    const prev = bestByItem.get(key);
    if (!prev || span > prev._span) bestByItem.set(key, { ...e, _span: span });
  }
  const picked = [...bestByItem.values()]
    .sort((a, b) => (b.prioWeight || 0) - (a.prioWeight || 0) || b._span - a._span)
    .slice(0, maxLabels)
    .sort((a, b) => (a.midAngle ?? 0) - (b.midAngle ?? 0));
  const narrow = containerW > 0 && containerW < 540;
  const veryNarrow = containerW > 0 && containerW < 440;
  const vertexCos = opts.vertexCos ?? (narrow ? 0.52 : 0.22);
  const padY = opts.padY ?? (narrow ? Math.round(58 * fs) : 48);
  const counts = { left: 0, right: 0, vertex: 0 };
  for (const e of picked) {
    const cosA = Math.cos(e.midAngle ?? 0);
    if (Math.abs(cosA) < vertexCos) counts.vertex++;
    else if (cosA < 0) counts.left++;
    else counts.right++;
  }
  const bothSides = counts.left > 0 && counts.right > 0;
  const hideInlineDur = narrow && bothSides;
  const maxBoxW = opts.maxBoxW ?? (narrow
    ? (bothSides ? Math.round((veryNarrow ? 104 : 114) * fs) : Math.round(130 * fs))
    : (bothSides ? 116 : 148));
  const padX = opts.padX ?? (narrow ? maxBoxW + 10 : (bothSides ? 124 : 148));
  const ringClearR = narrow ? 158 : 166;
  const ringClearPad = narrow ? 6 : 9;
  const ringHitR = narrow ? 156 : 163;
  const minY = cy - 160 - padY + 4, maxY = cy + 160 + padY - 4;
  const placed = [];
  const hitsRing = (cand) => {
    const nx = Math.max(cand.x, Math.min(cx, cand.x + cand.w));
    const ny = Math.max(cand.y, Math.min(cy, cand.y + cand.h));
    return Math.hypot(nx - cx, ny - cy) < ringHitR;
  };
  const collides = (cand, gapY) => hitsRing(cand) || placed.some((p) => (
    cand.x < p.x + p.w + 4 && cand.x + cand.w + 4 > p.x
    && cand.y < p.y + p.h + Math.max(gapY, p.gapY || 3) && cand.y + cand.h + Math.max(gapY, p.gapY || 3) > p.y
  ));
  const ordered = [
    ...picked.filter((e) => Math.abs(Math.cos(e.midAngle ?? 0)) < vertexCos),
    ...picked.filter((e) => Math.abs(Math.cos(e.midAngle ?? 0)) >= vertexCos),
  ];
  for (const e of ordered) {
    const a = e.midAngle ?? 0;
    const cosA = Math.cos(a), sinA = Math.sin(a);
    const atVertex = Math.abs(cosA) < vertexCos;
    const onLeft = !atVertex && cosA < 0;
    const side = atVertex ? "vertex" : (onLeft ? "left" : "right");
    const hasRichMeta = (e.start != null && e.end != null) || (e.totalDur > 0) || e.isAi || (e.progress > 0 && e.progress < 1);
    const wantCompact = narrow || (counts[side] > 5) || !hasRichMeta;
    const fmt = formatSpiralLabel(e, Infinity, wantCompact);
    if (hideInlineDur) fmt.durText = "";
    const compact = wantCompact || !fmt.meta;
    const h = Math.round((compact ? 16 : 27) * fs);
    const gapY = Math.max(3, Math.round((compact ? 3 : 5) * fs));
    const padInner = Math.round(14 * Math.min(1.15, fs));
    const textWidth = maxBoxW - padInner;
    const durWidth = fmt.durText ? measure(`\u00a0\u00a0${fmt.durText}`, "duration") : 0;
    fmt.text = truncateSpiralText(fmt.text, textWidth - durWidth, (s) => measure(s, "title"));
    fmt.meta = truncateSpiralText(fmt.meta, textWidth, (s) => measure(s, "meta"));
    const w = Math.max(Math.round(52 * fs), Math.max(measure(fmt.text, "title") + durWidth, measure(fmt.meta, "meta")) + padInner);
    const rIdeal = Math.max(168, (e.segR ?? 141) + 28);
    const xForY = (yPos, extraOut = 0, clampToPad = true) => {
      const yc = yPos + h / 2;
      const dyC = yc - cy;
      const ringClearX = Math.abs(dyC) < ringClearR ? Math.sqrt(Math.max(0, ringClearR * ringClearR - dyC * dyC)) : 0;
      const offX = Math.max(58, ringClearX + ringClearPad) + extraOut;
      const limitPad = clampToPad ? padX : padX + maxBoxW + 24;
      return onLeft
        ? Math.max(cx - 160 - limitPad + 4, cx - offX - w)
        : Math.min(cx + 160 + limitPad - 4 - w, cx + offX);
    };
    let chosenY = null, chosenX = null;
    if (atVertex) {
      const baseY = sinA < 0 ? Math.max(minY, cy - 172 - h) : Math.min(maxY - h, cy + 172);
      const baseX = Math.min(cx + 160 + padX - w - 4, Math.max(cx - 160 - padX + 4, cx + rIdeal * cosA - w / 2));
      const vStep = narrow || fs > 1 ? Math.max(14, Math.round((h + gapY) * 1.05)) : 14;
      const vSteps = sinA < 0 ? [0, -vStep, -vStep * 2] : [0, vStep, vStep * 2];
      const hSteps = narrow || fs > 1 ? [0, -64, 64, -120, 120] : [0, -44, 44, -96, 96, -132, 132];
      for (const dy of vSteps) {
        const y = Math.min(maxY - h, Math.max(minY, baseY + dy));
        for (const dx of hSteps) {
          const x = Math.min(cx + 160 + padX - w - 4, Math.max(cx - 160 - padX + 4, baseX + dx));
          if (!collides({ x, y, w, h }, gapY)) { chosenY = y; chosenX = x; break; }
        }
        if (chosenY != null) break;
      }
    } else {
      const sideMinY = cy - (narrow ? 156 : 154), sideMaxY = cy + (narrow ? 156 : 154) - h;
      const idealY = Math.min(sideMaxY, Math.max(sideMinY, cy + rIdeal * sinA - h / 2));
      const sideStep = narrow || fs > 1 ? Math.max(18, Math.round((h + gapY) * 1.05)) : 18;
      const sideOffsets = [0];
      for (let k = 1; k <= 7; k++) sideOffsets.push(k * sideStep, -k * sideStep);
      for (const dy of sideOffsets) {
        const y = Math.min(sideMaxY, Math.max(sideMinY, idealY + dy));
        const x = xForY(y);
        if (!collides({ x, y, w, h }, gapY)) { chosenY = y; chosenX = x; break; }
      }
      if (chosenY == null && !narrow) {
        const extraOut = Math.round(maxBoxW * 0.8 + 14);
        for (const dy of sideOffsets) {
          const y = Math.min(sideMaxY, Math.max(sideMinY, idealY + dy));
          const x = xForY(y, extraOut, false);
          if (!collides({ x, y, w, h }, gapY)) { chosenY = y; chosenX = x; break; }
        }
      }
    }
    if (chosenY == null) continue;
    const ax = e.anchorX ?? (cx + (e.segR ?? 141) * cosA);
    const ay = e.anchorY ?? (cy + (e.segR ?? 141) * sinA);
    let endX, endY, pathD;
    if (atVertex) {
      endX = chosenX + w / 2;
      endY = sinA < 0 ? chosenY + h + 4 : chosenY - 4;
      const ctrlX = ax, ctrlY = (ay + endY) / 2;
      pathD = `M ${ax.toFixed(1)},${ay.toFixed(1)} Q ${ctrlX.toFixed(1)},${ctrlY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
    } else {
      endX = onLeft ? chosenX + w + 5 : chosenX - 5;
      const dyRel = Math.max(-1, Math.min(1, (ay - (chosenY + h / 2)) / 90));
      endY = chosenY + h / 2 + dyRel * Math.min(4.5, h * 0.25);
      const kx = onLeft ? Math.min(ax - 6, endX + 12) : Math.max(ax + 6, endX - 12);
      const ky = endY;
      const distA = Math.hypot(kx - ax, ky - ay);
      const distB = Math.abs(endX - kx);
      if (distA >= 10 && distB >= 6) {
        const cr = Math.min(5, distA * 0.4, distB * 0.5);
        const p1x = kx - ((kx - ax) / distA) * cr;
        const p1y = ky - ((ky - ay) / distA) * cr;
        const p2x = kx + Math.sign(endX - kx) * cr;
        const p2y = ky;
        pathD = `M ${ax.toFixed(1)},${ay.toFixed(1)} L ${p1x.toFixed(1)},${p1y.toFixed(1)} Q ${kx.toFixed(1)},${ky.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)} L ${endX.toFixed(1)},${endY.toFixed(1)}`;
      } else {
        pathD = `M ${ax.toFixed(1)},${ay.toFixed(1)} Q ${kx.toFixed(1)},${ky.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
      }
    }
    placed.push({
      item: e.item, text: fmt.text, meta: fmt.meta, durText: fmt.durText, compact, gapY, fontScale: fs,
      x: chosenX, y: chosenY, w, h, onLeft, atVertex, sinA,
      anchorX: ax, anchorY: ay, endX, endY, pathD,
      toneCls: e.toneCls || "", done: !!e.done, color: e.color || "",
    });
  }
  return placed;
}

export function computeSpiralViewBox(placedLabels, opts = {}) {
  const padX = opts.padX ?? 8, padY = opts.padY ?? 6;
  let minX = -10, maxX = 330, minY = -10, maxY = 330;
  for (const lb of placedLabels || []) {
    minX = Math.min(minX, Math.floor(lb.x - padX));
    maxX = Math.max(maxX, Math.ceil(lb.x + lb.w + padX));
    minY = Math.min(minY, Math.floor(lb.y - padY));
    maxY = Math.max(maxY, Math.ceil(lb.y + lb.h + padY));
  }
  const w = Math.max(320, maxX - minX);
  const h = Math.max(320, maxY - minY);
  return { x: minX, y: minY, w, h, viewBox: `${minX} ${minY} ${w} ${h}`, maxWidth: Math.min(680, Math.max(340, Math.ceil(w))) };
}

export function spiralGeometry(S, E) {
  const size = 320, c = size / 2, R0 = 141, R1 = 41;
  const ang = (t) => ((t / 60) % 12) / 12 * Math.PI * 2 - Math.PI / 2;
  const rad = (t) => R0 - (R0 - R1) * (Math.min(Math.max(t, S), E) - S) / (E - S);
  const pt = (t, dr = 0) => [c + (rad(t) + dr) * Math.cos(ang(t)), c + (rad(t) + dr) * Math.sin(ang(t))];
  const arc = (a, b, dr = 0) => {
    a = Math.max(a, S); b = Math.min(b, E);
    if (b <= a) return null;
    const n = Math.max(1, Math.ceil((b - a) / 2));
    let d = "";
    for (let i = 0; i <= n; i++) d += (i ? " L " : "M ") + pt(a + (b - a) * i / n, dr).map((v) => v.toFixed(2)).join(" ");
    return d;
  };
  return { size, c, ang, rad, pt, arc };
}

/**
 * Find the nearest minute along the spiral `pt(minute)` curve within `[min, max]`,
 * snapping interior candidates to `step`-minute boundaries while always checking `min` and `max`.
 * @param {number} x
 * @param {number} y
 * @param {{ pt?: (t: number) => [number, number], min?: number, max?: number, step?: number, fallback?: number }} [opts]
 */
export function nearestSpiralMinute(x, y, { pt = null, min = 0, max = 0, step = 5, fallback = min } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || typeof pt !== "function" || !(max >= min)) {
    return fallback;
  }
  const s = Math.max(1, Math.round(step) || 5);
  let best = fallback;
  let bestDist = Infinity;
  const testCandidate = (tm) => {
    const [px, py] = pt(tm);
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = tm;
    }
  };
  testCandidate(min);
  const firstStep = Math.ceil(min / s) * s;
  const lastStep = Math.floor(max / s) * s;
  for (let tm = firstStep; tm <= lastStep; tm += s) {
    testCandidate(tm);
  }
  if (max !== min) testCandidate(max);
  return best;
}

/**
 * Suggest a default `[start, end]` range inside a spiral slot or gap around `clickedMin`.
 * Short intervals (`<= preferFullMax`) default to the whole block; longer intervals center/start near `clickedMin`.
 * @param {number} slotStart
 * @param {number} slotEnd
 * @param {number | null} clickedMin
 * @param {{ defaultDur?: number, snap?: number, preferFullMax?: number }} [opts]
 */
export function suggestSlotRange(slotStart, slotEnd, clickedMin, { defaultDur = 30, snap = 5, preferFullMax = 60 } = {}) {
  const s = Math.round(slotStart);
  const e = Math.round(slotEnd);
  const wantFallback = Math.max(5, Math.round(defaultDur) || 30);
  if (!(e > s)) return { start: s, end: s + wantFallback };
  const span = e - s;
  if (span <= preferFullMax) return { start: s, end: e };
  const want = Math.min(span, wantFallback);
  const snapUnit = Math.max(1, Math.round(snap) || 5);
  const baseStart = Number.isFinite(clickedMin) ? Math.round(clickedMin / snapUnit) * snapUnit : s;
  const start = Math.max(s, Math.min(e - want, baseStart));
  const end = Math.min(e, start + want);
  return { start, end };
}

export const SPIRAL_LANES = [0, 4, -4, 7.5, -7.5, 10.5];

export function spiralSegmentPath(a, b, laneOffset, rad, arc) {
  const k = 2 * Math.PI * rad((a + b) / 2) / 720;
  const gap = (b - a) * k > 6 ? 0.8 / k : 0;
  return arc(a + gap, b - gap, laneOffset);
}

export function spiralTaskSpans(items, plan, orphans, playing = false) {
  return [
    ...items.filter((i) => i.kind === "event").map((e) => [e.start, e.end]),
    ...items.filter((i) => isCountedDoneTask(i)).flatMap((t) => (playing ? (t._fullSegments || t.segments || []) : (t.segments || []))),
    ...plan.queue.flatMap((t) => t.segments || []),
    ...plan.suspended.flatMap((t) => t.worked || []),
    ...orphans.flatMap((o) => o.segs || []),
    ...items.filter((i) => i.kind === "log").map((l) => [l.start, l.start]),
  ];
}

export function forEachSpiralSegment(items, plan, orphans, { hideDone, playing, now, dayRel }, drawSeg) {
  const isRev = (item) => getHooks().extraReviewParser?.(item) || false;
  const shallowTop = (arr) => [...arr].sort((a, b) => (b.indent || 0) - (a.indent || 0));
  const altTasks = new Set(plan.queue.filter((t) => t.segments.length > t.workedN).sort((a, b) => a.segments[a.workedN][0] - b.segments[b.workedN][0]).filter((_, idx) => idx % 2 === 1));
  const altEvents = new Set(items.filter((i) => i.kind === "event" && i.state !== "done" && !i.cal).sort((a, b) => a.start - b.start).filter((_, idx) => idx % 2 === 1));
  for (const o of orphans) for (const [a, b] of o.segs) drawSeg(a, b, "naut-task naut-worked", o);
  for (const t of shallowTop(plan.suspended)) for (const [a, b] of t.worked || []) drawSeg(a, b, "naut-task naut-worked", t);
  if (!hideDone) {
    for (const t of shallowTop(items.filter((i) => isCountedDoneTask(i)))) {
      const segs = playing ? (t._fullSegments || t.segments || []) : (t.segments || []);
      for (const [a, b] of segs) {
        const b1 = playing ? Math.min(b, now) : b;
        if (b1 > a) drawSeg(a, b1, isRev(t) ? "naut-done naut-review" : t.game ? "naut-done naut-game-seg" : t.mainA ? "naut-done naut-main-done" : "naut-done", t);
      }
    }
  }
  for (const t of shallowTop(plan.queue)) t.segments.forEach(([a, b], i) => {
    if (i < t.workedN) drawSeg(a, b, (t.main ? "naut-main" : t.prio ? "naut-prio" : "naut-task") + " naut-worked", t);
  });
  const evs = shallowTop(items.filter((i) => i.kind === "event"));
  if (!hideDone) for (const e of evs) if (e.state === "done") drawSeg(e.start, e.end, "naut-event naut-done-event", e);
  for (const e of evs) if (e.state !== "done") {
    const expCls = dayRel === 0 && e.end <= now ? " naut-expired-event" : "";
    const altCls = altEvents.has(e) ? " naut-alt" : "";
    drawSeg(e.start, e.end, (e.prio ? "naut-prio" : "naut-event") + expCls + altCls, e);
  }
  for (const t of shallowTop(plan.queue)) t.segments.forEach(([a, b], i) => {
    if (i >= t.workedN) drawSeg(a, b, (t.main ? "naut-main" : t.prio ? "naut-prio" : "naut-task") + (t.doing && dayRel === 0 ? " naut-live" : "") + (altTasks.has(t) ? " naut-alt" : ""), t);
  });
}
