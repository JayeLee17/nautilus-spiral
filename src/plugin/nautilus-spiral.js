import * as OB from "obsidian";
import { getLocale, isZh, t } from "../i18n/index.js";
import {
  AUTO_MARK,
  COLORS,
  DEFAULTS,
  MAIN_MAX,
  REVIEW_VIEW_TYPE,
  SPIRAL_DEFAULT_JOURNAL_POLICY,
  VIEW_TYPE,
  isSameJournalPolicy,
  normalizeSpiralJournalPolicy,
} from "../core/constants.js";
import { fastHash, isPastDate } from "../core/cache-sig.js";
import { getHooks } from "../core/hooks.js";
import { aiDay, aiPick, fmtTok } from "../core/ai-core.js";
import {
  applyMirrorLines,
  detectJournal,
  diffLines,
  ganttOf,
  goalUnder,
  kwChanges,
  kwCue,
  kwSnapshot,
  linkUnder,
  mainNext,
  mainOf,
  mainPips,
  markMain,
  openTasks,
  parseClock,
  parseJournal,
  parseMirrorEmbed,
  subtree,
  toDoing,
  toPaused,
  toTodo,
} from "../core/journal.js";
import { splitLines } from "../core/tokens.js";
import { pomoTimeRange } from "../core/pomodoro.js";
import {
  applyWork,
  capacity,
  capSummary,
  dayReview,
  fill,
  schedule,
} from "../core/schedule.js";
import { msToNextMinute } from "../core/spiral-math.js";
import {
  clock,
  clockDay,
  clockRange,
  dur,
  durTag,
  elapsedText,
  fmtDate,
  journalDayCutoff,
  normalize,
  parseDuration,
  parseHourClock,
  parseProgress,
  signed,
  stripDuration,
  stripProgress,
  unionMin,
  unionSegs,
  workKey,
} from "../core/time.js";
import { inJournalDir, joinFolder } from "../core/tokens.js";
import { splitList } from "../core/path-utils.js";
import { isValidDiscordWebhook } from "../core/validation.js";
import {
  buildSanitizedDebugInfo,
  checkLatestRelease,
  shouldAutoCheckUpdate,
  shouldPromptUpdate,
} from "../core/update-check.js";
import {
  WELCOME_GUIDE_FLOOR,
  WELCOME_GUIDE_PATH,
  buildWelcomeGuideMarkdown,
  detectObsidianDailyTemplatePath,
  expandSpiralTemplateVars,
  resolveSpiralTemplateFile,
  shouldAutoOpenWelcomeGuide,
} from "../core/welcome-guide.js";
import { ObsidianAgentDeckBridge, extractAutoKeysFromState } from "../protocol/agent-deck.js";
import { CLIENT_BRIDGE_SCHEMA_VERSION } from "../protocol/contracts.js";
import { createNautilusSpiralApi } from "../protocol/plugin-api.js";
import { JournalWriteQueue } from "../storage/journal-queue.js";
import {
  SETTINGS_SCHEMA_VERSION,
  SettingsStore,
  serializeSettingsPayload,
} from "../storage/settings-store.js";
import { GoogleCalendar } from "../host/calendar-google.js";
import { MacCalendar } from "../host/calendar-mac.js";
import { defaultHost } from "../host/desktop-adapter.js";
import { hostManagesPluginUpdates } from "../host/capabilities.js";
import { isMarkdownView, isVaultFile } from "../host/obsidian-guards.js";
import { blip } from "../host/sound.js";
import { registerSpiralEmbedsPlugin } from "../editor/embed-spiral.js";
import { createKwLiveExtension } from "../editor/kw-live.js";
import { createMainSliderExtension } from "../editor/main-slider.js";
import {
  createPriorityAutoExtension,
  createPriorityBadgeExtension,
  registerPriorityMarkdownPostProcessor,
} from "../editor/priority-dom.js";
import { lucideWatch } from "../ui/dom-helpers.js";
import { BoundsModal } from "../ui/modals/bounds-modal.js";
import { GoalModal } from "../ui/modals/goal-modal.js";
import { openStandaloneJournalSetupModal } from "../ui/modals/journal-setup-modal.js";
import { QuickPanel } from "../ui/modals/quick-panel.js";
import { StatusModal } from "../ui/modals/status-modal.js";
import { SpiralReviewView } from "../ui/review/review-view.js";
import { SpiralSettings } from "../ui/settings/settings-tab.js";
import { SpiralView } from "../ui/spiral/view.js";
import {
  aiBytesSignature,
  aiCalendarSig,
  copyAiCacheFields,
  getOrScanAiUsage,
  loadAiFileCache,
  prepAiCacheSavePayload,
  buildAiCachePayload,
  readGameLogStore,
  pollActiveGames,
  runAiUsageScan,
  saveAiFileCache,
  saveAiFileCacheSync,
} from "./ai-cache.js";
import {
  completePomodoroSession,
  ensurePomodoroState,
  findActiveDoingTaskRef,
  openPomodoroTaskLine,
  recordPomodoroWorkSpan,
  resumePomodoroDoingState,
  setPomodoroCustomMinutes,
  setPomodoroPresetState,
  setPomodoroTaskKeywordState,
  startPomodoroSession,
  startPomodoroSessionAtCursor,
  stopPomodoroSession,
  tickPomodoroTimer,
} from "./pomodoro-controller.js";
import {
  buildDayReviewStatusData,
  computeEstimatedVsActualReview,
  computePeriodReviewDashboard,
  showDoingAiModal,
} from "./review-runner.js";
import {
  applyWidgetCommand,
  assignWidgetIds,
  buildWidgetClientSnapshot,
  createPlanNote,
  ensureWidgetInboxWatcher,
  processWidgetInbox,
  scanVaultTodos,
  stopWidgetInboxWatcher,
  tickWidgetExport,
  triggerWidgetReload,
} from "./widget-bridge.js";

/**
 * Nautilus Spiral Obsidian Plugin orchestrator.
 * Delegates pure scheduling/parsing to `src/core/`, host side effects to `src/host/`,
 * cross-plugin contracts to `src/protocol/`, settings/write queues to `src/storage/`,
 * and views/modals to `src/ui/` and `src/editor/`.
 */
export default class NautilusSpiral extends OB.Plugin {
  get host() {
    if (!this._host) this._host = defaultHost;
    return this._host;
  }

  get store() {
    if (!this._store) this._store = new SettingsStore(DEFAULTS);
    return this._store;
  }

  get journalQueue() {
    if (!this._journalQueue) this._journalQueue = new JournalWriteQueue();
    return this._journalQueue;
  }

  get agentDeckBridge() {
    if (!this._agentDeckBridge) {
      this._agentDeckBridge = new ObsidianAgentDeckBridge(
        () => this.agentDeck(),
        (dayKey, format) => {
          const d = OB.moment(dayKey, format || this.settings?.format, true);
          return d.isValid() ? d.format("YYYY_MM_DD") : "";
        },
      );
    }
    return this._agentDeckBridge;
  }

  async saveData(data) {
    const payload = serializeSettingsPayload(data ?? this.settings, DEFAULTS);
    return super.saveData(payload);
  }

  async onload() {
    const loaded = await this.loadData();
    const mig = this.store.load(loaded, DEFAULTS);
    this.settings = this.store.settings;

    if (mig.meta.clearedLegacyWebhook && mig.meta.legacyWebhook) {
      const legacyWebhook = mig.meta.legacyWebhook;
      const hasKeychain = typeof this.app?.secretStorage?.getSecret === "function";
      if (hasKeychain && isValidDiscordWebhook(legacyWebhook) && !this.secret("discord-webhook")) {
        this.secret("discord-webhook", legacyWebhook);
      } else if (!hasKeychain && isValidDiscordWebhook(legacyWebhook)) {
        try {
          new OB.Notice(t("plugin.legacy_discord_webhook_in_data"), 10000);
        } catch { /* ignore in test harness */ }
      }
    }
    if (mig.meta.needsSave) await this.saveData(this.settings);
    this.ensurePomodoro();
    this.applyColors();
    lucideWatch(this, window);
    this.registerEvent(this.app.workspace.on("window-open", (w) => {
      lucideWatch(this, w.win);
      this.applyColors(w.doc);
    }));
    getHooks().soundSamplesLoader?.(this.app);

    this.states = new Map();
    this.pastDayCache = new Map();
    this.cal = new MacCalendar(this.host);
    this.gcal = new GoogleCalendar({
      get: (id) => this.secret(`google-${id}`),
      set: (id, value) => this.secret(`google-${id}`, value),
      clientId: () => String(this.settings.googleClientId || "").trim(),
      http: async (req) => {
        const r = await OB.requestUrl({ ...req, throw: false });
        let json = null;
        try { json = r.json; } catch { /* non-JSON body */ }
        return { status: r.status, json: json || {} };
      },
      open: (url) => this.host.openExternalUrl(url),
    }, this.host);

    this.core = {
      parseJournal,
      parseDuration,
      parseProgress,
      stripProgress,
      stripDuration,
      applyWork,
      workKey,
      schedule,
      fill,
      normalize,
    };
    this.clientBridge = {
      schemaVersion: CLIENT_BRIDGE_SCHEMA_VERSION,
      dataDir: () => this.widgetDir(),
      cacheDir: () => this.localCacheDir(),
      snapshot: (opts = {}) => this.buildClientSnapshot({ writeIds: false, includeLive: true, ...opts }),
      applyCommand: (cmd) => this.widgetApply(cmd),
    };
    this.api = createNautilusSpiralApi(this, { schemaVersion: SETTINGS_SCHEMA_VERSION });

    this.saveSoon = OB.debounce(() => this.saveData(this.settings), 1000, true);
    this.journalDetect();
    this.refresh = OB.debounce(() => {
      if (this.dragging || this._unloaded) return;
      this.views().forEach((v) => v.render());
      for (const embed of this.spiralEmbeds || []) embed.render();
    }, 300, true);
    this.pruneLogs();
    this.aiStorePath = `${this.manifest.dir}/ai-usage.json`;
    this.gameLogPath = `${this.manifest.dir}/game-log.json`;
    this.registerInterval(window.setInterval(() => this.pollGames(), 60 * 1000));

    this.registerView(VIEW_TYPE, (leaf) => new SpiralView(leaf, this));
    this.registerView(REVIEW_VIEW_TYPE, (leaf) => new SpiralReviewView(leaf, this));
    this.registerSpiralEmbeds();
    this.addRibbonIcon("orbit", t("ai.nautilus_spiral"), () => this.activate());

    const formatCmdName = getHooks().commandNameFormatter || ((s) => s);
    for (const a of this.actions()) {
      const cmd = { id: a.id, name: formatCmdName(a.name) };
      if (a.editor) cmd.editorCallback = (editor, view) => a.run(editor, view);
      else if (a.when) cmd.checkCallback = (check) => { if (!a.when()) return false; if (!check) a.run(); return true; };
      else cmd.callback = () => a.run();
      this.addCommand(cmd);
    }

    this.registerInterval(window.setInterval(
      () => this.checkStale().catch((e) => console.error("[螺旋日程] 检查 DOING 失败", e)),
      60 * 1000,
    ));

    this.registerObsidianProtocolHandler("nautilus-open", async (p) => {
      const f = this.app.vault.getAbstractFileByPath(p.note || "");
      if (!isVaultFile(f)) return;
      const text = p.text ? await this.app.vault.cachedRead(f) : "";
      const W = (x) => String(x).toWellFormed();
      const same = (x) => (p.kind === "doing" ? workKey(W(x.label)) === workKey(p.text) : W(x.label) === p.text);
      const byId = p.id && text ? splitLines(text).findIndex((l) => new RegExp(`\\s\\^${p.id.replace(/[^\w-]/g, "")}\\s*$`).test(l)) : -1;
      if (byId >= 0) return this.openLine(f, byId);
      const list = !text
        ? []
        : p.kind === "plan"
          ? ganttOf(text)
          : p.kind === "todo"
            ? openTasks(text)
            : p.kind === "doing"
              ? parseJournal(text, this.settings).filter((i) => i.kind === "task")
              : mainOf(text).tasks;
      const hit = list.find((x) => same(x) && (p.line == null || x.line === +p.line)) || list.find(same);
      this.openLine(f, hit ? hit.line : 0);
    });

    this.setupWidgetInbox();
    this.settingTab = new SpiralSettings(this.app, this);
    this.addSettingTab(this.settingTab);
    this.setupStatusBar();
    this.registerEvent(this.app.workspace.on("shared:journal-policy-changed", (payload) => {
      if (payload && payload.from !== "nautilus-spiral" && payload.policy) {
        this.applySharedJournalPolicy(payload.policy, { from: payload.from });
      }
    }));

    this.registerEvent(this.app.workspace.on("file-open", (f) => {
      if (!isVaultFile(f) || !inJournalDir(f.path, this.settings.folder)) return;
      const d = OB.moment(this.journalKey(f), this.settings.format, true);
      if (!d.isValid()) return;
      const offset = d.startOf("day").diff(this.today(), "days");
      for (const v of this.views()) if (v.offset !== offset) v.go(offset);
    }));

    this._unloaded = false;
    this.registerEvent(this.app.vault.on("modify", (f) => this.onFileChange(f)));
    this.kw = new Map();
    this.registerEvent(this.app.vault.on("modify", (f) => this.onAnyModify(f)));
    this.registerEditorExtension(this.kwLiveExtension());
    this.registerEditorExtension(this.priorityAutoExtension());
    this.registerEditorExtension(this.priorityBadgeExtension());
    this.registerEditorExtension(this.mainSliderExtension());
    this.registerPriorityPostProcessor();
    this.registerEvent(this.app.workspace.on("file-open", (f) => this.kwBaseline(f)));
    this.app.workspace.onLayoutReady(() => {
      this.app.workspace.iterateAllLeaves((l) => { if (l.view?.file) this.kwBaseline(l.view.file); });
    });
    this.registerEvent(this.app.vault.on("create", (f) => this.onFileChange(f)));
    this.registerEvent(this.app.workspace.on("agent-deck:sessions-changed", () => this.refresh()));

    const scheduleMinuteRefresh = () => {
      if (this._unloaded) return;
      this._minuteTimer = window.setTimeout(() => {
        if (this._unloaded) return;
        this.refresh();
        scheduleMinuteRefresh();
      }, msToNextMinute());
    };
    scheduleMinuteRefresh();
    this.registerInterval(window.setInterval(() => this.tickPomodoro(), 5 * 1000));

    this.app.workspace.onLayoutReady(async () => {
      this.journalDetect();
      this.getJournalPolicy();
      this.tickPomodoro();
      const f = this.app.vault.getAbstractFileByPath(this.journalPath(this.today()));
      if (isVaultFile(f)) this.observe(f, await this.app.vault.read(f), false);
      const firstOpen = !this.settings.autoOpened;
      if (firstOpen) {
        this.settings.autoOpened = true;
        this.saveSoon();
        await this.activate(true, true);
      }
      this._startupTimer = window.setTimeout(async () => {
        this._startupTimer = null;
        if (this._unloaded) return;
        try {
          const needGuide = this.shouldAutoOpenWelcomeGuide();
          const todayFile = this.app.vault.getAbstractFileByPath(this.journalPath(this.today()));
          const canOpenTodaySilently = isVaultFile(todayFile) || this.getJournalPolicy().configured;
          if (this.settings.openTodayOnStartup && (!needGuide || canOpenTodaySilently)) {
            await this.openToday(true);
          }
          if (needGuide) await this.maybeOpenWelcomeGuide();
          if (firstOpen || this.settings.revealOnStartup) await this.activate(false, true);
        } catch (e) { console.error("[螺旋日程] 启动页失败", e); }
      }, 600);
      if (!hostManagesPluginUpdates(this.app)) {
        this._updateCheckTimer = window.setTimeout(() => {
          this._updateCheckTimer = null;
          if (!this._unloaded) this.checkForUpdates({ manual: false }).catch(() => {});
        }, 12000);
      }
    });
  }

