import { t } from "../i18n/index.js";
import { AI_AGENTS, AI_AGENT_COLORS } from "./constants.js";
import { getHooks } from "./hooks.js";
import { pathBase, normPath } from "./path-utils.js";
import { journalDayCutoff, normalize, pad, unionMin, unionSegs } from "./time.js";

const fmtKey = (d, cfg) => cfg.format.replace("YYYY", d.getFullYear()).replace("MM", pad(d.getMonth() + 1)).replace("DD", pad(d.getDate()));

export function aiDay(ms, cfg) {
  const cutoff = journalDayCutoff(cfg);
  const d = new Date(ms - cutoff * 3600e3);
  const mid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { key: fmtKey(d, cfg), t: (ms - mid) / 60000 };
}

export const aiAgent = (x) => (x && x.agent ? x.agent : "claude");
export const aiAgentName = (id, catalog = null) => AI_AGENTS[id] || catalog?.[id]?.short || catalog?.[id]?.name || String(id || "Claude");
export const aiAgentColor = (id, catalog = null) => AI_AGENT_COLORS[id] || catalog?.[id]?.color || "#6f86a8";

export const dayAgentKeys = (day) => {
  if (!day) return [];
  if (!day.by) return day.segs?.length ? ["claude"] : [];
  const base = Object.keys(AI_AGENTS).filter((k) => day.by[k]);
  const extra = Object.keys(day.by).filter((k) => !AI_AGENTS[k]).sort();
  return [...base, ...extra];
};

export const aiPrimary = (cfg) => (cfg && AI_AGENTS[cfg.aiPrimary] ? cfg.aiPrimary : "claude");
export const aiOn = (cfg) => Object.keys(AI_AGENTS).filter((k) => !(cfg && cfg.aiAgents) || cfg.aiAgents[k] !== false || k === aiPrimary(cfg));

export const aiWhere = (x, catalog = null) => {
  const a = aiAgent(x), app = x.app || "";
  if (a === "claude") return app === "cli" ? t("ai.terminal") : t("ai.claude_desktop");
  if (a === "codex") return /desktop/i.test(app) ? t("ai.codex_desktop") : /tui|cli|exec/i.test(app) ? t("ai.codex_terminal") : "Codex";
  if (a === "dsh") return "DeepSeek Harness";
  if (a === "antigravity") return "Antigravity";
  return aiAgentName(a, catalog);
};

export function aiPick(day, cfg) {
  if (!day) return null;
  if (day._fromDeck) return day;
  const on = new Set(aiOn(cfg));
  const by = day.by || { claude: { wall: day.wall, agent: day.agent, out: day.out, segs: day.segs } };
  const keep = Object.keys(by).filter((k) => on.has(k));
  if (keep.length === Object.keys(by).length) return day;
  if (!keep.length) return null;
  const list = (day.list || []).filter((x) => on.has(aiAgent(x)));
  const segs = unionSegs(keep.flatMap((k) => by[k].segs.map(([a, b]) => [a, b])));
  const sum = (f) => (keep.every((k) => by[k][f] != null) ? keep.reduce((n, k) => n + by[k][f], 0) : day[f]);
  const proj = {};
  for (const [name, p] of Object.entries(day.proj || {})) {
    const agents = Object.fromEntries(Object.entries(p.agents || {}).filter(([k]) => on.has(k)));
    const min = Object.values(agents).reduce((n, m) => n + m, 0), out = list.filter((x) => x.dir === name).reduce((n, x) => n + x.out, 0);
    if (min || out) proj[name] = { min, out, agents };
  }
  const models = {};
  if (keep.every((k) => by[k].models)) for (const k of keep) for (const [m, v] of Object.entries(by[k].models)) models[m] = (models[m] || 0) + v;
  return {
    ...day,
    by: Object.fromEntries(keep.map((k) => [k, by[k]])),
    list,
    segs,
    proj,
    sessions: list.length,
    wall: Math.round(segs.reduce((n, [a, b]) => n + b - a, 0)),
    agent: sum("agent"),
    out: sum("out"),
    calls: sum("calls"),
    fresh: sum("fresh"),
    cached: sum("cached"),
    prompts: sum("prompts"),
    models: keep.every((k) => by[k].models) ? models : day.models,
  };
}

