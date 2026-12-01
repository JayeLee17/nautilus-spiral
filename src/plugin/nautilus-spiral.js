import * as OB from "obsidian";
import { getLocale, isZh, t } from "../i18n/index.js";
import {
  COLORS,
  DEFAULTS,
  REVIEW_VIEW_TYPE,
  VIEW_TYPE,
} from "../core/constants.js";
import { isPastDate } from "../core/cache-sig.js";
import { getHooks } from "../core/hooks.js";
import {
  ganttOf,
  goalUnder,
  kwChanges,
  kwCue,
  kwSnapshot,
  mainNext,
  mainOf,
  mainPips,
  openTasks,
  parseJournal,
  toDoing,
  toPaused,
  toTodo,
} from "../core/journal.js";
import {
  isAiSubtreeTask,
  isAutoKey,
  reconcileObservedTiming,
  reconcileStaleDoingTasks,
  selectDoingOverflowVictims,
  upsertAutoClockLine,
} from "../core/timing-rules.js";
import { splitLines } from "../core/tokens.js";
import {
  applyWork,
  capacity,
  capSummary,
  fill,
  schedule,
} from "../core/schedule.js";
import { msToNextMinute } from "../core/spiral-math.js";
import {
  elapsedText,
  journalDayCutoff,
  normalize,
  parseDuration,
  parseHourClock,
  parseProgress,
  stripDuration,
  stripProgress,
  workKey,
} from "../core/time.js";
import { inJournalDir } from "../core/tokens.js";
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
import { clearHostTimeout, hostManagesPluginUpdates, setHostTimeout } from "../host/capabilities.js";
import { isVaultFile } from "../host/obsidian-guards.js";
import { blip } from "../host/sound.js";
import { registerSpiralEmbedsPlugin } from "../editor/embed-spiral.js";
import { createKwLiveExtension } from "../editor/kw-live.js";
import { createMainSliderExtension } from "../editor/main-slider.js";
import {
  createPriorityAutoExtension,
  createPriorityBadgeExtension,
  registerPriorityMarkdownPostProcessor,
} from "../editor/priority-dom.js";
import {
  createWidgetIdHideExtension,
  registerWidgetIdMarkdownPostProcessor,
} from "../editor/widget-id-dom.js";
import { lucideWatch } from "../ui/dom-helpers.js";
import { BoundsModal } from "../ui/modals/bounds-modal.js";
import { GoalModal } from "../ui/modals/goal-modal.js";
import { QuickPanel } from "../ui/modals/quick-panel.js";
import { StatusModal } from "../ui/modals/status-modal.js";
import { SpiralReviewView } from "../ui/review/review-view.js";
import { SpiralSettings } from "../ui/settings/settings-tab.js";
import { SpiralView } from "../ui/spiral/view.js";
import {
  applyDaySchedule,
  applySharedSpiralJournalPolicy,
  buildJournalInitialContent,
  detectAndSyncJournalConfig,
  editJournalFile,
  editJournalTasks,
  ensureTodayJournal,
  findJournalSourceView,
  getEffectiveJournalPolicy,
  getJournalKey,
  getJournalPath,
  getJournalSeed,
  getOwnSpiralJournalPolicy,
  getParsedSpiralJournal,
  getTodayMoment,
  openSpiralItem,
  openTodayJournal,
  prepareSpiralDayData,
  promptSpiralJournalPolicyIfNeeded,
  readEffectiveJournalContent,
  readJournalContent,
  readLiveJournalContent,
  resolveJournalMirrorLines,
  setDayBounds,
  updateSpiralJournalPolicy,
  writeJournalContent,
  writeJournalUnlocked,
} from "./journal-service.js";
import {
  buildCapacityText,
  buildDayTail,
  buildTelegramReport,
  flushNotifications,
  markDayBoundary,
  playNotificationSound,
  queueNotification,
  renderSpiralPng,
  sayNotification,
  sendDiscordNotification,
  sendTelegramWithSpiral,
  showLocalNotification,
} from "./notifier.js";
import {
  aiBytesSignature,
  aiCalendarSig,
  copyAiCacheFields,
  getOrScanAiUsage,
  loadAiFileCache,
  prepAiCacheSavePayload,
  buildAiCachePayload,
  runAiUsageScan,
  saveAiFileCache,
  saveAiFileCacheSync,
} from "./ai-cache.js";
import { pollActiveGames, readGameLogStore, stopSteamLogWatcher } from "./game-cache.js";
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
  detectActiveWidgetUsage,
  ensureWidgetInboxWatcher,
  markWidgetUsed,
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

  setHost(host) {
    this._host = host || defaultHost;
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
      markWidgetUsed(this);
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
      if (!isVaultFile(f) || !inJournalDir(f.path, this.settings.folder, this.settings.format)) return;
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
    this.registerEditorExtension(createWidgetIdHideExtension(this));
    this.registerPriorityPostProcessor();
    registerWidgetIdMarkdownPostProcessor(this);
    this.registerEvent(this.app.workspace.on("file-open", (f) => this.kwBaseline(f)));
    this.app.workspace.onLayoutReady(() => {
      this.app.workspace.iterateAllLeaves((l) => { if (l.view?.file) this.kwBaseline(l.view.file); });
    });
    this.registerEvent(this.app.vault.on("create", (f) => this.onFileChange(f)));
    this.registerEvent(this.app.workspace.on("agent-deck:sessions-changed", () => this.refresh()));

    const scheduleMinuteRefresh = () => {
      if (this._unloaded) return;
      this._minuteTimer = setHostTimeout(() => {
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
      if (isVaultFile(f)) {
        const { content } = await this.readEffectiveJournal(f, { live: false });
        this.observe(f, content, false);
      }
      const firstOpen = !this.settings.autoOpened;
      if (firstOpen) {
        this.settings.autoOpened = true;
        this.saveSoon();
        await this.activate(true, true);
      }
      this._startupTimer = setHostTimeout(async () => {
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
      if (this.settings.trackGames) {
        this._gameBootTimer = setHostTimeout(() => {
          this._gameBootTimer = null;
          if (!this._unloaded) this.pollGames().catch((e) => console.error("[螺旋日程] 游戏追踪", e));
        }, 2500);
      }
      if (!hostManagesPluginUpdates(this.app)) {
        this._updateCheckTimer = setHostTimeout(() => {
          this._updateCheckTimer = null;
          if (!this._unloaded) this.checkForUpdates({ manual: false }).catch(() => {});
        }, 12000);
      }
    });
  }

  // ---- Companion Client Summaries ----

  async capacityText() { return buildCapacityText(this); }
  async telegramReport(title = t("ai.nautilus_spiral")) { return buildTelegramReport(this, title); }
  async spiralPng(offset = 0, px = 1080) { return renderSpiralPng(this, offset, px); }
  async tgSendWithSpiral(token, chatId, text, opts = { html: true }) { return sendTelegramWithSpiral(this, token, chatId, text, opts); }
  async dayTail(dayKey, items) { return buildDayTail(this, dayKey, items); }
  async markDay(kind, ms = Date.now()) { return markDayBoundary(this, kind, ms); }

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

  async openReviewView({ mode, offset = 0 } = {}) {
    if (!this.app?.workspace) return null;
    const leaves = this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE);
    const leaf = leaves[0] || this.app.workspace.getLeaf("tab");
    if (!leaf) return null;
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true });
    const valid = (m) => m === "day" || m === "week" || m === "month";
    const resolvedMode = valid(mode)
      ? mode
      : (valid(this.settings?.reviewDefaultMode) ? this.settings.reviewDefaultMode : "week");
    if (leaf.view instanceof SpiralReviewView) {
      leaf.view.mode = resolvedMode;
      leaf.view.offset = offset;
      await leaf.view.render();
    }
    this.app.workspace.revealLeaf(leaf);
    return leaf;
  }

  async showReview(mode, offset = 0) {
    return this.openReviewView({ mode, offset });
  }

  refreshReviewViews() {
    for (const leaf of this.app?.workspace?.getLeavesOfType?.(REVIEW_VIEW_TYPE) || []) {
      if (leaf.view instanceof SpiralReviewView) leaf.view.render({ keepScroll: true });
    }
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

  parsedSpiralJournal(path, content, cfg = this.settings) { return getParsedSpiralJournal(this, path, content, cfg); }
  prepareSpiralDay(file, date, opts) { return prepareSpiralDayData(this, file, date, opts); }
  async resolveJournalMirrors(content, sourcePath = "") { return resolveJournalMirrorLines(this, content, sourcePath); }
  openItem(file, item, leaf) { return openSpiralItem(this, file, item, leaf); }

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
    const dayKey = this.journalKey(file) || file.basename;
    const auto = this.autoKeys(dayKey);
    const items = parseJournal(content, cfg);
    const work = (cfg.workLog || {})[dayKey] || {};
    const activePomoKey = cfg.pomodoro?.active?.task?.key || "";
    const { born, victims } = selectDoingOverflowVictims({ items, lines, prev, work, cfg, auto, activePomoKey });
    if (!born.length) return;
    for (const tk of born) this.touch(workKey(tk.label));
    if (!victims.length) {
      this.goalCheck(file, content);
      return;
    }
    const paused = await this.pause(file, victims);
    const { content: postContent } = await this.readEffectiveJournal(file, { live: true });
    this.goalCheck(file, postContent);
    if (!paused) return;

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

  aiWork(lines, items, auto) { return isAiSubtreeTask(lines, items, auto); }

  async pause(file, tasks) {
    const keys = tasks.map((tk) => workKey(tk.label));
    const lineByKey = new Map();
    for (const tk of tasks) {
      const k = workKey(tk.label);
      if (k && tk.line != null && !lineByKey.has(k)) lineByKey.set(k, tk.line);
    }
    return this.editTasks(file.path, keys, toPaused, { filter: (i) => i.doing, lineByKey });
  }

  async checkStale() {
    const cfg = this.settings;
    const file = this.todayFile();
    if (!file) return;
    const text = await this.readLiveContent(file);
    const lines = splitLines(text);
    const touch = (cfg.doingTouch ||= {});
    const auto = this.autoKeys(this.journalKey(file));
    const items = parseJournal(text, cfg);
    const activePomoKey = cfg.pomodoro?.active?.task?.key || "";
    const { stale, changed } = reconcileStaleDoingTasks({ items, lines, touch, cfg, auto, activePomoKey });
    if (changed) this.saveSoon();
    if (!stale.length) return;
    const paused = await this.pause(file, stale);
    if (!paused) return;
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

  async toDiscord(text) { return sendDiscordNotification(this, text); }
  notify(title, body, file, line, actions = {}) { return queueNotification(this, title, body, file, line, actions); }
  flushNotify() { return flushNotifications(this); }
  ding() { return playNotificationSound(this); }
  local(title, body, file, line, actions = {}) { return showLocalNotification(this, title, body, file, line, actions); }
  say(title, body, file, line) { return sayNotification(this, title, body, file, line); }

  // ---- Serialized Journal Read/Write ----

  async readLiveContent(file) { return readLiveJournalContent(this, file); }
  async readEffectiveJournal(file, opts) { return readEffectiveJournalContent(this, file, opts); }
  async editFile(file, fn) { return editJournalFile(this, file, fn); }
  async editTasks(path, keys, fn, hint) { return editJournalTasks(this, path, keys, fn, hint); }
  async setBounds(dayKey, kind, tm) { return setDayBounds(this, dayKey, kind, tm); }
  async applySchedule(next, label = "") { return applyDaySchedule(this, next, label); }

  // ---- AI Cache & Game Log ----

  async gameLog() { return readGameLogStore(this); }
  async pollGames(opts) { return pollActiveGames(this, opts); }
  stopGameWatcher() { stopSteamLogWatcher(this); }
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
      this._widgetBootT = setHostTimeout(() => {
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
      const dayKey = this.journalKey(file) || file.basename;
      const { content } = await this.readEffectiveJournal(file, { live: true });
      const items = parseJournal(content, cfg);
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
    const content = file ? await this.readLiveContent(file) : "";
    const M = (this._main = file ? mainOf(content) : null);
    if (!M) return;
    this.goalCheck(file, content, M);
    const was = log[key];
    if (M.total && (!was || was.done !== M.done || was.total !== M.total)) { log[key] = { done: M.done, total: M.total }; this.saveSoon(); }
    else if (!M.total && was) { delete log[key]; this.saveSoon(); }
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
    if (this.settings.showMain === false || this.settings.requireMainGoal === false || !M.tasks.length) return;
    const lines = splitLines(content), items = parseJournal(content, this.settings), A = new Set(M.tasks.map((x) => x.line));
    const ai = this.aiWork(lines, items, this.autoKeys(this.journalKey(file)));
    const activePomoKey = this.settings.pomodoro?.active?.task?.key || "";
    for (const tk of items) {
      if (tk.kind === "task" && tk.state === "open" && tk.doing && A.has(tk.line) && !ai(tk) && !(activePomoKey && workKey(tk.label) === activePomoKey) && !goalUnder(lines, tk.line)) {
        this.askGoal(file, tk.label, tk.line);
      }
    }
  }

  askGoal(file, label, line = null) {
    const asking = (this._goalAsking ||= new Set()), key = workKey(label);
    if (asking.has(key)) return;
    asking.add(key);
    new GoalModal(this.app, label, async (goal) => {
      asking.delete(key);
      if (!goal) {
        await this.editTasks(file.path, [key], toTodo, { filter: (i) => i.doing, hint: line });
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
  async widgetActiveUsage(opts = {}) { return detectActiveWidgetUsage(this, opts); }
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

  queueClock(file, keys, hints = null) {
    this._clockKeys = new Set([...(this._clockKeys || []), ...keys]);
    if (hints && typeof hints === "object") {
      this._clockHints = { ...(this._clockHints || {}), ...hints };
    }
    clearHostTimeout(this._clockTimer);
    this._clockTimer = setHostTimeout(() => this.flushClock(file).catch((e) => console.error("[螺旋日程] 写回实际时段失败", e)), 1500);
  }

  async flushClock(file, tries = 0) {
    const keys = [...(this._clockKeys || [])];
    const hints = this._clockHints || {};
    if (!keys.length) return;
    this._clockKeys = new Set();
    this._clockHints = {};
    const wrote = await this.journalQueue.enqueue(file, async () => {
      const dayKey = this.journalKey(file) || file.basename;
      const work = (this.settings.workLog || {})[dayKey] || {};
      const auto = this.autoKeys(dayKey);
      const base = await this.readJournal(file);
      let text = base;
      for (const k of keys) {
        const segs = isAutoKey(k, auto) ? [] : (work[k] || []).filter((s) => s[1] != null);
        if (segs.length) text = this.autoClock(text, k, segs, hints[k] || {});
      }
      return this._writeJournalUnlocked(file, base, text);
    }, { tag: "flush-clock" });

    if (!wrote) {
      const pendingKeys = this._clockKeys || (this._clockKeys = new Set());
      for (const k of keys) pendingKeys.add(k);
      const pendingHints = this._clockHints || (this._clockHints = {});
      for (const [k, v] of Object.entries(hints)) {
        if (!(k in pendingHints)) pendingHints[k] = v;
      }
      if (tries < 3) this._clockTimer = setHostTimeout(() => this.flushClock(file, tries + 1).catch(() => {}), 2000);
    }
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

  journalView(file) { return findJournalSourceView(this, file); }
  async readJournal(file) { return readJournalContent(this, file); }
  async _writeJournalUnlocked(file, base, next) { return writeJournalUnlocked(this, file, base, next); }
  async writeJournal(file, base, next) { return writeJournalContent(this, file, base, next); }

  autoClock(text, key, segs, opts = {}) {
    return upsertAutoClockLine(text, key, segs, this.settings, opts);
  }

  // ---- Views, Embeds, Journal Policy & Startup ----

  views() {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v) => v instanceof SpiralView);
  }

  spiralEmbedDate(file) {
    if (!isVaultFile(file) || file.extension !== "md" || !inJournalDir(file.path, this.settings.folder, this.settings.format)) return null;
    const date = OB.moment(this.journalKey(file), this.settings.format, true);
    return date.isValid() ? date.startOf("day") : null;
  }

  registerSpiralEmbeds() { registerSpiralEmbedsPlugin(this); }
  journalDayCutoff() { return journalDayCutoff(this.settings); }
  today() { return getTodayMoment(this); }
  journalPath(m) { return getJournalPath(this, m); }
  journalKey(file) { return getJournalKey(this, file); }
  journalDetect() { return detectAndSyncJournalConfig(this); }
  journalSeed(d) { return getJournalSeed(this, d); }
  getOwnJournalPolicy() { return getOwnSpiralJournalPolicy(this); }
  getJournalPolicy() { return getEffectiveJournalPolicy(this); }
  async applySharedJournalPolicy(policy, opts = {}) { return applySharedSpiralJournalPolicy(this, policy, opts); }
  async updateJournalPolicy(patch = {}) { return updateSpiralJournalPolicy(this, patch); }
  async promptJournalPolicyIfNeeded(opts = {}) { return promptSpiralJournalPolicyIfNeeded(this, opts); }
  async journalInitialContent(d, path = "") { return buildJournalInitialContent(this, d, path); }
  async ensureToday() { return ensureTodayJournal(this); }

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

  async openToday(reuse = false) { return openTodayJournal(this, reuse); }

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
    if (!inJournalDir(f.path, this.settings.folder, this.settings.format)) {
      if (this._mirrorSources?.has(f.path)) {
        this.pastDayCache?.clear?.();
        const tf = this.todayFile();
        if (tf) {
          const { content } = await this.readEffectiveJournal(tf, { live: true });
          const prev = this.states.get(tf.path);
          this.observe(tf, content, true);
          this.enforce(tf, content, prev).catch((e) => console.error("[螺旋日程] 规则执行失败", e));
        }
        if (this.statusEl) this.refreshCapacity();
        this.refresh();
      }
      return;
    }
    const { content } = await this.readEffectiveJournal(f, { live: false });
    const prev = this.states.get(f.path);
    this.observe(f, content, true);
    this.enforce(f, content, prev).catch((e) => console.error("[螺旋日程] 规则执行失败", e));
    if (this.statusEl && f.path === this.journalPath(this.today())) this.refreshCapacity();
    if (this.views().some((v) => v.path() === f.path) || [...(this.spiralEmbeds || [])].some((embed) => embed.sourcePath === f.path)) {
      this.refresh();
    }
  }

  observe(file, content, record) {
    const prev = this.states.get(file.path);
    const nowM = OB.moment();
    const now = normalize(nowM.hours() * 60 + nowM.minutes(), this.settings);
    const dayKey = this.journalKey(file) || file.basename;
    const isToday = dayKey === this.today().format(this.settings.format);
    const activePomo = this.settings.pomodoro?.active;
    const liveView = isToday && activePomo && activePomo.dayKey === dayKey && activePomo.task?.key && typeof this.journalView === "function"
      ? this.journalView(file)
      : null;
    const liveItems = liveView?.editor ? parseJournal(liveView.editor.getValue(), this.settings) : null;
    const res = reconcileObservedTiming({
      content,
      cfg: this.settings,
      prev,
      workLog: (this.settings.workLog ||= {}),
      doneTimes: (this.settings.doneTimes ||= {}),
      dayKey,
      isToday,
      record,
      now,
      nowMs: Date.now(),
      auto: isToday ? this.autoKeys(dayKey) : new Set(),
      activePomo,
      liveItems,
      pomoModalTask: this._pomoModalTask,
    });
    this.states.set(file.path, res.cur);
    if (res.renamedPomo && this.settings.pomodoro?.active?.task) {
      this.settings.pomodoro.active.task.key = res.renamedPomo[1];
      this.settings.pomodoro.active.task.label = res.renamedPomo[1];
    }
    if (res.clearActivePomo && this.settings.pomodoro) {
      this.settings.pomodoro.active = null;
    }
    if (res.clockKeys.length) this.queueClock(file, res.clockKeys, res.clockHints);
    if (res.changed) this.saveSoon();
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
    stopSteamLogWatcher(this);
    this.refresh?.cancel?.();
    this.stopWidgetInbox?.();
    for (const embed of this.spiralEmbeds || []) embed.unload();
    clearHostTimeout(this._reloadT);
    clearHostTimeout(this._widgetBootT);
    clearHostTimeout(this._startupTimer);
    clearHostTimeout(this._gameBootTimer);
    clearHostTimeout(this._updateCheckTimer);
    clearHostTimeout(this._inboxRefreshT);
    clearHostTimeout(this._nqTimer);
    clearHostTimeout(this._clockTimer);
    clearHostTimeout(this._minuteTimer);
    if (typeof document !== "undefined") {
      document.querySelectorAll(".naut-dot-tip").forEach((el) => el.remove());
      if (document.body) {
        for (const k in COLORS) document.body.style.removeProperty(`--naut-c-${k}`);
      }
    }
    if (this._ai) this.saveAiCacheSync(this._ai);
  }
}

export { SETTINGS_SCHEMA_VERSION };