  // ---- Companion Client Summaries ----

  async capacityText() {
    const cfg = this.settings;
    const date = this.today();
    const dayKey = date.format(cfg.format);
    const file = this.app.vault.getAbstractFileByPath(this.journalPath(date));
    if (!isVaultFile(file)) return t("modals.no_daily_note_for_today_tpl", { v0: dayKey });
    const items = parseJournal(await this.app.vault.read(file), cfg);
    this.withCalendar(items, date);
    const nowM = OB.moment();
    const now = normalize(nowM.hours() * 60 + nowM.minutes(), cfg);
    const bounds = (cfg.dayBounds || {})[dayKey] || {};
    applyWork(items, cfg, dayKey, now, 0, bounds);
    const plan = schedule(items, cfg, now, 0, bounds);
    const C = capacity(items, plan, cfg, now, 0, bounds);
    const lines = [
      `${C.tone === "warning" ? "⚠️ " : ""}${capSummary(C)}`,
      t("plugin.schedulable_events_tpl", {
        v0: dur(C.available),
        v1: dur(C.totalAvailable),
        v2: dur(C.fixed),
        v3: dur(C.totalFixed),
      }),
    ];
    const next = plan.queue.filter((tk) => tk.segments.length > tk.workedN).sort((a, b) => a.segments[a.workedN][0] - b.segments[b.workedN][0]).slice(0, 5);
    if (next.length) {
      lines.push(
        "",
        t("plugin.up_next"),
        ...next.map((tk) => t("plugin.msg_tpl", {
          v0: tk.doing ? t("spiral.doing") : clock(tk.segments[tk.workedN][0]),
          v1: tk.label,
          v2: tk.remaining < tk.dur - 1 ? t("spiral.left_tpl", { v0: dur(tk.remaining) }) : dur(tk.dur),
        })),
      );
    }
    const over = plan.queue.filter((tk) => tk.overflow);
    if (over.length) lines.push("", t("plugin.won_t_fit"), ...over.map((tk) => `· ${tk.label}`));
    if (plan.suspended.length) lines.push("", t("plugin.on_hold") + plan.suspended.map((tk) => tk.label).join(t("modals.list_sep")));
    const tail = await this.dayTail(dayKey, items);
    if (tail.length) lines.push("", ...tail);
    return lines.join("\n");
  }

  async telegramReport(title = t("ai.nautilus_spiral")) {
    const cfg = this.settings;
    const date = this.today();
    const dayKey = date.format(cfg.format);
    const H = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const nowM = OB.moment();
    const weekdayNames = "日一二三四五六";
    const head = t("plugin.b_b_tpl", {
      v0: H(title),
      v1: date.format(t("plugin.tg_date_fmt")),
      v2: weekdayNames[date.day()],
      v3: nowM.format("HH:mm"),
    });
    const file = this.app.vault.getAbstractFileByPath(this.journalPath(date));
    if (!isVaultFile(file)) return t("plugin.no_daily_note_for_today_tpl", { v0: head });
    const items = parseJournal(await this.app.vault.read(file), cfg);
    this.withCalendar(items, date);
    const now = normalize(nowM.hours() * 60 + nowM.minutes(), cfg);
    const bounds = (cfg.dayBounds || {})[dayKey] || {};
    applyWork(items, cfg, dayKey, now, 0, bounds);
    const plan = schedule(items, cfg, now, 0, bounds);
    const S = bounds.start ?? cfg.dayStart * 60;
    const E = bounds.end ?? cfg.dayEnd * 60;

    const bar = (p, n = 10) => { const k = Math.round(Math.max(0, Math.min(1, p)) * n); return "▓".repeat(k) + "░".repeat(n - k); };
    const pct = (p) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
    const clockIcon = (tm) => {
      const norm = ((tm % 1440) + 1440) % 1440;
      const h = Math.floor(norm / 60) % 12 || 12;
      return String.fromCodePoint((norm % 60 >= 30 ? 0x1f55c : 0x1f550) + h - 1);
    };
    const L = (tk, n = 36) => {
      let s = tk.label.replace(/\s*←\s*\[*(\d{4})_(\d{2})_(\d{2})\]*/, " ↩ $2-$3")
        .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
      if ([...s].length > n) s = [...s].slice(0, n).join("") + "…";
      return (tk.prio ? "‼️ " : "") + H(s);
    };
    const spent = (tk) => (tk.spentToday || 0) + (tk.spentBefore || 0);

    const lines = [head, "━━━━━━━━━━━━━━━"];
    const goneFrac = (now - S) / (E - S);
    lines.push(t("plugin.of_today_gone_tpl", {
      v0: clock(S),
      v1: E >= 1440 ? t("modals.next_day_space") : "",
      v2: clock(E),
      v3: bar(goneFrac),
      v4: pct(goneFrac),
    }));
    const C = capacity(items, plan, cfg, now, 0, bounds);
    lines.push(
      t("plugin.schedulable_b_b_planned_b_tpl", { v0: dur(C.available), v1: dur(C.demand) })
      + t("plugin.b_b_free_tpl", {
        v0: C.status.key === "overload" ? "🔴" : C.status.key === "fragmented" ? "🟠" : "🟢",
        v1: C.status.label,
        v2: dur(C.status.value),
        v3: C.left,
      }),
    );
    const tasks = items.filter((i) => i.kind === "task" && !i.container);
    const done = tasks.filter((i) => i.state === "done");
    const openN = tasks.filter((i) => i.state === "open").length;
    const doneFrac = done.length / (done.length + openN || 1);
    lines.push(t("plugin.done_b_b_open_b_tpl", {
      v0: done.length,
      v1: openN,
      v2: bar(doneFrac),
      v3: pct(doneFrac),
    }));

    const doing = plan.queue.filter((tk) => tk.doing);
    if (doing.length) {
      lines.push("", t("plugin.b_doing_b"));
      for (const tk of doing) {
        const p = tk.progress != null ? tk.progress : spent(tk) / (spent(tk) + tk.remaining || 1);
        lines.push(
          `⭐ <b>${L(tk)}</b>`,
          t("plugin.left_tpl", {
            v0: bar(p, 8),
            v1: spent(tk) >= 1 ? t("plugin.tg_done_part_tpl", { v0: dur(spent(tk)) }) : "",
            v2: dur(tk.remaining),
          }),
        );
      }
    }
    const paused = tasks.filter((tk) => tk.state === "open" && tk.paused);
    if (paused.length) {
      lines.push(t("plugin.paused_tpl", { v0: paused.map((tk) => L(tk, 16)).join(t("modals.list_sep")) }));
    }

    const next = plan.queue.filter((tk) => !tk.doing && tk.segments.length > tk.workedN)
      .sort((a, c) => a.segments[a.workedN][0] - c.segments[c.workedN][0]).slice(0, 5);
    if (next.length) {
      lines.push("", t("plugin.b_up_next_b"));
      for (const tk of next) {
        const at = tk.segments[tk.workedN][0];
        const rightDur = tk.remaining < tk.dur - 1 ? t("spiral.left_tpl", { v0: dur(tk.remaining) }) : dur(tk.dur);
        lines.push(`${clockIcon(at)} <code>${clock(at)}</code> ${L(tk)} · ${rightDur}`);
      }
    }
    const events = items.filter((i) => i.kind === "event" && i.state !== "done" && !i.pinned && i.end > now)
      .sort((a, c) => a.start - c.start).slice(0, 4);
    if (events.length) {
      lines.push("", t("plugin.b_fixed_events_b"));
      for (const ev of events) lines.push(`${ev.start <= now ? "🔴" : "🔔"} <code>${clockRange(ev.start, ev.end)}</code> ${L(ev)}`);
    }
    const over = plan.queue.filter((tk) => tk.overflow);
    if (over.length) {
      lines.push("", t("plugin.b_won_t_fit_b_tpl", { v0: over.length }));
      lines.push(...over.slice(0, 5).map((tk) => `▫️ ${L(tk)}`));
      if (over.length > 5) lines.push(t("plugin.and_more_tpl", { v0: over.length - 5 }));
    }
    if (plan.suspended.length) {
      lines.push("", t("plugin.parked_tpl", {
        v0: plan.suspended.length,
        v1: plan.suspended.slice(0, 4).map((tk) => L(tk, 14)).join(t("modals.list_sep")),
        v2: plan.suspended.length > 4 ? "…" : "",
      }));
    }
    const recent = done.filter((tk) => tk.stamp != null).sort((a, c) => c.stamp - a.stamp).slice(0, 3);
    if (recent.length) {
      lines.push("", t("plugin.just_finished_tpl", { v0: recent.map((tk) => L(tk, 16)).join(t("modals.list_sep")) }));
    }
    const tail = (await this.dayTail(dayKey, items)).slice(1);
    if (tail.length) lines.push("", ...tail.map(H));
    lines.push("", t("plugin.i_send_now_anytime_to"));
    return lines.join("\n");
  }

  async spiralPng(offset = 0, px = 1080) {
    const hostEl = document.body.createDiv({ cls: "naut-snap" });
    hostEl.setAttr("style", "position:fixed;left:-10000px;top:0;width:420px;pointer-events:none;");
    hostEl.createDiv();
    hostEl.createDiv({ cls: "naut-root" });
    try {
      const v = Object.create(SpiralView.prototype);
      Object.assign(v, { app: this.app, plugin: this, offset, containerEl: hostEl });
      await v.render();
      const svg = hostEl.querySelector("svg.naut-svg");
      if (!svg) return null;
      const props = ["fill", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-dasharray", "opacity", "font-size", "font-weight", "font-family", "text-anchor", "dominant-baseline"];
      for (const el of [svg, ...svg.querySelectorAll("*")]) {
        if (el.tagName === "title") continue;
        const cs = getComputedStyle(el);
        el.setAttribute("style", props.map((k) => `${k}:${cs.getPropertyValue(k)}`).join(";"));
      }
      svg.querySelectorAll("title").forEach((el) => el.remove());
      const bg = getComputedStyle(hostEl.children[1]).getPropertyValue("--background-primary").trim() || "#fff";
      svg.setAttribute("width", px);
      svg.setAttribute("height", px);
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      const img = new Image();
      await new Promise((ok, bad) => {
        img.onload = ok;
        img.onerror = () => bad(new Error(t("plugin.could_not_draw_the_spiral")));
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      });
      const pad = Math.round(px * 0.04);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = px + pad * 2;
      const g = canvas.getContext("2d");
      g.fillStyle = bg;
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, pad, pad, px, px);
      const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      hostEl.remove();
    }
  }

