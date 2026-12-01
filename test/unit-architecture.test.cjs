const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { ROOT_DIR, loadBuiltBundle } = require("./helpers.cjs");

(async () => {
  const [
    i18n,
    caps,
    contracts,
    pluginApiMod,
    agentDeckMod,
    queueMod,
    settingsMod,
    constantsMod,
  ] = await Promise.all([
    import(pathToFileURL(path.join(ROOT_DIR, "src/i18n/index.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/host/capabilities.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/protocol/contracts.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/protocol/plugin-api.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/protocol/agent-deck.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/storage/journal-queue.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/storage/settings-store.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/constants.js")).href),
  ]);
  const { HostAdapter } = loadBuiltBundle(path.join(ROOT_DIR, "main.js")).core;

  // 1. Runtime i18n locale switching (static key parity & missing-key checks live in scripts/lint-arch.mjs)
  i18n.setLocale("zh-CN");
  assert.equal(i18n.isZh(), true);
  assert.equal(i18n.T("中文", "English"), "中文");
  i18n.setLocale("en-US");
  assert.equal(i18n.isZh(), false);
  assert.equal(i18n.T("中文", "English"), "English");
  console.log("PASS i18n runtime locale switching & T() fallback verified");

  // 2. HostAdapter capabilities & Obsidian Mobile graceful degradation (no require/fs/os)
  const mobileHost = new HostAdapter({
    platform: { isDesktopApp: false, isMacOS: false },
    nodeRequire: null,
  });
  assert.equal(mobileHost.capabilities.desktop, false);
  assert.equal(mobileHost.capabilities.macDesktop, false);
  assert.equal(mobileHost.capabilities.mobile, true);
  assert.equal(mobileHost.capabilities.hasFs, false);
  assert.equal(mobileHost.capabilities.macCalendar, false);
  assert.equal(mobileHost.capabilities.widgets, false);
  assert.equal(mobileHost.capabilities.gameTracking, false);
  assert.equal(mobileHost.capabilities.localAiScan, false);
  assert.equal(mobileHost.pathJoin("日记", "2026-11-28.md"), "日记/2026-11-28.md");
  assert.equal(mobileHost.pathDirname("日记/2026-11-28.md"), "日记");
  assert.equal(mobileHost.pathBasename("日记/2026-11-28.md", ".md"), "2026-11-28");
  assert.equal(mobileHost.appCacheDir(), "");
  assert.equal(mobileHost.appDataDir(), "");
  assert.equal(mobileHost.openAppleCalendarApp(), false);
  assert.equal(mobileHost.playMacSound("Pop"), false);
  assert.equal((await mobileHost.pollMacGames("steamapps", "Steam")).size, 0);
  assert.equal(await mobileHost.readGzipJson("x.gz"), null);
  assert.equal(await mobileHost.writeGzipJsonAtomic("x.gz", "{}"), false);
  assert.equal(await mobileHost.writeClipboard("hello"), false);
  assert.deepEqual(caps.createHostCapabilities({ platform: { isDesktopApp: true, isMacOS: false }, nodeRequire: () => null }).desktop, true);
  console.log("PASS HostAdapter capabilities & mobile degradation (zero bare require crashes)");

  // 3. JournalWriteQueue per-file serialization + cross-file concurrency + error isolation
  const q = new queueMod.JournalWriteQueue();
  const events = [];
  let sharedDoc = "0";
  const p1 = q.enqueue("日记/2026-11-28.md", async () => {
    const cur = sharedDoc;
    events.push("start-1");
    await new Promise((r) => setTimeout(r, 15));
    sharedDoc = `${cur}->1`;
    events.push("end-1");
    return sharedDoc;
  }, { tag: "t1" });
  const pFail = q.enqueue("日记/2026-11-28.md", async () => {
    events.push("start-fail");
    throw new Error("simulated write failure");
  }, { tag: "fail" }).catch((e) => e.message);
  const p2 = q.enqueue("日记/2026-11-28.md", async () => {
    const cur = sharedDoc;
    events.push("start-2");
    sharedDoc = `${cur}->2`;
    events.push("end-2");
    return sharedDoc;
  }, { tag: "t2" });
  const pOther = q.enqueue("日记/2026-11-27.md", async () => {
    events.push("other-file");
    return "ok";
  }, { tag: "other" });

  assert.equal(q.isLocked("日记/2026-11-28.md"), true);
  assert.equal(q.pendingCount("日记/2026-11-28.md"), 3);
  const [r1, rFail, r2, rOther] = await Promise.all([p1, pFail, p2, pOther]);
  await q.flushAll();
  assert.equal(r1, "0->1");
  assert.equal(rFail, "simulated write failure");
  assert.equal(r2, "0->1->2");
  assert.equal(rOther, "ok");
  assert.equal(q.pendingCount(), 0);
  assert.ok(events.indexOf("end-1") < events.indexOf("start-fail"));
  assert.ok(events.indexOf("start-fail") < events.indexOf("start-2"));
  assert.ok(events.indexOf("other-file") < events.indexOf("end-1"), "different file executes in parallel without waiting for lock on today");
  console.log("PASS JournalWriteQueue per-file FIFO serialization & cross-file parallelism");

  // 4. SettingsStore v1 -> v2 lossless migration + DISK_COMPAT external compatibility
  i18n.setLocale("zh");
  const defaults = constantsMod.createDefaults();
  const store = new settingsMod.SettingsStore(defaults);
  const legacyV1 = {
    dayStart: 8,
    dayEnd: 27,
    folder: "DailyNotes",
    format: "YYYY_MM_DD",
    agentStatus: false,
    autoLogState: { legacy: true }, // in REMOVED_SETTINGS
    focusMinutes: 25,               // in REMOVED_SETTINGS
    secrets: { "nautilus-spiral-discord-webhook": "https://discord.com/api/webhooks/1/abc" },
    reviewReasons: { "2026_11_28|Task": "scope" },
    workLog: { "2026_11_28": { Task: [[600, 630]] } },
    pomodoroHistory: { "2026_11_28": [{ start: 1, end: 2, minutes: 25 }] },
    welcomeGuideVersion: "2.6.20",
    updateCheck: false,
    updateCheckLastAt: 1700000000000,
    updateSkippedVersion: "2.7.1",
  };
  const mig = store.load(legacyV1, defaults);
  assert.equal(mig.meta.migratedFromSchema, 1);
  assert.equal(mig.meta.needsSave, true);
  assert.equal(mig.meta.legacyWebhook, "https://discord.com/api/webhooks/1/abc");
  assert.equal(store.config.dayStart, 8);
  assert.equal(store.config.dayCutoff, 3, "dayCutoff backfilled from dayEnd > 24 when omitted in v1");
  assert.equal(store.config.agentStatus, false, "preserves agentStatus for Agent Deck");
  assert.equal(store.config.updateCheck, false, "updateCheck preference stays in config");
  assert.equal(store.state.updateCheckLastAt, 1700000000000, "updateCheckLastAt lives in state");
  assert.equal(store.state.updateSkippedVersion, "2.7.1", "updateSkippedVersion lives in state");
  assert.deepEqual(store.state.reviewReasons, { "2026_11_28|Task": "scope" });
  assert.equal("autoLogState" in store.settings, false);
  assert.equal("focusMinutes" in store.settings, false);
  assert.equal(store.settings.config.folder, "DailyNotes");
  assert.equal(store.settings.state.welcomeGuideVersion, "2.6.20");
  store.settings.dayBounds = { "2026_11_28": { start: 480 } };
  assert.equal(store.state.dayBounds["2026_11_28"].start, 480);

  const diskPayload = settingsMod.serializeSettingsPayload(store.settings, defaults);
  assert.equal(diskPayload.schemaVersion, 2);
  assert.equal(diskPayload.config.folder, "DailyNotes");
  assert.deepEqual(diskPayload.state.dayBounds, { "2026_11_28": { start: 480 } });
  assert.equal(diskPayload.dayCutoff, 3, "top-level compat dayCutoff preserved");
  assert.equal(diskPayload.agentStatus, false, "top-level compat agentStatus preserved");
  assert.ok(Array.isArray(diskPayload.customSchedulePresets), "top-level compat customSchedulePresets preserved for outline-journal-app");
  assert.deepEqual(diskPayload.workLog, { "2026_11_28": { Task: [[600, 630]] } });
  const roundTrip = settingsMod.migrateSettingsPayload(diskPayload, defaults);
  assert.equal(roundTrip.meta.migratedFromSchema, 2);
  assert.equal(roundTrip.config.dayCutoff, 3);
  assert.deepEqual(roundTrip.state.workLog, legacyV1.workLog);

  const legacyAutoStore = new settingsMod.SettingsStore(defaults);
  const autoMig = legacyAutoStore.load({ autoCreateJournal: false }, defaults);
  assert.equal(autoMig.meta.needsSave, true);
  assert.equal(legacyAutoStore.config.journalPolicy.mode, "manual", "legacy autoCreateJournal: false migrates to journalPolicy.mode=manual");
  assert.equal("autoCreateJournal" in legacyAutoStore.settings, false, "autoCreateJournal stripped from live settings");
  const autoDisk = settingsMod.serializeSettingsPayload(legacyAutoStore.settings, defaults);
  assert.equal("autoCreateJournal" in autoDisk.config, false, "autoCreateJournal stripped from serialized config");
  console.log("PASS SettingsStore v1->v2 lossless migration, config/state separation & disk compat verified");

  // 5. Protocol contracts & ReadOnlySnapshotAgentDeckAdapter (standalone non-Obsidian client)
  const snap = agentDeckMod.buildAgentDeckReadOnlySnapshot({
    usageStore: {
      days: { "2026_11_28": { wall: 45, agent: 90, out: 5000, by: { codex: { wall: 45, segs: [[600, 645]] } } } },
      agents: { codex: { id: "codex", short: "Codex", color: "#525663" } },
      enabledAgents: ["codex"],
    },
    autoLogState: { "2026_11_28": { "sid-1": { key: "🤖 **codex -> 实现协议层**", path: "日记/2026-11-28.md" } } },
    taskBindings: { "c:sid-2": { sid: "sid-2", blockId: "nw-abc", path: "日记/2026-11-28.md" } },
    sessionMeta: { "sid-2": { state: "wait", turns: 4 } },
    journalPolicy: { configured: true, mode: "manual" },
    dateNow: new Date(2026, 10, 28, 12, 0, 0),
  });
  const readOnlyDeck = new agentDeckMod.ReadOnlySnapshotAgentDeckAdapter(snap);
  assert.equal(readOnlyDeck.isAvailable(), true);
  assert.equal(readOnlyDeck.getMode(), "readonly-snapshot");
  assert.equal(readOnlyDeck.getSessionState("sid-2"), "wait");
  assert.equal(readOnlyDeck.getJournalBindings("2026-11-28", "日记/2026-11-28.md").get("sid-2").blockId, "nw-abc");
  assert.equal(agentDeckMod.extractAutoKeysFromState(readOnlyDeck.getDayState("2026-11-28")).has("🤖 codex -> 实现协议层"), true);

  assert.equal(contracts.formatLogicalToday(new Date(2026, 10, 28, 2, 30, 0).getTime(), 4, "YYYY-MM-DD"), "2026-11-27");
  assert.deepEqual(contracts.extractAdClockIds("- ⏱ 09:00–09:30 <!-- ad-clock:ab12cd34 -->"), ["ab12cd34"]);
  assert.equal(contracts.extractBlockId("- TODO 测协议 ^nw-123456"), "nw-123456");
  assert.equal(contracts.validateWidgetSnapshot({
    schemaVersion: 1, vault: "Test", today: "2026-11-28", dayCutoff: 4, bounds: { start: 480, end: 1440 }, todo: { total: 0, rows: [] }, planPath: "Plan.md",
  }).ok, true);
  assert.equal(contracts.normalizeWidgetInboxCommand({ kind: "unknown", text: "x" }), null);
  assert.equal(contracts.normalizeWidgetInboxCommand({ kind: "main", text: "Task", done: 1, day: "2026-11-28" }).done, true);
  console.log("PASS protocol contracts (today/widgets/markers) & ReadOnlySnapshotAgentDeckAdapter verified");

  // 6. Public/Local entrypoint boundary verification on built bundles
  const publicBundle = loadBuiltBundle(path.join(ROOT_DIR, "main.js"));
  assert.equal("REVIEW_RE" in publicBundle.core, false, "public build omits local REVIEW_RE export");
  assert.equal(typeof publicBundle.core.buildSpiralScene, "function");
  assert.equal(typeof publicBundle.core.JournalWriteQueue, "function");
  assert.equal(typeof publicBundle.core.SettingsStore, "function");
  const localPath = path.join(ROOT_DIR, ".build/local/main.js");
  if (fs.existsSync(localPath)) {
    const localBundle = loadBuiltBundle(localPath);
    assert.equal(Object.prototype.toString.call(localBundle.core.REVIEW_RE), "[object RegExp]", "local build exposes REVIEW_RE via src/entry-local.js");
    assert.equal(localBundle.core.REVIEW_RE.test("复习卡片 10 张"), true);
    assert.equal(localBundle.core.DEFAULTS.askVia, "dialog", "local build applies LOCAL_DEFAULTS cleanly");
  }
  console.log("PASS public vs local build entrypoint separation verified");

  // 7. Versioned plugin.api (v1) & buildPomodoroSummary contract
  assert.equal(pluginApiMod.PLUGIN_API_VERSION, 1);
  const nowMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const activeTaskSum = pluginApiMod.buildPomodoroSummary({
    active: { start: nowMs - 10 * 60e3, end: nowMs + 15 * 60e3, minutes: 25, task: { key: "写周报", label: "写周报" } },
  }, nowMs);
  assert.deepEqual(activeTaskSum, {
    label: "写周报",
    minutes: 25,
    remainingMin: 15,
    start: nowMs - 10 * 60e3,
    end: nowMs + 15 * 60e3,
    taskKey: "写周报",
    isIndependent: false,
  });
  const indepSum = pluginApiMod.buildPomodoroSummary({
    active: { start: nowMs - 5 * 60e3, end: nowMs + 10 * 60e3, minutes: 15, task: null, label: "专注评审" },
  }, nowMs);
  assert.equal(indepSum.isIndependent, true);
  assert.equal(indepSum.label, "专注评审");
  assert.equal(pluginApiMod.buildPomodoroSummary({ active: { end: nowMs - 1000, minutes: 25 } }, nowMs), null);

  const mockPlugin = {
    settings: { ...constantsMod.createDefaults(), dayCutoff: 4, pomodoro: { active: { start: nowMs - 60e3, end: nowMs + 14 * 60e3, minutes: 15, task: { key: "T", label: "T" } } } },
    store: { config: { folder: "日记" }, state: { dayBounds: {} } },
    host: { capabilities: { desktop: true, terminalLaunch: true } },
    _pomoModalTask: { dayKey: "2026_11_28", key: "T" },
    today: () => ({ format: () => "2026_11_28" }),
    journalPath: () => "日记/2026_11_28.md",
    journalDetect: () => ({ folder: "日记", format: "YYYY_MM_DD" }),
    journalInitialContent: async () => "",
    getJournalPolicy: () => ({ configured: true, mode: "auto" }),
    updateJournalPolicy: async (p) => p,
    ensureToday: async () => null,
    openToday: async () => {},
    startPomodoro: async () => null,
    stopPomodoro: async () => null,
    activate: async () => null,
    clientBridge: { snapshot: async () => ({ schemaVersion: 1 }), applyCommand: async () => true },
  };
  const api = pluginApiMod.createNautilusSpiralApi(mockPlugin, { schemaVersion: 2 });
  assert.equal(api.version, 1);
  assert.equal(api.schemaVersion, 2);
  for (const m of pluginApiMod.PLUGIN_API_METHODS) {
    assert.equal(typeof api[m], "function", `plugin.api must expose ${m}()`);
  }
  assert.equal(api.dayCutoff(), 4);
  assert.equal(api.todayPath(), "日记/2026_11_28.md");
  assert.equal(api.isPomodoroModalOpen(), true);
  assert.equal(api.getPomodoroSummary(nowMs).remainingMin, 14);
  assert.equal(api.parseJournal("- TODO 测 API 10m").length, 1);
  console.log("PASS versioned plugin.api (v1) & buildPomodoroSummary verified");

  // 8. Windows cross-platform capabilities & pure host helpers
  assert.equal(caps.resolvePlatformName({ isWin: true, isDesktopApp: true }, "darwin"), "win32");
  assert.equal(caps.resolvePlatformName({ isMacOS: false, isDesktopApp: true }, "darwin"), "linux");
  const winCaps = caps.createHostCapabilities({ platform: { isWin: true, isDesktopApp: true }, nodeRequire: require });
  assert.equal(winCaps.platform, "win32");
  assert.equal(winCaps.windows, true);
  assert.equal(winCaps.macDesktop, false);
  assert.equal(winCaps.macCalendar, false);
  assert.equal(winCaps.terminalLaunch, true);
  assert.equal(winCaps.gameTracking, true);
  assert.equal(winCaps.localAudioFile, true);
  assert.equal(caps.buildTerminalResumeCommand("codex", "abc-123", "D:\\work\\repo", "win32"), 'cd /d "D:\\work\\repo" && codex resume abc-123');
  assert.equal(caps.buildTerminalResumeCommand("claude", "abc-123", "/tmp/a'b", "darwin"), "cd '/tmp/a'\\''b' && claude --resume abc-123");
  assert.deepEqual(caps.buildWindowsTerminalArgs("codex resume 1", "D:\\repo"), {
    wtArgs: ["-d", "D:\\repo", "cmd", "/k", "codex resume 1"],
    cmdArgs: ["/c", "start", "", "/D", "D:\\repo", "cmd", "/k", "codex resume 1"],
  });
  assert.deepEqual(caps.buildWindowsTerminalArgs("codex resume 1", ""), {
    wtArgs: ["cmd", "/k", "codex resume 1"],
    cmdArgs: ["/c", "start", "", "cmd", "/k", "codex resume 1"],
  });
  const winGames = caps.matchGameProcesses([
    "D:\\SteamLibrary\\steamapps\\common\\Elden Ring\\Game\\eldenring.exe",
    "/Users/x/Library/Application Support/Steam/steamapps/common/Hades/Hades.app",
    "C:\\Program Files\\Minecraft\\Minecraft.exe",
  ], "steamapps/common, Minecraft");
  assert.deepEqual([...winGames].sort(), ["Elden Ring", "Hades", "Minecraft"]);
  assert.deepEqual(caps.parseDshPortLines("8432\r\n8432\r\nbogus\r\n9001\n", "win32"), [8432, 9001]);
  assert.deepEqual(caps.parseDshPortLines("DeepSeek 123 user 10u IPv4 0t0 TCP 127.0.0.1:8123 (LISTEN)\nnode 99 IPv4 TCP *:3000 (LISTEN)", "darwin"), [8123]);
  console.log("PASS Windows cross-platform capabilities, terminal args, Steam paths, and DSH port parsers verified");

  // 9. Duck-typed Obsidian file/view guards (static instanceof OB.* guard lives in eslint.config.mjs)
  const { isVaultFile, isMarkdownView } = publicBundle.core;
  assert.equal(typeof isVaultFile, "function");
  assert.equal(typeof isMarkdownView, "function");
  assert.equal(isVaultFile(new publicBundle.OB.TFile("日记/2026_11_28.md")), true);
  assert.equal(isVaultFile({ path: "日记/2026_11_28.md", extension: "md" }), true, "cross-realm file-like object passes");
  assert.equal(isVaultFile({ path: "日记", children: [] }), false, "folder-like object rejected");
  assert.equal(isVaultFile({ path: "foo" }), false, "missing extension rejected");
  assert.equal(isMarkdownView({ getMode: () => "source", editor: {}, file: { path: "a.md", extension: "md" } }), true);
  assert.equal(isMarkdownView({ getMode: () => "source", editor: {}, file: null }), false);
  console.log("PASS obsidian-guards duck-typing runtime checks verified");

  // 10. Explicit HostAdapter contract + custom non-Obsidian mock host & URL scheme injection
  const desktopHostRes = contracts.validateHostAdapter(mobileHost);
  assert.equal(desktopHostRes.ok, true, `mobile HostAdapter must satisfy HOST_ADAPTER_METHODS: ${JSON.stringify(desktopHostRes)}`);

  const ojHost = new HostAdapter({
    platform: { isDesktopApp: true, isWin: true, isMacOS: false },
    nodeRequire: null,
    urlScheme: "outline-journal://nautilus-open",
  });
  assert.equal(contracts.validateHostAdapter(ojHost).ok, true);
  assert.equal(ojHost.openUrlScheme(), "outline-journal://nautilus-open");
  assert.equal(mobileHost.openUrlScheme(), "obsidian://nautilus-open");

  const pureMockCaps = caps.createHostCapabilities({
    platform: { isDesktopApp: true, isWin: false, isMacOS: true },
    nodeRequire: null,
  });
  const pureMockHost = { capabilities: pureMockCaps };
  for (const m of contracts.HOST_ADAPTER_METHODS) {
    pureMockHost[m] = () => (m === "openUrlScheme" ? "outline-journal://nautilus-open" : null);
  }
  const mockCheck = contracts.validateHostAdapter(pureMockHost);
  assert.equal(mockCheck.ok, true, `pure zero-Obsidian mock host failed validation: ${JSON.stringify(mockCheck)}`);
  assert.equal(pureMockHost.openUrlScheme(), "outline-journal://nautilus-open");
  const badHostCheck = contracts.validateHostAdapter({ capabilities: {} });
  assert.equal(badHostCheck.ok, false);
  assert.ok(badHostCheck.missingMethods.length > 0 && badHostCheck.missingCapabilities.length > 0);
  console.log("PASS HostAdapter contract & pure zero-Obsidian mock host validation verified");

  // 11. Active widget gating: only export widgets.json / write ^nw-* when installed AND actively used
  {
    const makeWidgetPlugin = ({
      appInstalled = true,
      state = null,
      pgrepCode = 1,
      macDesktop = true,
      inboxFiles = {},
    } = {}) => {
      const writes = { json: [], journal: 0, reload: 0, inboxStarted: 0, inboxStopped: 0 };
      const host = {
        capabilities: { ...pureMockCaps, macDesktop, widgets: true },
        isMacDesktop: () => macDesktop,
        expandHome: (p) => p.replace(/^~/, "/Users/mock"),
        pathExists: (p) => appInstalled && p === "/Users/mock/Applications/NautilusWidgets.app",
        pathJoin: (...parts) => parts.join("/"),
        readJsonFile: async (p) => {
          if (p.endsWith("/widget-state.json")) return state;
          const name = path.basename(p);
          return inboxFiles[name] || null;
        },
        readdir: async () => Object.keys(inboxFiles),
        unlink: async (p) => { delete inboxFiles[path.basename(p)]; },
        readTextFile: async () => "",
        writeTextFile: async (p, text) => { writes.json.push({ path: p, text }); },
        run: async (_cmd, _args) => ({ code: pgrepCode, stdout: "", stderr: "" }),
        triggerWidgetReload: () => { writes.reload++; },
      };
      const jf = new publicBundle.OB.TFile("日记/2026_12_01.md");
      let journalText = "- TODO [#A] 主线测试 30m\n- DOING 10:00 在做测试 20m\n";
      const p = Object.create(publicBundle.Plugin.prototype);
      p.setHost(host);
      p.settings = { ...constantsMod.DEFAULTS, widgets: true, format: "YYYY_MM_DD", folder: "日记", widgetPlan: "Plan.md" };
      p.app = {
        vault: {
          getName: () => "TestVault",
          getAbstractFileByPath: (target) => (target === jf.path ? jf : null),
          getMarkdownFiles: () => [],
        },
      };
      p.today = () => ({
        format: () => "2026_12_01",
        clone: () => ({ subtract: () => ({ format: () => "2026_11_30" }) }),
      });
      p.journalPath = () => jf.path;
      p.todayFile = () => jf;
      p.journalView = () => null;
      p.autoKeys = () => new Set();
      p.readLiveContent = async () => journalText;
      p.writeJournal = async (_file, _prev, next) => { journalText = next; writes.journal++; return true; };
      p.mainHistory = () => [];
      p.createPlan = async () => null;
      p.todoScan = async () => [];
      p.refreshCapacity = () => {};
      p.widgetApply = async () => true;
      p.widgetDir = () => "/tmp/mock-nautilus-widgets";
      p.ensureWidgetInbox = () => { writes.inboxStarted++; };
      p.stopWidgetInbox = () => { writes.inboxStopped++; };
      p.widgetReload = () => { writes.reload++; };
      return { p, writes, getJournalText: () => journalText };
    };

    // Case A: app not installed -> inactive, no writes
    const caseA = makeWidgetPlugin({ appInstalled: false });
    assert.deepEqual(JSON.parse(JSON.stringify(await caseA.p.widgetActiveUsage())), {
      installed: false, active: false, needsBlockIds: false, kinds: [], reason: "not-installed",
    });
    await caseA.p.widgetTick();
    assert.equal(caseA.writes.json.length, 0);
    assert.equal(caseA.writes.journal, 0);
    assert.equal(caseA.writes.reload, 0);
    assert.equal(caseA.writes.inboxStopped, 1);

    // Case B: app installed, widget-state.json active=false -> inactive, no writes
    const caseB = makeWidgetPlugin({
      appInstalled: true,
      state: { installed: true, active: false, kinds: [], updatedAt: Date.now() },
    });
    assert.equal((await caseB.p.widgetActiveUsage()).active, false);
    await caseB.p.widgetTick();
    assert.equal(caseB.writes.json.length, 0);
    assert.equal(caseB.writes.journal, 0);
    assert.equal(caseB.writes.inboxStarted, 1);

    // Case C: only "todo" widget active -> exports widgets.json, does NOT append ^nw-* block IDs
    const caseC = makeWidgetPlugin({
      appInstalled: true,
      state: { installed: true, active: true, kinds: ["todo"], updatedAt: Date.now() },
    });
    const usageC = await caseC.p.widgetActiveUsage();
    assert.equal(usageC.active, true);
    assert.equal(usageC.needsBlockIds, false);
    await caseC.p.widgetTick();
    assert.equal(caseC.writes.json.length, 1);
    assert.equal(caseC.writes.journal, 0);
    assert.equal(/\^nw-/.test(caseC.getJournalText()), false);
    assert.equal(caseC.writes.reload, 1);

    // Case D: "main" widget active -> exports widgets.json AND appends ^nw-* block IDs
    const caseD = makeWidgetPlugin({
      appInstalled: true,
      state: { installed: true, active: true, kinds: ["main"], updatedAt: Date.now() },
    });
    const usageD = await caseD.p.widgetActiveUsage();
    assert.equal(usageD.active, true);
    assert.equal(usageD.needsBlockIds, true);
    await caseD.p.widgetTick();
    assert.equal(caseD.writes.json.length, 1);
    assert.equal(caseD.writes.journal, 1);
    assert.equal(/\^nw-[a-z0-9]+/.test(caseD.getJournalText()), true);
    assert.equal(caseD.writes.reload, 1);

    // Case E: no widget-state.json yet, pgrep exit 1 -> idle; pgrep exit 0 -> active
    const caseEIdle = makeWidgetPlugin({ appInstalled: true, state: null, pgrepCode: 1 });
    assert.equal((await caseEIdle.p.widgetActiveUsage()).active, false);
    const caseEActive = makeWidgetPlugin({ appInstalled: true, state: null, pgrepCode: 0 });
    assert.equal((await caseEActive.p.widgetActiveUsage()).active, true);

    // Case F: inbox refresh command wakes tracking immediately even without widget-state.json
    const caseF = makeWidgetPlugin({
      appInstalled: true,
      state: null,
      pgrepCode: 1,
      inboxFiles: { "refresh-1.json": { kind: "refresh" } },
    });
    assert.equal((await caseF.p.widgetActiveUsage()).active, false);
    await caseF.p.widgetInbox();
    assert.equal(caseF.writes.json.length, 1);
    assert.equal(caseF.writes.journal, 1);
    console.log("PASS active widget gating (installed + mounted/used, kinds-scoped ^nw-* IDs, inbox wakeup) verified");
  }

  // 7. Widget block ID transaction guard: normal typing redirects around hidden tail, undo/redo/delete pass untouched
  {
    const esbuild = require("esbuild");
    const os = require("node:os");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-widget-dom-"));
    try {
      const built = await esbuild.build({
        entryPoints: [path.join(ROOT_DIR, "src/editor/widget-id-dom.js")],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        plugins: [
          {
            name: "stub-obsidian",
            setup(b) {
              b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
              b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "module.exports = { Plugin: class {}, TFile: class {}, MarkdownView: class {}, Platform: {} };" }));
            },
          },
        ],
      });
      const modPath = path.join(tmpDir, "widget-id-dom.cjs");
      fs.writeFileSync(modPath, built.outputFiles[0].text, "utf8");
      const { createWidgetIdHideExtension } = require(modPath);
      let capturedFilter = null;
      const cmViewStub = {
        Decoration: { replace: (spec) => ({ range: (from, to) => ({ from, to, spec }) }), set: (ranges) => ranges },
        EditorView: { decorations: { from: () => ({}) }, atomicRanges: { of: () => ({}) } },
      };
      const cmStateStub = {
        StateField: { define: (cfg) => cfg },
        EditorState: { transactionFilter: { of: (fn) => { capturedFilter = fn; return fn; } } },
      };
      const fakePlugin = {
        host: {
          safeNode: (id) => (id === "@codemirror/view" ? cmViewStub : id === "@codemirror/state" ? cmStateStub : null),
        },
      };
      const exts = createWidgetIdHideExtension(fakePlugin);
      assert.equal(exts.length, 2);
      assert.equal(typeof capturedFilter, "function");

      const docStr = "- [ ] Demo ^nw-abc123";
      const idStart = docStr.indexOf(" ^nw-");
      const makeTr = (insert, userEvent = null) => ({
        docChanged: true,
        startState: {
          doc: {
            length: docStr.length,
            lineAt: () => ({ from: 0, to: docStr.length, text: docStr }),
          },
          selection: { main: { empty: true, head: idStart + 3 } },
        },
        changes: {
          iterChanges: (cb) => cb(idStart + 3, idStart + 3, 0, 0, { toString: () => insert }),
        },
        isUserEvent: (ev) => userEvent === ev,
      });

      const typedTr = makeTr("x", "input.type");
      const redirected = capturedFilter(typedTr);
      assert.ok(Array.isArray(redirected), "typing inside hidden ^nw- tail should redirect before tail");
      assert.equal(redirected[0].changes.from, idStart);

      for (const ev of ["undo", "redo", "delete"]) {
        const passthroughTr = makeTr("x", ev);
        assert.equal(capturedFilter(passthroughTr), passthroughTr, `${ev} transaction should bypass tail redirect`);
      }
      console.log("PASS widget-id transaction filter undo/redo/delete bypass verified");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
