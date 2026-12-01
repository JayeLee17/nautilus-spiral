import * as OB from "obsidian";
import { t } from "../i18n/index.js";
import { aiFor, aiPick, projectAiDay } from "../core/ai-core.js";
import { parseJournal } from "../core/journal.js";
import { buildPeriodReview, extractCats, summarizeEstimateRows } from "../core/review.js";
import { applyWork, capacity, dayReview, isAutoTask, resolveTaskActualMinutes, resolveTaskWorkSegments, schedule, useClockTotal } from "../core/schedule.js";
import { dur, normalize, pad, unionMin, workKey } from "../core/time.js";
import { splitLines } from "../core/tokens.js";
import { isVaultFile } from "../host/obsidian-guards.js";
import { AiSessionsModal } from "../ui/modals/ai-sessions-modal.js";

/**
 * Assemble live snapshot data for `StatusModal` ("Status now: doing, capacity, up next").
 */
export async function buildDayReviewStatusData(plugin) {
  const cfg = plugin.settings;
  const date = plugin.today();
  const dayKey = date.format(cfg.format);
  const m = OB.moment();
  const now = normalize(m.hours() * 60 + m.minutes(), cfg);
  const bounds = (cfg.dayBounds || {})[dayKey] || {};
  const S = bounds.start ?? cfg.dayStart * 60;
  const E = bounds.end ?? cfg.dayEnd * 60;
  const d = {
    date,
    dayKey,
    now,
    S,
    E,
    file: plugin.todayFile(),
    doing: [],
    suspended: [],
    next: [],
    over: [],
    events: [],
    C: null,
    done: 0,
    open: 0,
    review: null,
    ai: null,
    gaps: null,
  };
  if (!d.file) return d;

  const items = parseJournal(await plugin.readLiveContent(d.file), cfg);
  plugin.withCalendar(items, date);
  applyWork(items, cfg, dayKey, now, 0, bounds);
  const plan = schedule(items, cfg, now, 0, bounds);
  d.C = capacity(items, plan, cfg, now, 0, bounds);

  const auto = plugin.autoKeys(dayKey);
  const base = OB.moment(dayKey, cfg.format).valueOf();
  const work = (cfg.workLog || {})[dayKey] || {};
  const open = items.filter((tk) => tk.kind === "task" && tk.state === "open" && !tk.container);
  d.doing = open.filter((tk) => tk.doing).map((tk) => {
    const seg = (work[workKey(tk.label)] || []).find((s) => s[1] == null);
    return { item: tk, auto: isAutoTask(tk, auto), since: seg ? base + seg[0] * 60e3 : null, spent: tk.spentToday };
  });
  d.suspended = plan.suspended;
  d.next = plan.queue
    .filter((tk) => !tk.doing && tk.segments.length > tk.workedN)
    .sort((a, b) => a.segments[a.workedN][0] - b.segments[b.workedN][0])
    .slice(0, 5);
  d.over = plan.queue.filter((tk) => tk.overflow);
  d.events = items.filter((i) => i.kind === "event" && i.end > now).sort((a, b) => a.start - b.start).slice(0, 3);

  const tasks = items.filter((i) => i.kind === "task" && !i.container);
  d.done = tasks.filter((i) => i.state === "done").length;
  d.open = open.length;
  d.review = cfg.showDayReview !== false ? dayReview(items, cfg, { live: true, auto }).summary : null;
  d.ai = cfg.showAi !== false ? aiPick((await plugin.aiUsage()).days[dayKey], cfg) : null;
  const games = cfg.trackGames ? ((await plugin.gameLog()).days[dayKey] || []) : [];
  d.games = games.length ? unionMin(games) : 0;
  return d;
}

/**
 * Open `AiSessionsModal` grouped by currently DOING manual tasks plus recently active standalone sessions.
 */