  async tgSendWithSpiral(token, chatId, text, { html = true } = {}) {
    const api = (m) => `https://api.telegram.org/bot${token}/${m}`;
    const plain = html ? text.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : text;
    const fits = [...plain].length <= 1000;
    let sentPhoto = false;
    try {
      const png = await this.spiralPng(0);
      if (png) {
        const boundary = "----naut" + Date.now().toString(16);
        const enc = new TextEncoder();
        const field = (k, v) => enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
        const parts = [field("chat_id", chatId)];
        if (fits && text) {
          parts.push(field("caption", text));
          if (html) parts.push(field("parse_mode", "HTML"));
        }
        parts.push(
          enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="spiral.png"\r\nContent-Type: image/png\r\n\r\n`),
          png,
          enc.encode(`\r\n--${boundary}--\r\n`),
        );
        const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0;
        for (const p of parts) { body.set(p, o); o += p.length; }
        await OB.requestUrl({
          url: api("sendPhoto"),
          method: "POST",
          contentType: `multipart/form-data; boundary=${boundary}`,
          body: body.buffer,
        });
        sentPhoto = true;
        if (fits) return true;
      }
    } catch (e) {
      console.error("[nautilus-spiral] 螺旋图发不出去，只发文字", e);
    }
    if (!text) return sentPhoto;
    await OB.requestUrl({
      url: api("sendMessage"),
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ chat_id: chatId, text, ...(html ? { parse_mode: "HTML" } : {}) }),
    });
    return true;
  }

  async dayTail(dayKey, items) {
    const out = [];
    const done = items.filter((i) => i.kind === "task" && i.state === "done").length;
    const open = items.filter((i) => i.kind === "task" && i.state === "open" && !i.container).length;
    out.push(t("plugin.done_unfinished_tpl", { v0: done, v1: open }));
    const mf = this.settings.showMain !== false
      && this.app.vault.getAbstractFileByPath(this.journalPath(OB.moment(dayKey, this.settings.format)));
    if (isVaultFile(mf)) {
      const M = mainOf(await this.app.vault.cachedRead(mf));
      const left = M.tasks.filter((tk) => tk.state !== "done");
      if (M.total) {
        const suffix = left.length
          ? t("plugin.tg_unfinished_part_tpl", { v0: left.map((tk) => tk.label).join(t("modals.list_sep")) })
          : t("plugin.tg_all_done_part");
        out.push(t("plugin.mainline_tpl", {
          v0: M.done,
          v1: M.total,
          v2: Math.round((M.done / M.total) * 100),
          v3: suffix,
        }));
      }
    }
    if (this.settings.showDayReview !== false) {
      const isToday = dayKey === this.today().format(this.settings.format);
      if (items.some((i) => i.kind === "task" && i.worked === undefined)) {
        const m = OB.moment();
        applyWork(items, this.settings, dayKey, normalize(m.hours() * 60 + m.minutes(), this.settings), isToday ? 0 : -1, (this.settings.dayBounds || {})[dayKey] || {});
      }
      const s = dayReview(items, this.settings, { live: isToday, auto: this.autoKeys(dayKey) }).summary;
      if (s.comparedCount) {
        out.push(t("plugin.compared_estimated_actual_off_by_tpl", {
          v0: s.comparedCount,
          v1: dur(s.plannedMinutes),
          v2: dur(s.actualMinutes),
          v3: signed(s.varianceMinutes),
        }));
      }
    }
    const ai = this.settings.showAi !== false && aiPick((await this.aiUsage()).days[dayKey], this.settings);
    if (ai) {
      out.push(t("plugin.agents_agent_hours_output_tok_tpl", {
        v0: dur(ai.wall),
        v1: dur(ai.agent),
        v2: fmtTok(ai.out),
      }));
    }
    const games = Boolean(this.settings.trackGames) && (await this.gameLog()).days[dayKey];
    if (games && games.length) out.push(t("plugin.game_tpl", { v0: dur(unionMin(games)) }));
    return out;
  }

  async markDay(kind, ms = Date.now()) {
    const cfg = this.settings;
    const S = cfg.dayStart * 60;
    const d = new Date(ms);
    if (kind === "wake") {
      const dayKey = fmtDate(d, cfg.format);
      const wakeMin = Math.max(0, Math.round((d.getHours() * 60 + d.getMinutes()) / 5) * 5);
      await this.setBounds(dayKey, "start", wakeMin);
      const pe = ((cfg.dayBounds || {})[fmtDate(new Date(ms - 864e5), cfg.format)] || {}).end;
      const slept = pe != null ? d.getHours() * 60 + d.getMinutes() + 1440 - pe : null;
      const sleepLine = slept != null && slept >= 60 && slept <= 20 * 60
        ? t("plugin.slept_up_of_sleep_tpl", {
          v0: clock(pe),
          v1: clock(d.getHours() * 60 + d.getMinutes()),
          v2: dur(slept),
          v3: slept < 6 * 60 ? t("plugin.sleep_short") : slept >= 8 * 60 ? t("plugin.sleep_good") : "",
        })
        : "";
      return t("plugin.started_at_tpl", { v0: clock(wakeMin), v1: sleepLine }) + (await this.capacityText());
    }
    const { key: dayKey, t: raw } = aiDay(ms, cfg);
    const work = (cfg.workLog || {})[dayKey] || {};
    for (const segs of Object.values(work)) for (const seg of segs) if (seg[1] == null) seg[1] = Math.max(seg[0], Math.round(raw));
    const startBound = ((cfg.dayBounds || {})[dayKey] || {}).start ?? S;
    const endMin = Math.min(36 * 60, Math.max(startBound + 30, Math.round(raw / 5) * 5));
    await this.setBounds(dayKey, "end", endMin);
    const file = this.app.vault.getAbstractFileByPath(joinFolder(cfg.folder, `${dayKey}.md`));
    const items = isVaultFile(file) ? parseJournal(await this.app.vault.read(file), cfg) : [];
    const b = cfg.dayBounds[dayKey] || {};
    return [
      t("plugin.done_for_the_day_at_tpl", { v0: clockDay(endMin), v1: clockDay(b.start ?? S), v2: clockDay(endMin) }),
      ...(await this.dayTail(dayKey, items)),
    ].join("\n");
  }

  // ---- Actions & Quick Panel ----

  actions() {
    const list = [
      { id: "quick-panel", name: t("plugin.quick_panel_every_nautilus_spiral"), run: () => new QuickPanel(this.app, this).open(), hidden: true },
      { id: "status", name: t("plugin.status_now_doing_capacity_up"), run: () => this.showStatus() },
      { id: "doing-ai", name: t("plugin.agent_sessions_for_what_you"), run: () => this.showDoingAi() },
      ...(getHooks().getExtraActions?.(this) || []),
      { id: "review", name: t("plugin.estimate_vs_actual_review"), run: () => this.showReview() },
      { id: "open", name: t("plugin.open_nautilus_spiral"), run: () => this.activate() },
      { id: "open-guide", name: t("plugin.open_nautilus_spiral_guide_example"), run: () => this.openWelcomeGuide() },
      ...(!hostManagesPluginUpdates(this.app) ? [
        { id: "check-update", name: t("plugin.check_for_updates"), run: () => this.checkForUpdates({ manual: true }) },
      ] : []),
      {
        id: "insert-spiral-embed",
        name: t("plugin.insert_spiral_chart_into_daily"),
        editor: true,
        run: (editor, view) => {
          if (!this.spiralEmbedDate(view?.file)) {
            new OB.Notice(t("plugin.open_a_daily_note_first"));
            return;
          }
          const line = editor.getCursor().line;
          editor.replaceRange("\n\n```nautilus-spiral\n```\n", { line, ch: editor.getLine(line).length });
        },
      },
      {
        id: "debug-spiral-labels",
        name: t("plugin.toggle_spiral_label_bounds"),
        hidden: true,
        run: () => {
          this.debugSpiralLabels = !this.debugSpiralLabels;
          this.views().forEach((v) => v.render({ force: true }));
        },
      },
      { id: "day-bounds", name: t("plugin.set_today_s_start_end"), run: () => new BoundsModal(this.app, this, this.today()).open() },
      { id: "open-today", name: t("plugin.open_today_s_daily_note"), run: () => this.openToday() },
      { id: "pomodoro-start", name: t("plugin.start_pomodoro_reserve_an_upcoming"), when: () => !this.settings.pomodoro?.active, run: () => this.startPomodoro() },
      { id: "pomodoro-stop", name: t("plugin.stop_current_pomodoro"), when: () => !!this.settings.pomodoro?.active, run: () => this.stopPomodoro(false, { ask: true }) },
      { id: "pomodoro-cursor", name: t("plugin.start_pomodoro_on_task_at"), editor: true, run: (editor, view) => this.startPomodoroAtCursor(editor, view) },
      {
        id: "calendar-refresh",
        name: t("plugin.reload_calendars_macos_calendar_google"),
        run: () => {
          this.cal?.cache?.clear?.();
          this.pastDayCache?.clear();
          if (this.gcal) this.gcal.cals = null;
          this.views().forEach((v) => v.render({ force: true }));
          for (const embed of this.spiralEmbeds || []) embed.render();
        },
      },
    ];
    return list;
  }

  hotkeyText(id) {
    const hm = this.app?.hotkeyManager;
    const full = `${this.manifest.id}:${id}`;
    const k = (hm?.customKeys?.[full] || hm?.getDefaultHotkeys?.(full) || [])[0];
    if (!k) return "";
    const mod = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘", Meta: "⌘" };
    const order = ["Ctrl", "Alt", "Shift", "Mod", "Meta"];
    return [...k.modifiers].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => mod[m] || m).join("") + ({ Enter: "↵", " ": "Space" }[k.key] || k.key.toUpperCase());
  }

  async showStatus() {
    new StatusModal(this.app, this, await this.statusData()).open();
  }

  async statusData() { return buildDayReviewStatusData(this); }
  async showDoingAi() { return showDoingAiModal(this); }

  async openReviewView({ mode = "week", offset = 0 } = {}) {
    if (!this.app?.workspace) return null;
    const leaves = this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE);
    const leaf = leaves[0] || this.app.workspace.getLeaf("tab");
    if (!leaf) return null;
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true });
    if (leaf.view instanceof SpiralReviewView) {
      leaf.view.mode = mode;
      leaf.view.offset = offset;
      await leaf.view.render();
    }
    this.app.workspace.revealLeaf(leaf);
    return leaf;
  }

  async showReview(mode = "week", offset = 0) {
    return this.openReviewView({ mode, offset });
  }

  reviewData() {
    if (!this._review || Date.now() - this._review.at > 600e3) {
      if (!this._reviewBusy) {
        this._reviewBusy = true;
        this.computeReview(this.settings.reviewDays || 30)
          .then((data) => {
            const changed = JSON.stringify(data) !== JSON.stringify(this._review?.data);
            this._review = { at: Date.now(), data };
            if (changed) this.refresh();
          })
          .catch((e) => console.error("[螺旋日程] 预估复盘失败", e))
          .finally(() => { this._reviewBusy = false; });
      }
    }
    return this._review?.data || null;
  }

  async computeReview(days) { return computeEstimatedVsActualReview(this, days); }
  async computePeriodReview(mode = "week", offset = 0) { return computePeriodReviewDashboard(this, mode, offset); }

  // ---- Secrets & Keychain ----

  secret(id, value) {
    const key = `nautilus-spiral-${id}`;
    const store = this.app?.secretStorage;
    if (store && typeof store.getSecret === "function") {
      if (value === undefined) return store.getSecret(key) || "";
      if (value) store.setSecret(key, value);
      else if (typeof store.deleteSecret === "function") store.deleteSecret(key);
      else store.setSecret(key, "");
      return value;
    }
    if (id === "discord-webhook") return "";
    const bag = (this.settings.secrets ||= {});
    if (value === undefined) return bag[key] || "";
    if (value) bag[key] = value;
    else delete bag[key];
    this.saveSoon();
    return value;
  }

  // ---- Calendars & Journal Pipeline ----

  useMacCal() { return !!this.settings.calendar && this.host.isMacDesktop(); }
  useGoogleCal() { return !!this.settings.googleCal && Boolean(this.gcal?.connected?.()); }

  calendarFor(date) {
    if (!this.useMacCal() && !this.useGoogleCal()) return null;
    const key = date.format("YYYY-MM-DD");
    const c = this.cal.cache.get(key);
    const past = isPastDate(date, this.today());
    const stale = !c || (!past && Date.now() - c.at > 120000) || (past && !!c.error && Date.now() - c.at > 120000);
    if (stale) this.loadCalendar(date.clone(), key);
    return c || null;
  }

  async loadCalendar(date, key) {
    if (this.cal.busy.has(key)) return;
    this.cal.busy.add(key);
    const prev = this.cal.cache.get(key);
    let next;
    try {
      const cfg = this.settings;
      const mid = date.clone().startOf("day").valueOf();
      const skip = new Set(splitList(cfg.calendarSkip));
      const items = [], allDay = [], seen = new Set();
      const from = mid + cfg.dayStart * 60e3 * 60;
      const to = mid + cfg.dayEnd * 60e3 * 60;
      const raw = [], errors = [];
      if (this.useMacCal()) {
        try { raw.push(...await this.cal.call([from, to])); } catch (e) { errors.push(String(e.message || e)); }
      }
      if (this.useGoogleCal()) {
        try { raw.push(...await this.gcal.events(from, to, skip)); } catch (e) { errors.push(String(e.message || e)); }
      }
      for (const e of raw) {
        if (skip.has(e.calendar)) continue;
        const sig = `${e.title}|${e.allDay ? "" : e.start + "-" + e.end}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        if (e.allDay) { if (e.start < mid + 864e5 && e.end > mid) allDay.push(e); continue; }
        const start = Math.round((e.start - mid) / 60e3);
        const end = Math.round((e.end - mid) / 60e3);
        if (end <= start) continue;
        items.push({ kind: "event", state: "none", label: e.title || t("plugin.untitled"), start, end, line: -1, indent: 0, prio: false, cal: e });
      }
      next = { at: Date.now(), items, allDay, ...(errors.length ? { error: errors.join(t("plugin.msg")) } : {}) };
    } catch (e) {
      console.error("[螺旋日程] 读取日历失败", e);
      next = { at: Date.now(), items: [], allDay: [], error: String(e.message || e) };
    } finally {
      this.cal.busy.delete(key);
    }
    this.cal.cache.set(key, next);
    const sig = (c) => c && JSON.stringify([c.items.map((i) => [i.label, i.start, i.end, i.cal?.color]), c.allDay.map((e) => e.title), c.error]);
    if (sig(prev) !== sig(next)) this.refresh();
  }

  withCalendar(items, date) {
    const c = this.calendarFor(date);
    if (!c) return null;
    for (const e of c.items) {
      const dup = items.some((i) => i.kind === "event" && Math.abs(i.start - e.start) <= 5 && (i.label.includes(e.label) || e.label.includes(i.label)));
      if (!dup) items.push({ ...e });
    }
    return c;
  }

  parsedSpiralJournal(path, content, cfg = this.settings) {
    const cache = (this.spiralJournalCache ||= new Map());
    const sig = JSON.stringify([cfg.dayStart, cfg.dayEnd, cfg.dayCutoff, cfg.defaultDur, cfg.priorityMarkers, cfg.showMain !== false]);
    const entry = cache.get(path);
    if (entry?.content === content && entry.sig === sig) return entry;
    const items = parseJournal(content, cfg);
    const M = mainOf(cfg.showMain !== false ? content : "");
    markMain(items, M);
    const parsed = { content, sig, items, M };
    cache.delete(path);
    cache.set(path, parsed);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return parsed;
  }

  prepareSpiralDay(file, date, { content, mirrorMap, dayKey, realNow, realRel, now, dayRel, bounds, playing = false }) {
    const cfg = this.settings;
    const parsed = this.parsedSpiralJournal(file.path, content, cfg);
    const items = parsed.items.map((item) => {
      const mirror = mirrorMap.get(item.line);
      return mirror ? { ...item, mirror } : { ...item };
    });
    const cal = this.withCalendar(items, date);
    const done = cfg.doneTimes[dayKey] || {};
    const orphans = applyWork(items, cfg, dayKey, realNow, realRel, bounds);

    for (const tk of items) {
      if (tk.kind === "task" && tk.state === "done") {
        const at = tk.doneAt ?? tk.stamp ?? done[tk.label];
        const spent = tk.spentToday + tk.spentBefore;
        if (!tk.explicitDur && !tk.actual && spent >= 1) tk.dur = Math.round(spent);
        const workedEnd = tk.worked.length ? tk.worked.at(-1)[1] : null;
        const staleDoneAt = Boolean(!tk.actual && tk.worked.length && at != null && at <= tk.worked[0][0]);
        tk.doneAt = (!staleDoneAt ? at : null) ?? workedEnd ?? at ?? null;
        if (tk.actual && tk.worked.length) {
          const all = [...tk.worked, tk.actual].sort((a, b) => a[0] - b[0]);
          tk.segments = [];
          for (const [a, b] of all) {
            const last = tk.segments.at(-1);
            if (last && a <= last[1]) last[1] = Math.max(last[1], b);
            else tk.segments.push([a, b]);
          }
          tk.dur = Math.round(unionMin(tk.segments) + tk.spentBefore);
        } else {
          tk.segments = tk.actual ? [tk.actual] : tk.worked.length ? tk.worked : at != null ? [[Math.max(0, at - tk.dur), at]] : [];
        }
        if (playing) tk._fullSegments = (tk.segments || []).map(([a, b]) => [a, b]);
      } else if (playing && tk.worked) {
        tk._fullWorked = tk.worked.map(([a, b]) => [a, b]);
      }
    }
    if (playing) {
      for (const o of orphans) o._fullSegs = o.segs.map(([a, b]) => [a, b]);
      for (const tk of items) if (tk._fullWorked) {
        tk.worked = tk._fullWorked.map(([a, b]) => [a, Math.min(b, now)]).filter(([a, b]) => b > a);
        tk.spentToday = tk.worked.reduce((k, [a, b]) => k + b - a, 0);
      }
      for (const o of orphans) if (o._fullSegs) o.segs = o._fullSegs.map(([a, b]) => [a, Math.min(b, now)]).filter(([a, b]) => b > a);
    }
    const plan = schedule(items, cfg, now, dayRel, bounds);
    return { items, M: parsed.M, cal, orphans, plan };
  }

  async resolveJournalMirrors(content, sourcePath = "") {
    const lines = splitLines(content);
    const resolvedByLine = new Map();
    let inCode = false;
    const embeds = [];
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*```/.test(lines[i])) { inCode = !inCode; continue; }
      if (inCode) continue;
      const m = parseMirrorEmbed(lines[i]);
      if (m) embeds.push([i, lines[i], m]);
    }
    if (!embeds.length) return { content: String(content || ""), mirrorMap: new Map(), sig: "" };
    const deck = this.agentDeck();
    const textCache = new Map();
    for (const [idx, raw, m] of embeds) {
      let rec = null;
      if (deck && typeof deck.resolveMirrorLine === "function") {
        try { rec = await deck.resolveMirrorLine(raw, sourcePath); } catch { rec = null; }
      }
      if (!rec) {
        const dest = this.app?.metadataCache?.getFirstLinkpathDest?.(m.target, sourcePath || "");
        if (isVaultFile(dest) || dest?.path) {
          try {
            let txt = textCache.get(dest.path);
            if (txt === undefined) {
              txt = typeof this.readLiveContent === "function" ? await this.readLiveContent(dest) : await this.app.vault.cachedRead(dest);
              textCache.set(dest.path, txt);
            }
            const srcLines = splitLines(txt);
            const idRe = new RegExp(`\\^${m.blockId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
            let srcCode = false;
            const found = srcLines.findIndex((l) => {
              if (/^\s*```/.test(l)) { srcCode = !srcCode; return false; }
              return !srcCode && idRe.test(l.trimEnd());
            });
            if (found >= 0) rec = { path: dest.path, line: found, blockId: m.blockId, rawLine: srcLines[found] };
          } catch { /* unreadable mirror target */ }
        }
      }
      if (rec) resolvedByLine.set(idx, rec);
    }
    if (!resolvedByLine.size) return { content: String(content || ""), mirrorMap: new Map(), sig: "" };
    const applied = applyMirrorLines(content, resolvedByLine);
    if (!this._mirrorSources) this._mirrorSources = new Set();
    for (const mr of applied.mirrorMap.values()) {
      if (mr?.path) this._mirrorSources.add(mr.path);
    }
    const sig = [...applied.mirrorMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([ln, mr]) => `${ln}:${mr.path}:${mr.line}:${fastHash(mr.rawLine || "")}`)
      .join("|");
    return { content: applied.content, mirrorMap: applied.mirrorMap, sig };
  }

  openItem(file, item, leaf) {
    if (item.cal && item.cal.url) this.host.openExternalUrl(item.cal.url);
    else if (item.cal && this.host.isMacDesktop()) this.host.openAppleCalendarApp();
    else if (item?.mirror?.path) {
      const mf = this.app.vault.getAbstractFileByPath(item.mirror.path);
      if (isVaultFile(mf)) return this.openLine(mf, item.mirror.line, leaf);
      return this.openLine(file, item.line, leaf);
    } else return this.openLine(file, item.line, leaf);
  }

  // ---- DOING Limits & Notifications ----

  touch(key) {
    const all = (this.settings.doingTouch ||= {});
    all[key] = { sig: all[key]?.sig ?? null, at: Date.now() };
  }

  todayFile() {
    const f = this.app.vault.getAbstractFileByPath(this.journalPath(this.today()));
    return isVaultFile(f) ? f : null;
  }

  async enforce(file, content, prev) {
    const cfg = this.settings;
    if (!prev || file.path !== this.todayFile()?.path) return;
    const lines = splitLines(content);
    const auto = this.autoKeys(this.journalKey(file));
    const items = parseJournal(content, cfg);
    const doing = items.filter((i) => i.kind === "task" && i.state === "open" && i.doing && !auto.has(workKey(i.label)));
    const born = doing.filter((i) => !prev.get(i.label)?.doing && !prev.get(i.label)?.agentKw);
    if (!born.length) return;
    for (const tk of born) this.touch(workKey(tk.label));
    this.goalCheck(file, content);
    const ai = this.aiWork(lines, items, auto);
    const mine = doing.filter((tk) => !ai(tk));
    if (!(cfg.doingLimit > 0) || mine.length <= cfg.doingLimit) return;
    const work = (cfg.workLog || {})[file.basename] || {};
    const since = (tk) => (work[workKey(tk.label)] || []).find((x) => x[1] == null)?.[0] ?? tk.startedAt ?? 1e6 + tk.line;
    const victims = mine.filter((tk) => !born.includes(tk)).sort((a, b) => since(a) - since(b)).slice(0, mine.length - cfg.doingLimit);
    if (!victims.length) return;
    await this.pause(file, victims);

    const pauseHook = getHooks().autoPauseInterceptor;
    if (pauseHook) {
      const vl = victims.map((tk) => `「${tk.label}」`).join("");
      const handled = await pauseHook(
        this,
        `同时在做超过 ${cfg.doingLimit} 件，自动暂停了${vl}：换成暂停别的，还是就这样`,
        `⏸ 同时在做超过 ${cfg.doingLimit} 件`,
        `已暂停最早开始的：${vl}`,
        file,
        victims[0].line,
      );
      if (handled) return;
    }

    this.notify(
      t("plugin.more_than_tasks_in_progress_tpl", { v0: cfg.doingLimit }),
      t("plugin.paused_the_earliest_started_tpl", { v0: victims.map((tk) => tk.label).join(t("modals.list_sep")) }),
      file,
      victims[0].line,
      victims.length === 1 ? { [t("plugin.pause_a_different_one")]: () => this.openLine(file, victims[0].line) } : {},
    );
  }

  aiWork(lines, items, auto) {
    const root = (n) => { while (n > 0 && /^(\s|$)/.test(lines[n])) n--; return n; };
    const roots = new Set(items.filter((tk) => tk.kind === "task" && tk.state === "open"
      && (auto.has(workKey(tk.label)) || linkUnder(lines, tk.line) || tk.agentKw || /\((claude|codex|workbuddy|dsh|antigravity):[0-9a-f]{6,36}\)/i.test(lines[tk.line]))).map((tk) => root(tk.line)));
    return (tk) => roots.has(root(tk.line));
  }

  async pause(file, tasks) {
    const keys = tasks.map((tk) => workKey(tk.label));
    await this.editTasks(file.path, keys, toPaused);
  }

  async checkStale() {
    const cfg = this.settings;
    const file = this.todayFile();
    if (!file) return;
    const text = await this.app.vault.cachedRead(file);
    const lines = splitLines(text);
    const touch = (cfg.doingTouch ||= {});
    const now = Date.now(), seen = new Set(), stale = [];
    let changed = false;
    const auto = this.autoKeys(this.journalKey(file));
    for (const tk of parseJournal(text, cfg)) {
      if (tk.kind !== "task" || tk.state !== "open" || !tk.doing || auto.has(workKey(tk.label))) continue;
      const k = workKey(tk.label), sig = subtree(lines, tk.line);
      seen.add(k);
      if (!touch[k] || touch[k].sig !== sig) {
        touch[k] = { sig, at: touch[k] && touch[k].sig == null ? touch[k].at : now };
        changed = true;
      }
      if (cfg.staleHours > 0 && now - touch[k].at > cfg.staleHours * 3600e3) stale.push(tk);
    }
    for (const k of Object.keys(touch)) if (!seen.has(k)) { delete touch[k]; changed = true; }
    if (changed) this.saveSoon();
    if (!stale.length) return;
    await this.pause(file, stale);
    const keys = stale.map((tk) => workKey(tk.label));

    const pauseHook = getHooks().autoPauseInterceptor;
    if (pauseHook) {
      const sl = stale.map((tk) => `「${tk.label}」`).join("");
      const handled = await pauseHook(
        this,
        `${sl}超过 ${cfg.staleHours} 小时没动，自动暂停了：接着做还是搁置`,
        `⏸ 超过 ${cfg.staleHours} 小时没动`,
        `已暂停：${sl}`,
        file,
        stale[0].line,
      );
      if (handled) return;
    }

    this.notify(
      t("plugin.untouched_for_over_hours_tpl", { v0: cfg.staleHours }),
      t("plugin.paused_tpl", { v0: stale.map((tk) => tk.label).join(t("modals.list_sep")) }),
      file,
      stale[0].line,
      {
        [t("plugin.still_working_back_to_doing")]: async () => {
          for (const k of keys) this.touch(k);
          const nowStr = OB.moment().format("HH:mm");
          await this.editTasks(file.path, keys, (line) => toDoing(line, nowStr));
        },
      },
    );
  }

  async toDiscord(text) {
    const webhook = String(this.secret("discord-webhook") || "").trim();
    if (isValidDiscordWebhook(webhook)) {
      try {
        const r = await OB.requestUrl({
          url: webhook,
          method: "POST",
          contentType: "application/json",
          body: JSON.stringify({ username: t("ai.nautilus_spiral"), content: String(text || "").slice(0, 1950) }),
          throw: false,
        });
        if (r.status >= 200 && r.status < 300) return true;
        console.error("[螺旋日程] Discord Webhook 发送失败", r.status);
        return false;
      } catch (e) {
        console.error("[螺旋日程] Discord Webhook 发送失败", e);
        return false;
      }
    }
    const localFallback = getHooks().discordFallbackSender;
    if (localFallback) return localFallback(this, text);
    return false;
  }

  notify(title, body, file, line, actions = {}) {
    (this._nq ||= []).push({ title, body, file, line, actions });
    window.clearTimeout(this._nqTimer);
    this._nqTimer = window.setTimeout(() => this.flushNotify(), 4000);
  }

  flushNotify() {
    const q = this._nq || [];
    this._nq = [];
    const groups = new Map();
    for (const x of q) (groups.get(x.title) || groups.set(x.title, []).get(x.title)).push(x);
    for (const [title, list] of groups) {
      const body = [...new Set(list.map((x) => x.body))].join("\n");
      const actions = Object.assign({}, ...list.map((x) => x.actions));
      const keys = Object.keys(actions);
      const { file, line } = list[0];
      this.toDiscord(`**${title}**\n${body}`).then(async (sent) => {
        if (sent && !keys.length) return;
        const askHook = getHooks().interactiveNotifyPrompter;
        if (keys.length && askHook) {
          const r = await askHook(this, title, body, keys, 600);
          if (r && actions[r]) return actions[r]();
          if (r === "__click__" && file) {
            if (this.app?.isDesktopHost) window?.focus?.();
            else this.host.activateObsidianApp();
            this.openLine(file, line ?? 0);
            return;
          }
          if (r != null) return;
        }
        this.local(title, body, file, line, actions);
      });
    }
  }

  ding() {
    return Boolean(this.host.playSystemSound(this.settings.notifySound ?? "Pop"));
  }

  local(title, body, file, line, actions = {}) {
    const playedSound = this.ding();
    const wantSilent = playedSound || !String(this.settings.notifySound ?? "Pop").trim();
    let notified = false;
    try {
      const n = new Notification(title, { body: body.replace(/\*\*/g, ""), silent: wantSilent });
      if (file) n.onclick = () => { window.focus(); this.openLine(file, line ?? 0); };
      notified = true;
    } catch { /* Notification unavailable */ }
    const actionKeys = Object.keys(actions || {});
    if (actionKeys.length && typeof document !== "undefined" && typeof document.createDocumentFragment === "function") {
      const frag = document.createDocumentFragment();
      const wrap = frag.appendChild(document.createElement("div"));
      wrap.className = "naut-notice-actions";
      const head = wrap.appendChild(document.createElement("div"));
      head.style.fontWeight = "600";
      head.textContent = title;
      if (body) {
        const desc = wrap.appendChild(document.createElement("div"));
        desc.textContent = body.replace(/\*\*/g, "");
      }
      const row = wrap.appendChild(document.createElement("div"));
      row.style.marginTop = "6px";
      row.style.display = "flex";
      row.style.gap = "6px";
      const notice = new OB.Notice(frag, 15000);
      for (const k of actionKeys) {
        const btn = row.appendChild(document.createElement("button"));
        btn.textContent = k;
        btn.onclick = async () => { try { await actions[k](); } finally { notice.hide?.(); } };
      }
      return;
    }
    if (!notified) new OB.Notice(`${title}\n${body}`, 8000);
  }

  say(title, body, file, line) {
    this.toDiscord(`**${title}**\n${body}`).then((sent) => {
      if (!sent) this.local(title, body, file, line);
    });
  }

  // ---- Serialized Journal Read/Write ----

  async readLiveContent(file) {
    const view = this.journalView(file);
    return view ? view.editor.getValue() : this.app.vault.cachedRead(file);
  }

  async editFile(file, fn) {
    return this.journalQueue.enqueue(file, async () => {
      const view = this.journalView(file);
      if (view) {
        const ed = view.editor;
        const beforeText = ed.getValue();
        const before = splitLines(beforeText);
        const lines = [...before];
        const n = fn(lines);
        if (!n) return 0;
        if (lines.length === before.length) {
          const changes = [];
          lines.forEach((l, i) => {
            if (l !== before[i]) changes.push({ from: { line: i, ch: 0 }, to: { line: i, ch: before[i].length }, text: l });
          });
          if (changes.length) ed.transaction({ changes });
        } else {
          const ch = diffLines(beforeText, lines.join("\n"));
          if (ch) ed.transaction({ changes: [ch] });
        }
        return n;
      }
      let n = 0;
      await this.app.vault.process(file, (text) => {
        const eol = text.includes("\r\n") ? "\r\n" : "\n";
        const lines = splitLines(text);
        n = fn(lines);
        return n ? lines.join(eol) : text;
      });
      return n;
    }, { tag: "edit-file" });
  }

  async editTasks(path, keys, fn, hint) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!isVaultFile(file)) return 0;
    return this.editFile(file, (lines) => {
      const open = parseJournal(lines.join("\n"), this.settings).filter((i) => i.kind === "task" && i.state === "open");
      let n = 0;
      for (const k of keys) {
        const hits = open.filter((i) => workKey(i.label) === k).map((i) => i.line);
        const at = hits.includes(hint) ? hint : hits[0];
        if (at == null) continue;
        const next = fn(lines[at]);
        if (next !== lines[at]) { lines[at] = next; n++; }
      }
      return n;
    });
  }

  async setBounds(dayKey, kind, tm) {
    const all = (this.settings.dayBounds ||= {});
    const b = (all[dayKey] ||= {});
    if (tm == null) delete b[kind];
    else b[kind] = tm;
    if (!Object.keys(b).length) delete all[dayKey];
    await this.saveData(this.settings);
    this.refresh();
  }

  async applySchedule(next, label = "") {
    const s = this.settings;
    const cutoffChanged = Number(s.dayCutoff ?? 4) !== Number(next.dayCutoff ?? 4);
    s.dayStart = next.dayStart;
    s.dayEnd = next.dayEnd;
    s.dayCutoff = next.dayCutoff;
    this.pastDayCache?.clear();
    await this.saveData(s);
    if (cutoffChanged) this.app.workspace.trigger("nautilus-spiral:day-cutoff-changed");
    this.refresh();
    this.refreshCapacity();
    if (label) new OB.Notice(t("plugin.schedule_switched_tpl", { v0: label }));
  }

  // ---- AI Cache & Game Log ----

  async gameLog() { return readGameLogStore(this); }
  async pollGames() { return pollActiveGames(this); }
  localCacheDir() { return this.host.appCacheDir(); }
  aiCachePath() { const d = this.localCacheDir(); return d ? this.host.pathJoin(d, "ai-files-v1.json.gz") : ""; }
  aiCalendar(cfg = this.settings) { return aiCalendarSig(cfg); }
  aiBytesSig(ai) { return aiBytesSignature(ai); }
  aiCacheFields(src, dst) { return copyAiCacheFields(src, dst); }
  async loadAiCache(ai) { return loadAiFileCache(this, ai); }
  aiCachePayload(ai) { return buildAiCachePayload(ai); }
  prepAiCacheSave(ai) { return prepAiCacheSavePayload(ai); }
  saveAiCacheSync(ai) { return saveAiFileCacheSync(this, ai); }
  async saveAiCache(ai) { return saveAiFileCache(this, ai); }
  deckAiStore() {
    const snap = this.agentDeckBridge.getAiUsageSnapshot(this.settings.format);
    if (!snap) return null;
    this._deckAgentCatalog = snap.agents || {};
    return snap;
  }
  async aiUsage(opts = {}) { return getOrScanAiUsage(this, opts); }
  async scanAi() { return runAiUsageScan(this); }

  // ---- Status Bar ----

  setupStatusBar() {
    if (typeof this.addStatusBarItem !== "function") return;
    const el = (this.statusEl = this.addStatusBarItem());
    el.addClass("naut-status", "mod-clickable");
    el.setAttr("aria-label", t("plugin.click_open_nautilus_spiral_click"));
    el.setAttr("data-tooltip-position", "top");
    el.addEventListener("click", (ev) => this.statusClick(ev).catch((e) => console.error("[螺旋日程] 状态栏", e)));
    this.registerInterval(window.setInterval(() => this.tickStatus(), 1000));
    this.registerInterval(window.setInterval(() => this.refreshCapacity(), 60 * 1000));
    this.app.workspace.onLayoutReady(() => {
      this.refreshCapacity({ deferWidget: true });
      this._widgetBootT = window.setTimeout(() => {
        this._widgetBootT = null;
        this.widgetTick().catch((e) => console.error("[螺旋日程] 小组件", e));
      }, 1500);
    });
  }

  tickStatus() {
    const el = this.statusEl, cfg = this.settings;
    if (!el) return;
    el.toggle(cfg.statusBar !== false);
    if (cfg.statusBar === false) return;
    const dayKey = this.today().format(cfg.format);
    const base = OB.moment(dayKey, cfg.format).valueOf();
    const over = (ms, min) => min > 0 && ms >= min * 60e3;
    const cut = (s) => ([...s].length > 16 ? [...s].slice(0, 16).join("") + "…" : s);
    const open = Object.entries((cfg.workLog || {})[dayKey] || {})
      .map(([k, segs]) => [k, (segs.find((s) => s[1] == null) || [])[0]])
      .filter(([, a]) => a != null)
      .sort((x, y) => y[1] - x[1]);
    let text, overdue = false, forgotten = false, warning = false;
    this._statusKey = open.length ? open[0][0] : null;
    if (open.length) {
      const ms = Date.now() - (base + open[0][1] * 60e3);
      overdue = over(ms, cfg.pomoMinutes ?? 45);
      forgotten = over(ms, cfg.forgottenMinutes ?? 120);
      const name = open[0][0].replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1");
      text = `${forgotten ? t("plugin.check_the_timer") : "▶ "}${elapsedText(ms)} · ${cut(name)}${open.length > 1 ? t("plugin.tasks_tpl", { v0: open.length }) : ""}`;
    } else {
      text = this._capText ? `🌀 ${this._capText}` : "🌀";
      warning = !!this._capWarn;
    }
    const M = cfg.showMain !== false ? this._main : null;
    if (M && M.total) {
      const nx = mainNext(M);
      if (!open.length && nx) {
        text = `🎯 ${M.done}/${M.total} · ${nx.state === "doing" ? t("modals.doing") : t("spiral.next")} ${cut(nx.label)}`;
        warning = false;
      } else {
        text += ` · 🎯${M.done}/${M.total}`;
      }
    }
    if (this._statusText !== text) { this._statusText = text; el.setText(text); }
    el.toggleClass("is-overdue", overdue);
    el.toggleClass("is-forgotten", forgotten);
    el.toggleClass("is-warning", warning);
  }

  async refreshCapacity(opts = {}) {
    try { this.journalDetect(); await this.ensureToday(); } catch (e) { console.error("[螺旋日程] 日记位置", e); }
    try { await this.mainTick(); } catch (e) { console.error("[螺旋日程] 主线", e); }
    if (!opts.deferWidget) {
      try { await this.widgetTick(); } catch (e) { console.error("[螺旋日程] 小组件", e); }
    }
    try {
      const cfg = this.settings;
      const file = this.todayFile();
      if (!file || cfg.statusBar === false) { this._capText = ""; this._capWarn = false; return; }
      const dayKey = file.basename;
      const items = parseJournal(await this.readLiveContent(file), cfg);
      this.withCalendar(items, this.today());
      const m = OB.moment();
      const now = normalize(m.hours() * 60 + m.minutes(), cfg);
      const bounds = (cfg.dayBounds || {})[dayKey] || {};
      applyWork(items, cfg, dayKey, now, 0, bounds);
      const C = capacity(items, schedule(items, cfg, now, 0, bounds), cfg, now, 0, bounds);
      this._capText = capSummary(C);
      this._capWarn = C.tone === "warning";
    } catch (e) { console.error("[螺旋日程] 状态栏容量", e); }
  }

  // ---- Mainline Tracking ----

  async mainTick() {
    const cfg = this.settings;
    if (cfg.showMain === false) { this._main = null; return; }
    const key = this.today().format(cfg.format);
    const log = (cfg.mainLog ||= {});
    if (cfg.mainClosed !== key) {
      cfg.mainClosed = key;
      try { await this.mainRecord(this.today().subtract(1, "day")); } catch (e) { console.error("[螺旋日程] 主线结算", e); }
      this.pruneLogs();
      this.saveSoon();
    }
    const file = this.todayFile();
    const content = file ? await this.app.vault.cachedRead(file) : "";
    const M = (this._main = file ? mainOf(content) : null);
    if (!M) return;
    this.goalCheck(file, content, M);
    const was = log[key];
    if (M.total && (!was || was.done !== M.done || was.total !== M.total)) { log[key] = { done: M.done, total: M.total }; this.saveSoon(); }
    else if (!M.total && was) { delete log[key]; this.saveSoon(); }
    const ov = M.over.join("\n");
    if (ov && ov !== this._mainOver) {
      new OB.Notice(t("plugin.mainline_is_at_most_blocks_tpl", {
        v0: MAIN_MAX,
        v1: M.over.length,
        v2: M.over.join(isZh() ? "」「" : '", "'),
      }), 10000);
    }
    this._mainOver = ov;
    this.mainNudge(file, M, key);
  }

  async mainRecord(day) {
    const f = this.app.vault.getAbstractFileByPath(this.journalPath(day));
    if (!isVaultFile(f)) return;
    const dayKey = day.format(this.settings.format);
    const M = mainOf(await this.app.vault.read(f));
    const log = (this.settings.mainLog ||= {});
    if (!M.total) { delete log[dayKey]; return; }
    log[dayKey] = { done: M.done, total: M.total };
    await this.app.fileManager.processFrontMatter(f, (fm) => {
      fm.mainline = `${M.done}/${M.total}`;
      fm["mainline-rate"] = Math.round((M.done / M.total) * 100);
    });
  }

  mainNudge(file, M, key) {
    const cfg = this.settings;
    const times = String(cfg.mainNudge || "").split(/[,，、\s]+/).map((x) => parseHourClock(x)).filter((h) => h != null).map((h) => normalize(Math.round(h * 60), cfg));
    if (!times.length) return;
    const m = OB.moment(), now = normalize(m.hours() * 60 + m.minutes(), cfg);
    const nudged = (cfg.mainNudged ||= {});
    for (const k of Object.keys(nudged)) if (k !== key) delete nudged[k];
    const sent = (nudged[key] ||= []);
    for (const tm of times) {
      if (sent.includes(tm) || now < tm) continue;
      sent.push(tm);
      this.saveSoon();
      if (now - tm > 30) continue;
      const nx = mainNext(M);
      if (!M.blocks.length) this.say(t("plugin.no_mainline_today_yet"), t("plugin.mark_the_one_to_three"), file, 0);
      else if (nx && nx.state !== "doing") {
        this.say(
          t("plugin.mainline_to_go_tpl", { v0: M.total - M.done }),
          t("plugin.next_tpl", { v0: mainPips(M), v1: nx.label }),
          file,
          nx.line,
        );
      }
    }
  }

  goalCheck(file, content, M = mainOf(content)) {
    if (this.settings.showMain === false || !M.tasks.length) return;
    const lines = splitLines(content), items = parseJournal(content, this.settings), A = new Set(M.tasks.map((x) => x.line));
    const ai = this.aiWork(lines, items, this.autoKeys(this.journalKey(file)));
    for (const tk of items) if (tk.kind === "task" && tk.state === "open" && tk.doing && A.has(tk.line) && !ai(tk) && !goalUnder(lines, tk.line)) this.askGoal(file, tk.label);
  }

  askGoal(file, label) {
    const asking = (this._goalAsking ||= new Set()), key = workKey(label);
    if (asking.has(key)) return;
    asking.add(key);
    new GoalModal(this.app, label, async (goal) => {
      asking.delete(key);
      if (!goal) {
        await this.editTasks(file.path, [key], toTodo);
        new OB.Notice(t("plugin.mainline_task_has_no_goal_tpl", { v0: label.slice(0, 24) }));
        return;
      }
      await this.journalQueue.enqueue(file, async () => {
        for (let tries = 0; tries < 3; tries++) {
          const base = await this.readJournal(file), lines = splitLines(base), eol = base.includes("\r\n") ? "\r\n" : "\n";
          const tk = parseJournal(base, this.settings).find((i) => i.kind === "task" && workKey(i.label) === key);
          if (!tk || goalUnder(lines, tk.line)) return;
          lines.splice(tk.line + 1, 0, t("plugin.goal_tpl", { v0: /^\s*/.exec(lines[tk.line])[0], v1: goal }));
          if (await this._writeJournalUnlocked(file, base, lines.join(eol))) { this.sound("tick"); return; }
        }
      }, { tag: "ask-goal" });
    }).open();
  }

  mainHistory(date) {
    const cfg = this.settings, log = cfg.mainLog || {}, out = [];
    for (let i = 6; i >= 0; i--) {
      const d = date.clone().subtract(i, "days"), x = log[d.format(cfg.format)];
      if (x) out.push({ d, ...x });
    }
    return out;
  }

  // ---- Widget / Client Bridge ----

  widgetDir() { return this.host.appDataDir(); }
  async buildClientSnapshot(opts = {}) { return buildWidgetClientSnapshot(this, opts); }
  async widgetTick() { return tickWidgetExport(this); }
  widgetReload() { return triggerWidgetReload(this); }
  async createPlan(path) { return createPlanNote(this, path); }
  async widgetIds(file, content, rows, items, dayKey) { return assignWidgetIds(this, file, content, rows, items, dayKey); }
  async todoScan() { return scanVaultTodos(this); }
  ensureWidgetInbox() { return ensureWidgetInboxWatcher(this); }
  stopWidgetInbox() { return stopWidgetInboxWatcher(this); }
  setupWidgetInbox() {
    if (!this.host.capabilities.widgets) return;
    this.inboxSoon = OB.debounce(() => this.widgetInbox(), 250, true);
    this.ensureWidgetInbox();
    if (!this.settings.widgets) return;
    this.widgetInbox();
    this.registerInterval(window.setInterval(() => {
      if (this.settings.widgets) this.widgetInbox();
    }, 30000));
  }
  async widgetInbox() { return processWidgetInbox(this); }
  async widgetApply(cmd) { return applyWidgetCommand(this, cmd); }

  async statusClick(ev) {
    if (!ev.altKey && !ev.shiftKey) return this.activate();
    const file = this.todayFile();
    if (!file) { new OB.Notice(t("plugin.no_daily_note_for_today")); return; }
    let line = 0;
    if (this._statusKey) {
      const it = parseJournal(await this.app.vault.cachedRead(file), this.settings)
        .find((i) => i.kind === "task" && i.state === "open" && workKey(i.label) === this._statusKey);
      if (it) line = it.line;
    } else {
      const nx = this._main && mainNext(this._main);
      if (nx) line = nx.line;
    }
    if (ev.shiftKey) await this.app.workspace.getLeaf("split").openFile(file, { eState: { line } });
    else await this.openLine(file, line);
  }

  // ---- Clock Write-back ----

  queueClock(file, keys) {
    this._clockKeys = new Set([...(this._clockKeys || []), ...keys]);
    window.clearTimeout(this._clockTimer);
    this._clockTimer = window.setTimeout(() => this.flushClock(file).catch((e) => console.error("[螺旋日程] 写回实际时段失败", e)), 1500);
  }

  async flushClock(file, tries = 0) {
    const keys = [...(this._clockKeys || [])];
    if (!keys.length) return;
    const wrote = await this.journalQueue.enqueue(file, async () => {
      const dayKey = this.journalKey(file) || file.basename;
      const work = (this.settings.workLog || {})[dayKey] || {};
      const auto = this.autoKeys(dayKey);
      const base = await this.readJournal(file);
      let text = base;
      for (const k of keys) {
        const segs = auto.has(k) ? [] : (work[k] || []).filter((s) => s[1] != null);
        if (segs.length) text = this.autoClock(text, k, segs);
      }
      return this._writeJournalUnlocked(file, base, text);
    }, { tag: "flush-clock" });

    if (wrote) this._clockKeys = new Set();
    else if (tries < 3) this._clockTimer = window.setTimeout(() => this.flushClock(file, tries + 1).catch(() => {}), 2000);
  }

  // ---- Agent Deck Integration ----

  autoKeys(dayKey) {
    return extractAutoKeysFromState(this.deckState(dayKey));
  }

  agentDeck() { return this.app?.plugins?.plugins?.["agent-deck"] || null; }

  deckState(dayKey) {
    return this.agentDeckBridge.getDayState(dayKey, this.settings.format);
  }

  deckJournalBindings(dayKey, filePath) {
    return this.agentDeckBridge.getJournalBindings(dayKey, filePath, this.settings.format);
  }

  journalView(file) {
    if (!this.app?.workspace?.iterateAllLeaves) return null;
    let view = null;
    this.app.workspace.iterateAllLeaves((l) => {
      if (!view && isMarkdownView(l.view) && l.view.file?.path === file.path && l.view.getMode() === "source") view = l.view;
    });
    return view;
  }

  async readJournal(file) {
    const v = this.journalView(file);
    return v ? v.editor.getValue() : this.app.vault.read(file);
  }

  async _writeJournalUnlocked(file, base, next) {
    if (base === next) return true;
    const v = this.journalView(file);
    if (v) {
      if (v.editor.getValue() !== base) return false;
      const ch = diffLines(base, next);
      if (ch) v.editor.transaction({ changes: [ch] });
      return true;
    }
    let ok = false;
    await this.app.vault.process(file, (cur) => {
      ok = cur === base;
      return ok ? next : cur;
    });
    return ok;
  }

  async writeJournal(file, base, next) {
    if (base === next) return true;
    return this.journalQueue.enqueue(file, () => this._writeJournalUnlocked(file, base, next), { tag: "write-journal" });
  }

  autoClock(text, key, segs) {
    let merged = unionSegs(segs || []);
    const hits = parseJournal(text, this.settings).filter((i) => i.kind === "task" && workKey(i.label) === key);
    const it = hits.find((i) => i.state === "open") || hits[0];
    if (!it || !merged.length) return text;
    const eol = String(text || "").includes("\r\n") ? "\r\n" : "\n";
    const lines = splitLines(text);
    const at = it.line;
    const base = /^\s*/.exec(lines[at])[0].replace(/\t/g, "    ").length;
    const isAgentClockLine = (raw) => {
      if (!/^\s*[-*+]\s+⏱/.test(raw)) return false;
      if (/<!--\s*ad-clock:[a-f0-9]+\s*-->/.test(raw)) return true;
      const parsed = parseClock(raw.replace(/^\s*[-*+]\s+/, ""), this.settings);
      return Boolean(parsed?.isAgent);
    };
    for (let i = at + 1; i < lines.length; i++) {
      if (lines[i].trim() && /^\s*/.exec(lines[i])[0].replace(/\t/g, "    ").length <= base) break;
      if (!/^\s*[-*+]\s+⏱/.test(lines[i]) || isAgentClockLine(lines[i])) continue;
      const mc = parseClock(lines[i].replace(/^\s*[-*+]\s+/, ""), this.settings);
      if (mc && !mc.partial && !/←\s*\S+\s*$/.test(it.label)) {
        const extra = (mc.segs || []).filter(([ea, eb]) => merged.every(([a, b]) => eb <= a || ea >= b));
        if (extra.length) merged = unionSegs([...merged, ...extra]);
      }
      break;
    }
    const shown = [];
    for (const [a, b] of merged) {
      const last = shown[shown.length - 1];
      if (last && a - last[1] <= 10) last[1] = Math.max(last[1], b);
      else shown.push([a, b]);
    }
    const total = Math.round(merged.reduce((n, [a, b]) => n + b - a, 0));
    const indent = /^\s*/.exec(lines[at])[0] + "\t";
    const line = t("plugin.total_tpl", {
      v0: indent,
      v1: shown.length > 8 ? "… " : "",
      v2: shown.slice(-8).map(([a, b]) => `${clock(a)}–${clock(b)}`).join(isZh() ? "、" : ", "),
      v3: durTag(total),
    });
    for (let i = at + 1; i < lines.length; i++) {
      if (lines[i].trim() && /^\s*/.exec(lines[i])[0].replace(/\t/g, "    ").length <= base) break;
      if (/^\s*[-*+]\s+⏱/.test(lines[i])) {
        if (isAgentClockLine(lines[i])) continue;
        if (lines[i] === line) return text;
        lines[i] = line;
        return lines.join(eol);
      }
    }
    lines.splice(at + 1, 0, line);
    return lines.join(eol);
  }

  // ---- Views, Embeds, Journal Policy & Startup ----

  views() {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v) => v instanceof SpiralView);
  }

  spiralEmbedDate(file) {
    if (!isVaultFile(file) || file.extension !== "md" || !inJournalDir(file.path, this.settings.folder)) return null;
    const date = OB.moment(this.journalKey(file), this.settings.format, true);
    return date.isValid() ? date.startOf("day") : null;
  }

  registerSpiralEmbeds() { registerSpiralEmbedsPlugin(this); }
  journalDayCutoff() { return journalDayCutoff(this.settings); }

  today() {
    const m = OB.moment();
    const cutoff = this.journalDayCutoff();
    if (m.hours() * 60 + m.minutes() < cutoff * 60) m.subtract(1, "day");
    return m.startOf("day");
  }

  journalPath(m) {
    return joinFolder(this.settings.folder, `${m.format(this.settings.format)}.md`);
  }

  journalKey(file) {
    const prefix = this.settings.folder ? this.settings.folder + "/" : "";
    return file.path?.startsWith(prefix) ? file.path.slice(prefix.length, -3) : "";
  }

  journalDetect() {
    const cfg = this.settings;
    if (cfg.journalAuto === false) return { folder: cfg.folder, format: cfg.format, from: t("journal.set_manually") };
    const det = detectJournal(this.app, cfg);
    if (det.folder !== cfg.folder || det.format !== cfg.format) {
      cfg.folder = det.folder;
      cfg.format = det.format;
      this.saveSoon();
    }
    return det;
  }

  journalSeed(d) {
    return getHooks().journalSeedProvider?.(d) ?? `---\ndate: ${d.format("YYYY-MM-DD")}\n---\n`;
  }

  getOwnJournalPolicy() {
    return normalizeSpiralJournalPolicy(this.settings.journalPolicy, {
      legacyAutoCreate: this.settings.autoCreateJournal !== false,
    });
  }

  getJournalPolicy() {
    const own = this.getOwnJournalPolicy();
    const deck = typeof this.agentDeck === "function" ? this.agentDeck() : null;
    const peerRaw = typeof deck?.getOwnJournalPolicy === "function" ? deck.getOwnJournalPolicy() : null;
    if (!peerRaw) return own;
    const peer = normalizeSpiralJournalPolicy(peerRaw);
    const peerWins = (peer.configured && !own.configured)
      || (peer.updatedAt > own.updatedAt && (peer.configured || !own.configured));
    if (peerWins && !isSameJournalPolicy(own, peer)) {
      this.settings.journalPolicy = { ...peer };
      this.settings.autoCreateJournal = peer.mode === "auto";
      if (this.saveSoon) this.saveSoon();
      else this.saveData?.(this.settings)?.catch?.(() => {});
      return peer;
    }
    return peerWins ? peer : own;
  }

  async applySharedJournalPolicy(policy, { from = "" } = {}) {
    if (from === "nautilus-spiral" || !policy) return;
    const incoming = normalizeSpiralJournalPolicy(policy);
    const own = this.getOwnJournalPolicy();
    if (own.configured && incoming.updatedAt > 0 && own.updatedAt > incoming.updatedAt) return;
    if (isSameJournalPolicy(own, incoming)) return;
    this.settings.journalPolicy = { ...incoming };
    this.settings.autoCreateJournal = incoming.mode === "auto";
    await this.saveData?.(this.settings);
    if (this.app.setting?.activeTab === this.settingTab && this.settingTab?.containerEl?.isConnected) {
      this.settingTab.display();
    }
  }

  async updateJournalPolicy(patch = {}) {
    const cur = this.getJournalPolicy();
    const next = normalizeSpiralJournalPolicy({
      ...SPIRAL_DEFAULT_JOURNAL_POLICY,
      ...cur,
      ...patch,
      configured: patch.configured ?? true,
      updatedAt: Number(patch.updatedAt) || Date.now(),
    });
    this.settings.journalPolicy = { ...next };
    this.settings.autoCreateJournal = next.mode === "auto";
    await this.saveData?.(this.settings);
    const deck = typeof this.agentDeck === "function" ? this.agentDeck() : null;
    try { await deck?.applySharedJournalPolicy?.(next, { from: "nautilus-spiral" }); } catch { /* ignore */ }
    try { this.app?.workspace?.trigger?.("shared:journal-policy-changed", { from: "nautilus-spiral", policy: next }); } catch { /* ignore */ }
    return next;
  }

  async promptJournalPolicyIfNeeded({ day = "", targetPath = "", manualTrigger = false } = {}) {
    const policy = this.getJournalPolicy();
    if (policy.configured && !manualTrigger) return { saved: true, policy };
    const dayStr = day || (typeof this.today()?.format === "function" ? this.today().format("YYYY-MM-DD") : fmtDate(this.today(), "YYYY-MM-DD"));
    const pathStr = targetPath || this.journalPath(this.today());
    const deck = typeof this.agentDeck === "function" ? this.agentDeck() : null;
    if (typeof deck?.promptJournalPolicyIfNeeded === "function") {
      return deck.promptJournalPolicyIfNeeded({
        day: dayStr,
        targetPath: pathStr,
        caller: "nautilus-spiral",
        manualTrigger,
      });
    }
    return openStandaloneJournalSetupModal(this, {
      day: dayStr,
      targetPath: pathStr,
      manualTrigger,
    });
  }

  async journalInitialContent(d, path = "") {
    const app = this.app;
    const policy = this.getJournalPolicy();
    if (policy.templateSource === "none") return this.journalSeed(d);
    const cleanPath = String(path || this.journalPath(d) || "");
    const keepAiAnchor = !!(typeof this.agentDeck === "function" && this.agentDeck());
    if (policy.templateSource === "custom") {
      return expandSpiralTemplateVars(policy.templateText || "", app, d, cleanPath, keepAiAnchor);
    }
    const tplPath = policy.templateSource === "file"
      ? policy.templatePath
      : detectObsidianDailyTemplatePath(app);
    if (tplPath) {
      const tplFile = resolveSpiralTemplateFile(app, tplPath);
      if (tplFile) {
        try {
          const raw = await app.vault.read(tplFile);
          return expandSpiralTemplateVars(raw, app, d, cleanPath, keepAiAnchor);
        } catch { /* fallback to default seed */ }
      }
    }
    return this.journalSeed(d);
  }

  async ensureToday() {
    if (this._ensuringToday || !this.views().length) return;
    const d = this.today();
    const path = this.journalPath(d);
    if (this.app.vault.getAbstractFileByPath(path)) return;
    this._ensuringToday = true;
    try {
      let policy = this.getJournalPolicy();
      if (!policy.configured) {
        const res = await this.promptJournalPolicyIfNeeded({
          day: typeof d?.format === "function" ? d.format("YYYY-MM-DD") : fmtDate(d, "YYYY-MM-DD"),
          targetPath: path,
          manualTrigger: false,
        });
        policy = res?.policy || this.getJournalPolicy();
      }
      if (!policy.configured || policy.mode !== "auto") return;
      if (this.app.vault.getAbstractFileByPath(path)) return;
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
      await this.app.vault.create(path, await this.journalInitialContent(d, path));
    } catch (e) { console.error("[螺旋日程] 新建今天的日记失败", e); } finally { this._ensuringToday = false; }
  }

  async activate(focus = true, forceLeft = false) {
    const leftSplit = this.app.workspace.leftSplit;
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    let leaf = leaves.find((l) => !leftSplit || l.getRoot?.() === leftSplit) || leaves[0];
    if (forceLeft && leaf && leftSplit && leaf.getRoot?.() !== leftSplit) {
      leaf.detach();
      leaf = null;
    }
    if (!leaf) {
      leaf = this.app.workspace.getLeftLeaf(false) || this.app.workspace.getLeftLeaf(true);
      if (!leaf) return null;
      await leaf.setViewState({ type: VIEW_TYPE, active: focus });
    }
    if (leftSplit?.collapsed) leftSplit.expand();
    if (focus) {
      this.app.workspace.revealLeaf(leaf);
    } else {
      const group = leaf.parent;
      if (group && typeof group.selectTab === "function") group.selectTab(leaf);
      else this.app.workspace.revealLeaf(leaf);
    }
    return leaf;
  }

  async openToday(reuse = false) {
    const d = this.today();
    const path = this.journalPath(d);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!isVaultFile(file)) {
      let policy = this.getJournalPolicy();
      if (!policy.configured) {
        const res = await this.promptJournalPolicyIfNeeded({
          day: typeof d?.format === "function" ? d.format("YYYY-MM-DD") : fmtDate(d, "YYYY-MM-DD"),
          targetPath: path,
          manualTrigger: !reuse,
        });
        file = this.app.vault.getAbstractFileByPath(path);
        policy = res?.policy || this.getJournalPolicy();
      }
      if (!isVaultFile(file)) {
        if (!policy.configured || policy.mode !== "auto") {
          if (!reuse) new OB.Notice(t("plugin.today_s_daily_note_does"));
          return;
        }
        const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
        file = this.app.vault.getAbstractFileByPath(path);
        if (!isVaultFile(file)) file = await this.app.vault.create(path, await this.journalInitialContent(d, path));
      }
    }
    let open = null;
    if (reuse) this.app.workspace.iterateRootLeaves((l) => { if (!open && l.view?.file?.path === path) open = l; });
    const cur = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
    const target = open || (cur && !cur.getViewState().pinned ? cur : this.app.workspace.getLeaf("tab"));
    if (target.view?.file?.path !== path) await target.openFile(file);
    this.app.workspace.setActiveLeaf(target, { focus: true });
  }

  shouldAutoOpenWelcomeGuide() {
    if (this.app?.isDesktopHost) return false;
    return shouldAutoOpenWelcomeGuide(this.manifest?.version || WELCOME_GUIDE_FLOOR, this.settings?.welcomeGuideVersion);
  }

  async maybeOpenWelcomeGuide() {
    if (this._unloaded || !this.shouldAutoOpenWelcomeGuide()) return false;
    return Boolean(await this.openWelcomeGuide({ refresh: true }));
  }

  async openWelcomeGuide({ refresh = false } = {}) {
    if (this._unloaded || !this.app?.vault?.getAbstractFileByPath) return null;
    if (this._openingGuide) return this._openingGuide;
    this._openingGuide = (async () => {
      const targetPath = WELCOME_GUIDE_PATH;
      const dir = targetPath.includes("/") ? targetPath.slice(0, targetPath.lastIndexOf("/")) : "";
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) {
        try { await this.app.vault.createFolder(dir); } catch { /* created concurrently */ }
      }
      const currentVersion = this.manifest?.version || WELCOME_GUIDE_FLOOR;
      const prevVersion = this.settings?.welcomeGuideVersion || "";
      const content = buildWelcomeGuideMarkdown({ zh: isZh(), version: currentVersion });

      let file = this.app.vault.getAbstractFileByPath(targetPath);
      if (!isVaultFile(file)) {
        file = await this.app.vault.create(targetPath, content);
      } else if ((refresh || prevVersion !== currentVersion) && typeof this.app.vault.read === "function" && typeof this.app.vault.modify === "function") {
        const existing = await this.app.vault.read(file).catch(() => "");
        const fm = /^\s*---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(existing);
        if (fm && /^nautilus-spiral-guide\s*:/m.test(fm[1])) {
          await this.app.vault.modify(file, content);
        }
      }

      if (this.settings && this.settings.welcomeGuideVersion !== currentVersion) {
        this.settings.welcomeGuideVersion = currentVersion;
        if (typeof this.saveData === "function") await this.saveData(this.settings);
      }

      let opened = null;
      this.app.workspace?.iterateAllLeaves?.((leaf) => {
        if (!opened && leaf?.view?.file?.path === targetPath) opened = leaf;
      });
      if (opened) {
        if (typeof opened.getViewState === "function" && typeof opened.setViewState === "function") {
          const vs = opened.getViewState();
          await opened.setViewState({ ...vs, state: { ...(vs?.state || {}), mode: "source", source: false } });
        }
        this.app.workspace?.revealLeaf?.(opened);
        this.app.workspace?.setActiveLeaf?.(opened, { focus: true });
      } else {
        const leaf = this.app.workspace?.getLeaf?.("tab") || this.app.workspace?.getLeaf?.(false);
        if (leaf?.openFile) {
          await leaf.openFile(file, { active: true, state: { mode: "source", source: false } });
        }
        if (leaf) this.app.workspace?.setActiveLeaf?.(leaf, { focus: true });
      }
      return targetPath;
    })();
    try {
      return await this._openingGuide;
    } finally {
      this._openingGuide = null;
    }
  }

  async checkForUpdates({ manual = false } = {}) {
    if (this._unloaded || hostManagesPluginUpdates(this.app)) return null;
    if (!manual && !shouldAutoCheckUpdate(this.settings)) return null;
    if (this._updateCheckPromise) return this._updateCheckPromise;

    const run = (async () => {
      const fetchJson = async (url) => {
        if (typeof OB.requestUrl === "function") {
          const res = await OB.requestUrl({
            url,
            headers: { Accept: "application/vnd.github+json", "User-Agent": "nautilus-spiral" },
          });
          return res.json ?? JSON.parse(res.text || "{}");
        }
        const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      };

      try {
        const info = await checkLatestRelease({
          currentVersion: this.manifest?.version || "0.0.0",
          fetchJson,
        });
        if (this._unloaded) return null;
        this._latestReleaseInfo = info;
        this.settings.updateCheckLastAt = Date.now();
        this.saveData(this.settings).catch(() => {});
        if (shouldPromptUpdate(info.latestVersion, info.currentVersion, this.settings, { manual })) {
          this.promptUpdate(info);
        } else if (manual) {
          new OB.Notice(t("plugin.already_latest_version_tpl", { v0: info.currentVersion || this.manifest?.version || "" }), 4000);
        }
        return info;
      } catch (e) {
        if (manual && !this._unloaded) {
          new OB.Notice(t("plugin.update_check_failed_tpl", { v0: String(e?.message || e) }), 6000);
        }
        return null;
      }
    })();

    this._updateCheckPromise = run;
    try {
      return await run;
    } finally {
      if (this._updateCheckPromise === run) this._updateCheckPromise = null;
    }
  }

  promptUpdate(info) {
    if (typeof document === "undefined") return;
    const frag = document.createDocumentFragment();
    const wrap = document.createElement("div");
    wrap.className = "naut-update-notice";
    const msg = document.createElement("div");
    msg.textContent = t("plugin.new_version_available_tpl", {
      v0: info.latestVersion,
      v1: info.currentVersion,
    });
    wrap.appendChild(msg);
    const bar = document.createElement("div");
    bar.className = "naut-update-notice-actions";
    let noticeEl = null;
    const mkBtn = (label, primary, onClick) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      if (primary) btn.className = "mod-cta";
      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
        noticeEl?.hide?.();
      };
      bar.appendChild(btn);
    };
    mkBtn(t("plugin.go_update"), true, () => this.host.openExternalUrl(info.url));
    if (!this.app?.isDesktopHost && typeof this.app?.setting?.open === "function" && typeof this.app?.setting?.openTabById === "function") {
      mkBtn(t("plugin.community_plugins"), false, () => {
        this.app.setting.open();
        this.app.setting.openTabById("community-plugins");
      });
    }
    mkBtn(t("plugin.skip_this_version"), false, () => {
      this.settings.updateSkippedVersion = info.latestVersion;
      this.saveData(this.settings).catch(() => {});
    });
    wrap.appendChild(bar);
    frag.appendChild(wrap);
    noticeEl = new OB.Notice(frag, 20000);
  }

  getDebugInfo() {
    return buildSanitizedDebugInfo({
      version: this.manifest?.version || "",
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      platform: this.host.platform(),
      locale: getLocale(),
      obsidianVersion: OB.apiVersion || "",
      hasAgentDeck: Boolean(this.agentDeck?.()),
      capabilities: this.host.capabilities,
      config: this.store.config,
      stats: {
        pastDayCacheSize: this.pastDayCache?.size || 0,
        openViews: this.views?.().length || 0,
        hasActivePomodoro: Boolean(this.settings?.pomodoro?.active),
      },
    });
  }

  async copyDebugInfo() {
    const text = JSON.stringify(this.getDebugInfo(), null, 2);
    const ok = await this.host.writeClipboard(text);
    new OB.Notice(t(ok ? "settings.debug_info_copied" : "settings.debug_info_copy_failed"));
    return ok;
  }

  // ---- File Observation & Editor Extensions ----

  async onFileChange(f) {
    if (!isVaultFile(f)) return;
    if (!inJournalDir(f.path, this.settings.folder)) {
      if (this._mirrorSources?.has(f.path)) {
        this.pastDayCache?.clear?.();
        if (this.statusEl) this.refreshCapacity();
        this.refresh();
      }
      return;
    }
    const content = await this.app.vault.read(f);
    const prev = this.states.get(f.path);
    this.observe(f, content, true);
    this.enforce(f, content, prev).catch((e) => console.error("[螺旋日程] 规则执行失败", e));
    if (this.statusEl && f.path === this.journalPath(this.today())) this.refreshCapacity();
    if (this.views().some((v) => v.path() === f.path) || [...(this.spiralEmbeds || [])].some((embed) => embed.sourcePath === f.path)) {
      this.refresh();
    }
  }

  observe(file, content, record) {
    const items = parseJournal(content, this.settings);
    const cur = new Map();
    for (const i of items) {
      if (i.kind === "task") {
        cur.set(i.label, { state: i.state, doing: i.doing && i.state === "open", agentKw: i.agentKw, startedAt: i.startedAt, doneAt: i.doneAt, actual: i.actual, dur: i.dur });
      }
    }
    const prev = this.states.get(file.path);
    this.states.set(file.path, cur);
    const nowM = OB.moment();
    const now = normalize(nowM.hours() * 60 + nowM.minutes(), this.settings);
    const dayKey = this.journalKey(file) || file.basename;
    const isToday = dayKey === this.today().format(this.settings.format);
    let changed = false;

    if (isToday) {
      const auto = this.autoKeys(dayKey);
      const log = (this.settings.workLog ||= {});
      const work = (log[dayKey] ||= {});
      const openSeg = (k) => (work[k] || []).find((x) => x[1] == null);
      const hasClockKeys = new Set();
      for (const i of items) if (i.kind === "task" && i.hasManualClock && !/←\s*\S+\s*$/.test(i.label)) hasClockKeys.add(workKey(i.label));
      const closed = new Set();
      const forceClock = new Set();
      const stop = (k, at) => {
        const seg = openSeg(k);
        if (!seg) return;
        seg[1] = Math.max(seg[0], at);
        if (seg[1] - seg[0] < 1) work[k].splice(work[k].indexOf(seg), 1);
        if (!work[k].length) delete work[k];
        changed = true;
        closed.add(k);
      };
      if (!record || !prev) {
        const doingKeys = new Set([...cur].filter(([, c]) => c.doing).map(([l]) => workKey(l)));
        const doneByKey = new Map();
        for (const [l, c] of cur) if (c.state === "done") doneByKey.set(workKey(l), c);
        for (const k of Object.keys(work)) {
          const seg = openSeg(k);
          if (!seg || doingKeys.has(k)) continue;
          const dc = doneByKey.get(k);
          const stopAt = dc?.doneAt != null && dc.doneAt > seg[0] ? Math.min(now, dc.doneAt) : Math.min(now, seg[0] + 30);
          stop(k, stopAt);
        }
        for (const [label, c] of cur) {
          const k = workKey(label);
          const modalHold = this._pomoModalTask && this._pomoModalTask.dayKey === dayKey && this._pomoModalTask.key === k;
          if (c.doing && !modalHold && !openSeg(k) && !auto.has(k)) { (work[k] ||= []).push([c.startedAt ?? now, null]); changed = true; }
        }
      } else {
        const gone = [...prev].filter(([l, p]) => p.doing && !cur.has(l)).map(([l]) => l);
        const born = [...cur].filter(([l, c]) => c.doing && !prev.has(l)).map(([l]) => l);
        const renamed = gone.length === 1 && born.length === 1 ? [workKey(gone[0]), workKey(born[0])] : null;
        if (renamed && renamed[0] !== renamed[1] && work[renamed[0]]) {
          work[renamed[1]] = [...(work[renamed[1]] || []), ...work[renamed[0]]];
          delete work[renamed[0]];
          changed = true;
        }
        if (renamed && this.settings.pomodoro?.active?.dayKey === dayKey && this.settings.pomodoro.active.task?.key === renamed[0]) {
          this.settings.pomodoro.active.task.key = renamed[1];
          this.settings.pomodoro.active.task.label = renamed[1];
          changed = true;
        }
        for (const [label, c] of cur) {
          const k = workKey(label), p = prev.get(label);
          const modalHold = this._pomoModalTask && this._pomoModalTask.dayKey === dayKey && this._pomoModalTask.key === k;
          if (c.doing && !modalHold && !openSeg(k) && !auto.has(k) && !(renamed && renamed[1] === k && work[k])) {
            (work[k] ||= []).push([c.startedAt ?? now, null]);
            changed = true;
          }
          if (c.doing && c.startedAt != null && openSeg(k) && openSeg(k)[0] !== c.startedAt && (!p || p.startedAt !== c.startedAt)) {
            openSeg(k)[0] = c.startedAt;
            changed = true;
          }
          if (!c.doing && p && p.doing) {
            const seg = openSeg(k);
            const staleStartStamp = Boolean(
              c.state === "done" && c.doneAt != null && !c.actual && (
                (p.startedAt != null && c.doneAt === p.startedAt) ||
                (seg && c.doneAt <= seg[0] && now > seg[0])
              ),
            );
            const stopAt = c.state === "done" && c.doneAt != null && !staleStartStamp ? c.doneAt : now;
            if (seg) stop(k, stopAt);
            else if (p.startedAt != null && !c.actual && !auto.has(k) && stopAt - p.startedAt >= 1) {
              (work[k] ||= []).push([p.startedAt, stopAt]);
              changed = true;
              closed.add(k);
            }
          }
        }
        if (!renamed) {
          for (const l of gone) {
            const k = workKey(l), seg = openSeg(k);
            if (seg) stop(k, now - seg[0] > 360 ? seg[0] + prev.get(l).dur : now);
          }
        }
      }
      const activePomo = this.settings.pomodoro?.active;
      if (activePomo && activePomo.dayKey === dayKey && activePomo.task?.key) {
        const liveView = typeof this.journalView === "function" ? this.journalView(file) : null;
        const liveItems = liveView?.editor ? parseJournal(liveView.editor.getValue(), this.settings) : null;
        const stillDoing = [...cur].some(([l, c]) => c.doing && workKey(l) === activePomo.task.key)
          || (liveItems ? liveItems.some((i) => i.kind === "task" && i.state === "open" && i.doing && workKey(i.label) === activePomo.task.key) : false);
        if (!stillDoing) {
          this.settings.pomodoro.active = null;
          changed = true;
          const pk = activePomo.task.key;
          const endMs = Math.min(Date.now(), activePomo.end);
          if (endMs - activePomo.start >= 60e3 && !String(pk).startsWith(AUTO_MARK.trim()) && !auto.has(pk)) {
            const r = pomoTimeRange({ start: activePomo.start, end: endMs }, this.settings);
            if (r) {
              const segStart = Math.round(r[0]), segEnd = Math.max(segStart + 1, Math.round(r[1]));
              const segs = (work[pk] ||= []);
              const open = segs.find((s) => s[1] == null);
              if (open) open[1] = Math.max(open[0] + 1, segEnd);
              else segs.push([segStart, segEnd]);
              work[pk] = unionSegs(segs.filter((s) => s[1] != null));
              if (work[pk].length) forceClock.add(pk);
            }
          }
        }
      }
      const clockKeys = new Set();
      if (record) {
        for (const k of closed) if (this.settings.clockToNote || hasClockKeys.has(k)) clockKeys.add(k);
        for (const k of forceClock) clockKeys.add(k);
      }
      if (clockKeys.size) this.queueClock(file, [...clockKeys]);
      if (!Object.keys(work).length) delete log[dayKey];
    }

    if (record && prev) {
      const day = (this.settings.doneTimes[dayKey] ||= {});
      for (const [label, c] of cur) {
        const p = prev.get(label);
        if (c.state === "done" && p?.state === "open" && day[label] == null) {
          const staleStartStamp = Boolean(p.doing && p.startedAt != null && c.doneAt === p.startedAt && !c.actual);
          day[label] = c.doneAt != null && !staleStartStamp ? c.doneAt : now;
          changed = true;
        }
        if (c.state === "open" && day[label] != null) { delete day[label]; changed = true; }
      }
    }
    if (changed) this.saveSoon();
  }

  watchKeywords(file, content) {
    const cur = kwSnapshot(content), prev = this.kw.get(file.path);
    this.kw.delete(file.path);
    this.kw.set(file.path, cur);
    if (this.kw.size > 80) this.kw.delete(this.kw.keys().next().value);
    if (!prev) return;
    const changes = this.kwFresh(file.path, kwChanges(prev, cur));
    if (changes.length && changes.length <= 3) this.kwSound(kwCue(changes));
  }

  kwLiveExtension() { return createKwLiveExtension(this); }

  kwFresh(path, changes) {
    const now = Date.now(), heard = (this.kwHeard ||= new Map());
    for (const [k, v] of heard) if (now - v.at > 60000) heard.delete(k);
    return changes.filter((c) => {
      const k = path + "\n" + c.body, was = heard.get(k);
      heard.set(k, { to: c.to, at: now });
      return !(was && was.to === c.to);
    });
  }

  async onAnyModify(f) {
    if (!isVaultFile(f) || f.extension !== "md" || this.settings.uiSound === false) return;
    try { this.watchKeywords(f, await this.app.vault.cachedRead(f)); } catch { /* skip unreadable */ }
  }

  async kwBaseline(f) {
    if (!isVaultFile(f) || f.extension !== "md" || this.kw.has(f.path) || this.settings.uiSound === false) return;
    try { this.kw.set(f.path, kwSnapshot(await this.app.vault.cachedRead(f))); } catch { /* skip unreadable */ }
  }

  mainSliderExtension() { return createMainSliderExtension(this); }
  hasExternalPriorityRender() {
    const plugins = this.app?.plugins;
    if (!plugins?.enabledPlugins?.has("logseq-style-tasks")) return false;
    return plugins.plugins?.["logseq-style-tasks"]?.settings?.formatTaskKeywords === true;
  }
  priorityAutoExtension() { return createPriorityAutoExtension(this); }
  priorityBadgeExtension() { return createPriorityBadgeExtension(this); }
  registerPriorityPostProcessor() { return registerPriorityMarkdownPostProcessor(this); }

  // ---- Sessions & Audio ----

  openAgentSession(sid, agent = "claude") {
    const deck = this.agentDeck();
    if (deck && typeof deck.openSessionBySid === "function") return deck.openSessionBySid(sid, agent);
    if (agent === "claude") this.openSession(sid);
  }

  openSession(sid) {
    if (!sid || !/^[0-9a-f-]{36}$/i.test(sid)) return;
    this.host.openExternalUrl(
      `claude://resume?session=${sid}`,
      (e) => new OB.Notice(t("plugin.can_t_open_the_claude") + (e?.message || e)),
    );
  }

  sound(name) {
    if (this.settings.uiSound !== false && document.hasFocus()) blip(name);
  }

  kwSound(name) {
    if (this.app.plugins?.enabledPlugins?.has("logseq-style-tasks")) return;
    this.sound(name);
  }

  // ---- Pomodoro ----

  ensurePomodoro() { return ensurePomodoroState(this); }
  async setPomodoroPreset(preset) { return setPomodoroPresetState(this, preset); }
  async setPomodoroCustom(val) { return setPomodoroCustomMinutes(this, val); }
  async activeDoingTaskRef(dayKey) { return findActiveDoingTaskRef(this, dayKey); }
  async recordPomodoroWork(active, endMs) { return recordPomodoroWorkSpan(this, active, endMs); }
  async startPomodoro(minutes = null, taskSpec = null) { return startPomodoroSession(this, minutes, taskSpec); }
  async startPomodoroAtCursor(editor, view) { return startPomodoroSessionAtCursor(this, editor, view); }
  async resumePomodoroDoing(taskRef, dayKey = this.today().format(this.settings.format)) { return resumePomodoroDoingState(this, taskRef, dayKey); }
  async stopPomodoro(completed = false, opts = {}) { return stopPomodoroSession(this, completed, opts); }
  tickPomodoro() { return tickPomodoroTimer(this); }
  async completePomodoro(active) { return completePomodoroSession(this, active); }
  async setPomodoroTaskKeyword(taskRef, kw) { return setPomodoroTaskKeywordState(this, taskRef, kw); }
  async completePomodoroTask(taskRef) { return this.setPomodoroTaskKeyword(taskRef, "DONE"); }
  async pausePomodoroTask(taskRef) { return this.setPomodoroTaskKeyword(taskRef, "PAUSED"); }
  async openPomodoroTask(taskRef) { return openPomodoroTaskLine(this, taskRef); }

  // ---- Housekeeping & Lifecycle ----

  pruneLogs() {
    const cfg = this.settings;
    for (const [store, days] of [
      [cfg.doneTimes, 45],
      [(cfg.workLog ||= {}), 45],
      [(cfg.pomodoroHistory ||= {}), 45],
      [(cfg.pomodoroInterrupted ||= {}), 45],
      [(cfg.mainLog ||= {}), 90],
    ]) {
      const cutoff = OB.moment().subtract(days, "days");
      for (const k of Object.keys(store)) {
        const d = OB.moment(k, cfg.format, true);
        if (!d.isValid() || d.isBefore(cutoff) || !Object.keys(store[k]).length) delete store[k];
      }
    }
    const reasonCutoff = OB.moment().subtract(180, "days");
    for (const rk of Object.keys((cfg.reviewReasons ||= {}))) {
      const dayPart = rk.split("|")[0] || "";
      const d = OB.moment(dayPart, [cfg.format, "YYYY-MM-DD", "YYYY_MM_DD"], true);
      if (d.isValid() && d.isBefore(reasonCutoff, "day")) delete cfg.reviewReasons[rk];
    }
  }

  async openLine(file, line, leaf) {
    const view = leaf?.view;
    if (view?.file === file && view?.getMode?.() === "source" && view.editor) {
      const pos = { line, ch: 0 };
      view.editor.setCursor(pos);
      view.editor.scrollIntoView({ from: pos, to: pos }, true);
      view.editor.focus();
      return;
    }
    await (leaf || this.app.workspace.getLeaf(false)).openFile(file, { eState: { line } });
  }

  applyColors(doc = document) {
    for (const k in COLORS) {
      const v = (this.settings.colors || {})[k];
      if (v) doc.body.style.setProperty(`--naut-c-${k}`, v);
      else doc.body.style.removeProperty(`--naut-c-${k}`);
    }
  }

  onunload() {
    this._unloaded = true;
    this.refresh?.cancel?.();
    this.stopWidgetInbox?.();
    for (const embed of this.spiralEmbeds || []) embed.unload();
    window.clearTimeout(this._reloadT);
    window.clearTimeout(this._widgetBootT);
    window.clearTimeout(this._startupTimer);
    window.clearTimeout(this._updateCheckTimer);
    window.clearTimeout(this._inboxRefreshT);
    window.clearTimeout(this._nqTimer);
    window.clearTimeout(this._clockTimer);
    window.clearTimeout(this._minuteTimer);
    document.querySelectorAll(".naut-dot-tip").forEach((el) => el.remove());
    if (this._ai) this.saveAiCacheSync(this._ai);
    for (const k in COLORS) document.body.style.removeProperty(`--naut-c-${k}`);
  }
}

export { SETTINGS_SCHEMA_VERSION };
