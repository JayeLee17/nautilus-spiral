import { parseJournal } from "../core/journal.js";
import { buildSpiralScene } from "../core/spiral-scene.js";
import { computeSpiralBounds, journalDayCutoff } from "../core/time.js";

export const PLUGIN_API_VERSION = 1;

export const PLUGIN_API_METHODS = Object.freeze([
  "today",
  "dayCutoff",
  "journalPath",
  "todayPath",
  "journalDetect",
  "journalInitialContent",
  "getJournalPolicy",
  "updateJournalPolicy",
  "ensureToday",
  "openToday",
  "getPomodoroSummary",
  "startPomodoro",
  "stopPomodoro",
  "isPomodoroModalOpen",
  "activate",
  "snapshot",
  "applyCommand",
  "buildSpiralScene",
  "parseJournal",
  "computeSpiralBounds",
  "getConfig",
  "getState",
  "getCapabilities",
]);

/**
 * Derive a normalized active-Pomodoro summary suitable for tray/mini-window hosts.
 */
export function buildPomodoroSummary(pomodoroState, nowMs = Date.now(), fallbackLabel = "Pomodoro") {
  const active = pomodoroState?.active;
  if (!active || !Number.isFinite(Number(active.end))) return null;
  const end = Number(active.end);
  const remainingMs = end - nowMs;
  if (remainingMs <= 0) return null;
  return {
    label: active.task?.label || active.label || fallbackLabel,
    minutes: Number(active.minutes) || 25,
    remainingMin: Math.max(1, Math.ceil(remainingMs / 60000)),
    start: Number(active.start) || 0,
    end,
    taskKey: active.task?.key || "",
    isIndependent: !active.task,
  };
}

/**
 * Create the formal versioned plugin API exposed on `plugin.api` (`version: 1`)
 * for host integrations (e.g. Outline Journal) and cross-plugin consumers.
 */
export function createNautilusSpiralApi(plugin, { schemaVersion = 2 } = {}) {
  return Object.freeze({
    version: PLUGIN_API_VERSION,
    pluginId: "nautilus-spiral",
    schemaVersion,
    today: () => plugin.today(),
    dayCutoff: () => journalDayCutoff(plugin.settings),
    journalPath: (date) => plugin.journalPath(date),
    todayPath: () => plugin.journalPath(plugin.today()),
    journalDetect: () => plugin.journalDetect(),
    journalInitialContent: (date, targetPath) => plugin.journalInitialContent(date, targetPath),
    getJournalPolicy: () => plugin.getJournalPolicy(),
    updateJournalPolicy: (patch) => plugin.updateJournalPolicy(patch),
    ensureToday: () => plugin.ensureToday(),
    openToday: (reuse = false) => plugin.openToday(reuse),
    getPomodoroSummary: (nowMs = Date.now()) => buildPomodoroSummary(plugin.settings?.pomodoro, nowMs),
    startPomodoro: (minutes = null, taskSpec = null) => plugin.startPomodoro(minutes, taskSpec),
    stopPomodoro: (completed = false, opts = {}) => plugin.stopPomodoro(completed, opts),
    isPomodoroModalOpen: () => Boolean(plugin._pomoModalTask),
    activate: (focus = true, forceLeft = false) => plugin.activate(focus, forceLeft),
    snapshot: (opts = {}) => plugin.clientBridge.snapshot(opts),
    applyCommand: (cmd) => plugin.clientBridge.applyCommand(cmd),
    buildSpiralScene: (opts = {}) => buildSpiralScene(opts),
    parseJournal: (content, cfg = null) => parseJournal(content, cfg || plugin.settings),
    computeSpiralBounds: (cfg = null, bounds = null, spans = []) => computeSpiralBounds(cfg || plugin.settings, bounds, spans),
    getConfig: () => plugin.store.config,
    getState: () => plugin.store.state,
    getCapabilities: () => plugin.host.capabilities,
  });
}