export async function showDoingAiModal(plugin) {
  const cfg = plugin.settings;
  const file = plugin.todayFile();
  if (!file) { new OB.Notice(t("plugin.no_daily_note_for_today")); return; }
  if (plugin.host.capabilities.desktop && !plugin._aiBusy) await plugin.scanAi();
  const key = plugin.today().format(cfg.format);
  const ai = projectAiDay((await plugin.aiUsage()).days[key], cfg);
  const items = parseJournal(await plugin.readLiveContent(file), cfg);
  const m = OB.moment();
  const now = normalize(m.hours() * 60 + m.minutes(), cfg);
  applyWork(items, cfg, key, now, 0, (cfg.dayBounds || {})[key] || {});
  const doing = items.filter((tk) => tk.kind === "task" && tk.state === "open" && tk.doing);
  const groups = [], matched = new Set();
  for (const tk of doing) {
    const list = aiFor(tk.worked, ai?.list, tk.label);
    for (const x of list) if (x.related) matched.add(x.sid);
    groups.push({ name: `▶ ${tk.label}`, sub: tk.spentToday >= 1 ? t("plugin.today_tpl", { v0: dur(tk.spentToday) }) : "", list });
  }
  const live = (ai?.list || [])
    .filter((x) => !matched.has(x.sid) && (x.segs || []).some(([, b]) => b >= now - 15))
    .map((x) => ({ ...x, related: true, lastAt: Math.max(...x.segs.map(([, b]) => b)) }));
  if (live.length) {
    const ids = new Set(live.map((x) => x.sid));
    for (const g of groups) g.list = g.list.filter((x) => x.related || !ids.has(x.sid));
    groups.push({ name: t("plugin.sessions_running_now_that_match"), list: live });
  }
  if (!doing.length && !live.length) {
    new OB.Notice(t("plugin.nothing_in_progress_and_no"));
    return;
  }
  new AiSessionsModal(plugin, t("plugin.what_you_re_doing_agent"), groups).open();
}

/**
 * Aggregate estimate-vs-actual statistics over the past `days` daily notes (cached by file mtime).
 */
export async function computeEstimatedVsActualReview(plugin, days) {
  const cfg = plugin.settings;
  const rows = [];
  const maxCache = (plugin._revFileCache ||= new Map());
  const cacheSig = `${cfg.format}|${cfg.dayStart}|${cfg.dayEnd}|${cfg.defaultDur}`;
  if (plugin._revFileSig !== cacheSig) {
    maxCache.clear();
    plugin._revFileSig = cacheSig;
  }
  for (let i = 0; i < days; i++) {
    const d = plugin.today().subtract(i, "days");
    const f = plugin.app.vault.getAbstractFileByPath(plugin.journalPath(d));
    if (!isVaultFile(f)) continue;
    const key = d.format(cfg.format);
    const workSnap = JSON.stringify((cfg.workLog || {})[key] || null);
    const prev = maxCache.get(f.path);
    if (prev && prev.mtime === f.stat.mtime && prev.workSnap === workSnap) {
      rows.push(...prev.rows);
      continue;
    }
    const text = await plugin.app.vault.cachedRead(f);
    const lines = splitLines(text);
    const items = parseJournal(text, cfg);
    applyWork(items, cfg, key, 0, -1, {});
    const auto = typeof plugin.autoKeys === "function" ? plugin.autoKeys(key) : new Set();
    const fileRows = [];
    for (const tk of items) {
      if (tk.kind === "event") {
        if (!tk.clock && !tk._hasChildAiWork) continue;
        const est = Math.max(1, Math.round((tk.end || 0) - (tk.start || 0)));
        const actual = resolveTaskActualMinutes(tk);
        if (actual < 1) continue;
        fileRows.push({ day: key, path: f.path, line: tk.line, label: tk.label, est, actual, cats: extractCats(lines[tk.line] || "") });
        continue;
      }
      if (tk.kind !== "task" || tk.state !== "done" || !(tk.est > 0) || isAutoTask(tk, auto)) continue;
      const clockTot = useClockTotal(tk);
      const segs = resolveTaskWorkSegments(tk);
      if (!segs.length && !clockTot) continue;
      const actual = resolveTaskActualMinutes(tk);
      if (actual < 1) continue;
      fileRows.push({ day: key, path: f.path, line: tk.line, label: tk.label, est: tk.est, actual, cats: extractCats(lines[tk.line] || "") });
    }
    maxCache.set(f.path, { mtime: f.stat.mtime, workSnap, rows: fileRows });
    rows.push(...fileRows);
    if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
  }
  return summarizeEstimateRows(rows, days);
}

/**
 * Build day/week/month multi-dimensional review payload for `SpiralReviewView`.
 */