export function projectAiDay(raw, cfg) {
  const day = aiPick(raw, cfg);
  if (!day) return null;
  const start = cfg.dayStart * 60;
  const project = (segs) => (segs || []).flatMap(([a, b]) => {
    const shifted = normalize(a, cfg);
    if (shifted === a) return [[a, b]];
    const split = Math.min(b, start);
    return [...(split < b ? [[split, b]] : []), [shifted, split + shifted - a]];
  });
  const entry = (row) => ({ ...row, segs: project(row.segs) });
  return {
    ...entry(day),
    by: day.by && Object.fromEntries(Object.entries(day.by).map(([agent, row]) => [agent, entry(row)])),
    list: (day.list || []).map(entry),
  };
}

export function aiJoin(a, b) {
  if (!a || !b) return a || b || null;
  const segs = unionSegs([...(a.segs || []), ...(b.segs || [])].map(([x, y]) => [x, y]));
  const proj = JSON.parse(JSON.stringify(a.proj || {}));
  for (const [n, p] of Object.entries(b.proj || {})) {
    const q = (proj[n] ||= { min: 0, out: 0 });
    q.min += p.min || 0; q.out += p.out || 0;
    for (const [k, m] of Object.entries(p.agents || {})) (q.agents ||= {})[k] = (q.agents[k] || 0) + m;
  }
  const models = { ...(a.models || {}) };
  for (const [m, v] of Object.entries(b.models || {})) models[m] = (models[m] || 0) + v;
  const add = (f) => (a[f] || 0) + (b[f] || 0), list = [...(a.list || []), ...(b.list || [])];
  return {
    ...a,
    by: { ...(a.by || {}), ...(b.by || {}) },
    list,
    sessions: list.length,
    segs,
    wall: Math.round(segs.reduce((n, [x, y]) => n + y - x, 0)),
    proj,
    models,
    agent: add("agent"),
    out: add("out"),
    fresh: add("fresh"),
    cached: add("cached"),
    calls: add("calls"),
    prompts: add("prompts"),
  };
}

export function aiProject(cwd, homeDir = "") {
  if (!cwd) return "?";
  const norm = normPath(cwd);
  if (/\/WorkBuddy\/\d{4}-\d\d-\d\d/.test(norm)) return "WorkBuddy";
  const p = norm.split("/.claude/worktrees/")[0].replace(/\/+$/, "");
  const resolvedHome = homeDir || getHooks().getHomeDir?.() || "";
  const home = normPath(resolvedHome).replace(/\/+$/, "");
  return home && p === home ? "~" : pathBase(p) || p;
}

export function aiIsPrompt(d) {
  if (d.isMeta || d.isSidechain) return false;
  const c = d.message && d.message.content;
  const text = typeof c === "string" ? c : Array.isArray(c) && !c.some((b) => b.type === "tool_result") ? c.filter((b) => b.type === "text").map((b) => b.text).join("") : "";
  return text.trim() && !/^\s*(<(command-|local-command|system-reminder|task-notification|ci-monitor)|\[Request interrupted)/.test(text) ? text.trim() : "";
}

export function aiStep(name, input) {
  const i = input || {}, n = String(name || "");
  const cut = (x) => { x = String(x || "").replace(/\s+/g, " ").trim(); return x.length > 36 ? x.slice(0, 35) + "…" : x; };
  if (/^(Bash|shell|local_shell_call|exec_command|shell_command)$/i.test(n)) return cut(i.description || (Array.isArray(i.command) ? i.command[i.command.length - 1] : i.command || i.cmd) || t("ai.running_a_command"));
  if (/^(Edit|MultiEdit|NotebookEdit|apply_patch|str_replace_editor)$/i.test(n)) return cut(t("ai.editing_tpl", { v0: pathBase(i.file_path || i.notebook_path || i.path) || t("ai.a_file") }));
  if (/^(Write|create_file)$/i.test(n)) return cut(t("ai.writing_tpl", { v0: pathBase(i.file_path || i.path) }));
  if (/^(Read|view)$/i.test(n)) return cut(t("ai.reading_tpl", { v0: pathBase(i.file_path || i.path) }));
  if (/^(Grep|Glob|search)$/i.test(n)) return cut(t("ai.searching_tpl", { v0: i.pattern || i.query || "" }));
  if (/^(Agent|Task|subagent)$/i.test(n)) return cut(t("ai.delegating_tpl", { v0: i.description || "" }));
  if (/^(WebSearch|web_search)$/i.test(n)) return cut(t("ai.searching_the_web_for_tpl", { v0: i.query || "" }));
  if (/^(WebFetch|web_fetch)$/i.test(n)) return t("ai.reading_a_web_page");
  if (n === "Skill") return cut(t("ai.using_skill_tpl", { v0: i.skill || "" }));
  if (/^todo/i.test(n)) return t("ai.updating_to_dos");
  return cut(n.startsWith("mcp__") ? n.split("__").pop() : n);
}

export const todoOf = (pairs) => {
  if (!pairs.length) return null;
  const cur = (pairs.find(([st]) => st === "in_progress") || [])[1] || "";
  return { done: pairs.filter(([st]) => st === "completed").length, total: pairs.length, cur: String(cur).replace(/\s+/g, " ").slice(0, 36) };
};

export const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n));
export const tokUsed = (x) => (x ? (x.out || 0) + (x.fresh || 0) : 0);

export function aiFor(segs, list, label = "") {
  const words = new Set([...(label.toLowerCase().match(/[a-z0-9][a-z0-9.+-]{2,}/g) || [])]);
  for (const run of label.match(/\p{Script=Han}+/gu) || []) for (let i = 0; i + 1 < run.length; i++) words.add(run.slice(i, i + 2));
  const out = [];
  for (const x of list || []) {
    let ov = 0;
    for (const [a, b] of segs || []) for (const [c, d] of x.segs || []) ov += Math.max(0, Math.min(b, d) - Math.max(a, c));
    if (ov < 2) continue;
    const hay = `${x.title || ""} ${x.text || ""}`.toLowerCase();
    let hit = 0;
    for (const w of words) if (hay.includes(w)) hit++;
    out.push({ ...x, overlap: Math.round(ov), related: words.size > 0 && hit >= Math.min(2, words.size) });
  }
  return out.sort((a, b) => b.related - a.related || b.overlap - a.overlap);
}

export function aiSegmentSessions(list, agent, start, end) {
  return (list || []).filter((x) => aiAgent(x) === agent).map((x) => ({
    ...x,
    overlap: unionMin((x.segs || []).map(([a, b]) => [Math.max(start, a), Math.min(end, b)]).filter(([a, b]) => b > a)),
  })).filter((x) => x.overlap > 0).sort((a, b) => b.overlap - a.overlap || (b.min || 0) - (a.min || 0));
}

export function aiHoverSession(x, meta = {}, current = true) {
  const clean = (v, max = 160) => String(v || "").replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/\*\*/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^\s*[-*+]\s+/gm, "").replace(/\s*\^[a-z0-9-]+\s*$/i, "").replace(/\s+/g, " ").trim().slice(0, max);
  const m = current ? meta : {};
  const rounds = Array.isArray(m.rounds) ? m.rounds : [];
  const done = rounds.filter((r) => r.summary || (r.doneAt && r.said)).slice(-1)[0];
  const todo = aiAgent(x) === "claude" && m.todo;
  return {
    title: clean(m.title || x.title || (x.text || "").split(" / ")[0] || x.dir, 400),
    state: m.state || null,
    progress: todo?.total
      ? t("ai.steps_tpl", { v0: todo.done, v1: todo.total, v2: todo.cur ? ` · ${clean(todo.cur, 70)}` : "" })
      : m.turns > 0
        ? t("ai.turn_tpl", { v0: m.turns })
        : "",
    step: clean(m.step, 100),
    model: clean(m.model || x.model, 100),
    cwd: m.cwd || x.cwd || "",
    reply: current ? clean(done?.summary || done?.said || m.lastText, 100) : "",
  };
}