export async function computePeriodReviewDashboard(plugin, mode = "week", offset = 0) {
  const cfg = plugin.settings;
  const today = plugin.today();
  let start, end, label;
  if (mode === "day") {
    start = today.clone().add(offset, "days").startOf("day");
    end = start.clone();
    label = start.format(t("plugin.ddd_mmm_d_yyyy"));
  } else if (mode === "month") {
    const m = today.clone().add(offset, "months");
    start = m.clone().startOf("month");
    end = m.clone().endOf("month");
    label = m.format(t("plugin.mmmm_yyyy"));
  } else {
    const w = today.clone().add(offset, "weeks");
    start = w.clone().startOf("isoWeek");
    end = w.clone().endOf("isoWeek");
    label = `${start.format("M/D")}–${end.format("M/D")} (${w.isoWeekYear()}-W${pad(w.isoWeek())})`;
  }
  if (end.isAfter(today, "day")) end = today.clone();

  const aiStore = cfg.showAi !== false ? await plugin.aiUsage({ skipScan: true }) : null;
  const gLog = cfg.trackGames ? await plugin.gameLog() : null;
  const nowM = OB.moment();
  const realNow = normalize(nowM.hours() * 60 + nowM.minutes(), cfg);
  const snapshots = [];
  const autoKeysByDay = {};
  for (let d = start.clone(); !d.isAfter(end, "day"); d.add(1, "days")) {
    const dayKey = d.format(cfg.format);
    const path = plugin.journalPath(d);
    const f = plugin.app.vault.getAbstractFileByPath(path);
    const isToday = d.isSame(today, "day");
    const content = isVaultFile(f) ? (isToday ? await plugin.readLiveContent(f) : await plugin.app.vault.cachedRead(f)) : "";
    const calSnap = isVaultFile(f) ? (plugin.cal?.cache?.get?.(d.format("YYYY-MM-DD")) || null) : null;
    autoKeysByDay[dayKey] = plugin.autoKeys(dayKey);
    snapshots.push({
      dayKey,
      dateStr: d.format("YYYY-MM-DD"),
      path: isVaultFile(f) ? f.path : path,
      content,
      isToday,
      now: isToday ? realNow : null,
      bounds: (cfg.dayBounds || {})[dayKey] || {},
      workLog: (cfg.workLog || {})[dayKey] || {},
      mainLog: (cfg.mainLog || {})[dayKey] || null,
      aiDay: aiPick(aiStore?.days?.[dayKey], cfg),
      deckBindings: plugin.deckJournalBindings(dayKey, isVaultFile(f) ? f.path : path),
      gameSegs: (gLog?.days?.[dayKey] || []),
      pomoDone: (cfg.pomodoroHistory || {})[dayKey] || [],
      pomoInterrupted: (cfg.pomodoroInterrupted || {})[dayKey] || [],
      calItems: calSnap?.items || [],
    });
  }

  const weeklyRows = [];
  for (let i = 0; i < 56; i++) {
    const d = today.clone().subtract(i, "days");
    const f = plugin.app.vault.getAbstractFileByPath(plugin.journalPath(d));
    if (!isVaultFile(f)) continue;
    const key = d.format(cfg.format);
    const wkLabel = `${d.isoWeekYear()}-W${pad(d.isoWeek())}`;
    const cached = plugin._revFileCache?.get(f.path);
    if (cached && cached.mtime === f.stat.mtime) {
      for (const r of cached.rows) weeklyRows.push({ ...r, weekLabel: wkLabel });
      continue;
    }
    const text = await plugin.app.vault.cachedRead(f);
    const items = parseJournal(text, cfg);
    applyWork(items, cfg, key, 0, -1, {});
    const auto = autoKeysByDay[key] || (typeof plugin.autoKeys === "function" ? plugin.autoKeys(key) : new Set());
    for (const tk of items) {
      if (tk.kind === "task" && tk.state === "done" && tk.est > 0 && !isAutoTask(tk, auto)) {
        const clockTot = useClockTotal(tk);
        const segs = resolveTaskWorkSegments(tk);
        if (!segs.length && !clockTot) continue;
        const actual = resolveTaskActualMinutes(tk);
        if (actual >= 1) weeklyRows.push({ day: key, est: tk.est, actual, weekLabel: wkLabel });
      }
    }
  }
  return buildPeriodReview(snapshots, cfg, {
    mode,
    label,
    reasons: cfg.reviewReasons || {},
    autoKeysByDay,
    fullWorkLog: cfg.workLog || {},
    weeklyRows,
    hasDeck: Boolean(plugin.agentDeck()),
  });
}
