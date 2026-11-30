const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT_DIR = path.resolve(__dirname, "..");

function walkJsFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJsFiles(abs));
    else if (ent.isFile() && ent.name.endsWith(".js")) out.push(abs);
  }
  return out.sort();
}

(async () => {
  // 1. Strict physical isolation check: src/core, src/i18n, src/protocol contain zero host/DOM/Node/Obsidian imports
  const forbiddenImportRe = /^\s*import\s+[\s\S]*?\s+from\s+["'](?:obsidian|electron|@codemirror\/[^"']+|fs(?:\/promises)?|path|os|child_process|crypto|http|https|zlib|node:[^"']+)["']/m;
  const forbiddenGlobalRe = /\b(?:require\s*\(|document\.|window\.|Buffer\.|process\.(?:env|platform|arch)|child_process)\b/;
  for (const sub of ["src/core", "src/i18n", "src/protocol"]) {
    for (const file of walkJsFiles(path.join(ROOT_DIR, sub))) {
      const rel = path.relative(ROOT_DIR, file);
      const code = fs.readFileSync(file, "utf8");
      assert.equal(forbiddenImportRe.test(code), false, `${rel} must have zero host/Node/Obsidian imports`);
      assert.equal(forbiddenGlobalRe.test(code), false, `${rel} must have zero DOM/Node/require globals`);
    }
  }
  console.log("PASS src/core, src/i18n, and src/protocol strictly isolated from Obsidian/DOM/Node");

  const [
    { setLocale },
    constants,
    journal,
    priority,
    schedule,
    spiralMath,
    spiralScene,
    review,
    pomodoro,
    updateCheck,
    pathUtils,
  ] = await Promise.all([
    import(pathToFileURL(path.join(ROOT_DIR, "src/i18n/index.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/constants.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/journal.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/priority.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/schedule.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/spiral-math.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/spiral-scene.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/review.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/pomodoro.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/update-check.js")).href),
    import(pathToFileURL(path.join(ROOT_DIR, "src/core/path-utils.js")).href),
  ]);

  setLocale("zh");
  const cfg = { ...constants.DEFAULTS, dayStart: 8, dayEnd: 24, dayCutoff: 0, folder: "日记", format: "YYYY-MM-DD" };

  const late = { ...cfg, dayEnd: 28, dayCutoff: 4 };
  const dawnSleep = journal.parseJournal("- 02:46–09:42 😴 睡觉", late)[0];
  assert.deepEqual([dawnSleep.kind, dawnSleep.start, dawnSleep.end], ["event", 166, 582], "sleep crossing 04:00 uses this journal's calendar morning");
  assert.equal(dawnSleep.morningSleep, true, "peer organizers can use the same morning sleep classification");
  const fixedTimeCases = [
    ["- 02:46–09:42 🛏️ 睡眠", 166, 582],
    ["- 2:46am to 9:42am Sleep", 166, 582],
    ["- 02:46–09:42 值班", 1606, 2022],
    ["- 02:46–09:42 睡眠讲座", 1606, 2022],
    ["- 02:46–03:50 睡觉", 1606, 1670],
    ["- 23:00–09:42 睡觉", 1380, 2022],
    ["- 02:46–次日09:42 睡觉", 1606, 2022],
  ];
  for (const [line, start, end] of fixedTimeCases) {
    const [item] = journal.parseJournal(line, late);
    assert.deepEqual([item.start, item.end], [start, end], line);
  }

  // 2. Pure declarative buildSpiralScene ViewModel test (zero DOM / Obsidian / moment)
  const md = [
    "- 09:00-10:00 架构评审",
    "- DONE 10:00-11:00 梳理螺旋数据层 1h",
    "- DOING 11:15 [#A] 实现 buildSpiralScene 2h 50%",
    "- TODO 补充核心单测 30m",
  ].join("\n");
  const items = journal.parseJournal(md, cfg);
  const M = journal.mainOf(md);
  journal.markMain(items, M);
  const orphans = schedule.applyWork(items, cfg, "2026-11-28", 12 * 60, 0, {});
  const plan = schedule.schedule(items, cfg, 12 * 60, 0, {});

  const scene = spiralScene.buildSpiralScene({
    dayKey: "2026-11-28",
    dateShortLabel: "11/28",
    weekdayLabel: "周六",
    items,
    orphans,
    plan,
    cfg: {
      ...cfg,
      showSpiralLabels: "on",
      pomodoro: {
        preset: "25",
        customMinutes: 45,
        active: { id: 1, dayKey: "2026-11-28", start: new Date(2026, 10, 28, 11, 50).getTime(), end: new Date(2026, 10, 28, 12, 15).getTime(), minutes: 25, label: "实现 buildSpiralScene", task: null },
      },
      pomodoroHistory: { "2026-11-28": [{ start: new Date(2026, 10, 28, 10, 0).getTime(), end: new Date(2026, 10, 28, 10, 25).getTime(), minutes: 25 }] },
    },
    bounds: {},
    now: 12 * 60,
    dayRel: 0,
    playing: false,
    aiDay: { wall: 40, agent: 60, out: 12000, segs: [[660, 700]], by: { claude: { wall: 40, segs: [[660, 700]] } }, list: [{ sid: "s1", agent: "claude", min: 40, out: 12000, segs: [[660, 700]] }] },
    gameDay: [[720, 735, "GameA"]],
    containerW: 680,
  });

  assert.equal(scene.bounds.S, 8 * 60);
  assert.equal(scene.bounds.E, 24 * 60);
  assert.ok(scene.tracks.mainPath.length > 0);
  assert.ok(scene.segments.length >= 4, "declarative segments produced");
  assert.ok(scene.agentTrack.arcs.length === 1 && scene.agentTrack.arcs[0].agentKey === "claude");
  assert.ok(scene.gameTrack.length === 1);
  assert.ok(scene.pomodoro.history.length === 1);
  assert.ok(scene.pomodoro.active && scene.pomodoro.active.elapsedD && scene.pomodoro.active.reservedD, "pomodoro active splits elapsed + reserved cleanly");
  assert.equal(scene.showLabels, true);
  assert.ok(scene.labelsLayout.placed.length >= 2, "outer labels placed automatically in ViewModel");
  assert.ok(scene.capacity.demand > 0);
  assert.ok(scene.nowHand && scene.nowHand.x2 != null, "now hand geometry generated");
  assert.ok(scene.ticks.some((tk) => tk.minute > scene.bounds.S1 && tk.minute < scene.bounds.E1 && tk.notch && typeof tk.notch.x1 === "number"), "inner-track hour ticks expose notch geometry");
  assert.equal(scene.ticks.find((tk) => tk.minute === scene.bounds.S1)?.notch, null, "boundary start tick does not add extra notch");
  assert.equal(typeof scene.computeSegments, "function");
  assert.equal(typeof scene.computeGapsAndSlots, "function");
  assert.equal(typeof scene.describeMoment, "function");

  assert.equal(scene.describeMoment(9 * 60 + 30)?.text, "架构评审");
  assert.equal(scene.describeMoment(10 * 60 + 30)?.text, "✓ 梳理螺旋数据层");
  assert.equal(scene.describeMoment(11 * 60 + 30)?.text, "实现 buildSpiralScene");
  assert.equal(spiralScene.describePlaybackMoment(10 * 60 + 30, { items, plan, orphans, hideDone: true })?.text, undefined);
  assert.equal(spiralScene.describePlaybackMoment(15 * 60, { items, plan, orphans })?.text, spiralScene.buildSpiralScene({ dayKey: "2026-11-28", items: [], plan: { free: [[900, 960]], queue: [], suspended: [] }, cfg, bounds: {}, now: 900, dayRel: 0 }).describeMoment(900)?.text);

  const sim = scene.computeSegments(plan, 13 * 60);
  assert.ok(Array.isArray(sim.segments) && sim.segments.length >= 3, "playback recomputeSegments works purely headlessly");

  // 3. Outer label 4-state policy & physical scale compensation
  assert.equal(spiralMath.resolveSpiralLabelPolicy("auto", 340).show, false);
  assert.deepEqual(spiralMath.resolveSpiralLabelPolicy("auto", 400, { dayRel: 0 }), { mode: "auto", show: true, includeDone: false, narrow: true });
  assert.deepEqual(spiralMath.resolveSpiralLabelPolicy("auto", 540), { mode: "auto", show: true, includeDone: true, narrow: false });
  assert.equal(spiralMath.resolveSpiralLabelPolicy("active", 340).show, true);
  assert.equal(spiralMath.resolveSpiralLabelPolicy("active", 340).includeDone, false);
  assert.equal(spiralMath.resolveSpiralLabelPolicy("on", 300).mode, "on");
  assert.equal(spiralMath.resolveSpiralLabelPolicy("off", 900).show, false);
  assert.ok(spiralMath.computeSpiralLabelScale(360, 560) > 1.0, "narrow container compensates physical label font size up");

  // 4. Direct pure module checks (Pomodoro, Review, Journal transforms)
  assert.equal(pomodoro.pomoMinutes({ preset: "15" }), 15);
  assert.equal(pomodoro.pomoMinutes({ preset: "custom", customMinutes: 999 }), 240);
  assert.deepEqual(pomodoro.pomoSplit(600, 625, 610), { elapsed: [600, 610], reserved: [610, 625] });
  assert.equal(pomodoro.pomoFormatLeft(61_000), "01:01");

  const todoLine = "- TODO 重构队列 30m";
  assert.equal(journal.toDoing(todoLine, "09:15"), "- DOING 09:15 重构队列 30m");
  assert.equal(journal.toDone("- DOING 09:15 重构队列 30m", "09:15", "09:45"), "- DONE 09:15-09:45 重构队列 30m");
  assert.equal(journal.toPaused("- DOING 09:15 重构队列 30m"), "- PAUSED 重构队列 30m");
  assert.equal(journal.toTodo("- PAUSED 重构队列 30m"), "- TODO 重构队列 30m");
  assert.equal(priority.toPriority("- TODO 重构队列 30m", "A"), "- TODO [#A] 重构队列 30m");

  const concurrency = review.computeHourlyConcurrency([{ segs: [[600, 660]] }, { segs: [[615, 645]] }], 600, 660);
  assert.equal(concurrency.concurrentMin, 30);
  assert.equal(concurrency.maxConcurrent, 2);

  // 5. Windows CRLF (\r\n) resilience across parsers, mutators, mirror embeds, and diffLines
  const crlfMd = "- TODO [#A] 主线任务 15m ^m1\r\n- DOING 10:00 写报告 20m\r\n\t- ⏱ 10:00–10:15\r\n- ![[Src#^b1]]\r\n";
  const crlfParsed = journal.parseJournal(crlfMd, constants.createDefaults());
  assert.equal(crlfParsed.length, 2, "CRLF daily note must parse tasks cleanly");
  assert.equal(crlfParsed[0].label, "主线任务");
  assert.equal(crlfParsed[0].priority, "A");
  assert.deepEqual(crlfParsed[1].clock.segs, [[600, 615]]);
  assert.equal(crlfParsed[1].clock.humanMin, 15);
  assert.equal(journal.mainOf(crlfMd).total, 1);
  assert.equal(journal.openTasks("- TODO 一\r\n- [ ] 二\r\n").length, 2);
  assert.equal(journal.ganttOf("# 分组\r\n- TODO 里程碑 📅 2026-11-30\r\n").length, 1);
  assert.equal(journal.toDone("- DOING 10:00 写报告 ^id1\r", "10:00", "10:25"), "- DONE 10:00-10:25 写报告 ^id1\r");
  assert.equal(journal.stepProgressLine("- TODO 写报告 10m ^id1\r", 25, "10:00").nextRaw, "- TODO 写报告 10m 25% ^id1\r");
  assert.equal(priority.toPriority("- TODO 写报告 ^id1\r", "A"), "- TODO [#A] 写报告 ^id1\r");
  const crlfMirrored = journal.applyMirrorLines(
    "- ![[Src#^b1]]\r\n",
    new Map([[0, { path: "Src.md", line: 0, blockId: "b1", rawLine: "- TODO 镜像 ^b1\r" }]]),
  );
  assert.equal(crlfMirrored.mirrorMap.size, 1);
  assert.equal(crlfMirrored.content, "- TODO 镜像 ^b1\r\n");

  // 6. Pure update-check & sanitized debug info helpers
  assert.equal(updateCheck.normalizeVersion("v2.7.1-beta.1"), "2.7.1");
  assert.equal(updateCheck.compareVersions("2.7.1", "2.7.0"), 1);
  assert.equal(updateCheck.compareVersions("v2.7.0", "2.7.0"), 0);
  assert.equal(updateCheck.compareVersions("2.6.9", "2.7.0"), -1);
  assert.equal(updateCheck.isNewerVersion("v2.7.1", "2.7.0"), true);
  assert.equal(updateCheck.isNewerVersion("2.7.0", "2.7.0"), false);

  const checkNow = 1_700_000_000_000;
  assert.equal(updateCheck.shouldAutoCheckUpdate({ updateCheck: false, updateCheckLastAt: 0 }, checkNow), false);
  assert.equal(updateCheck.shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: 0 }, checkNow), true);
  assert.equal(updateCheck.shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: checkNow - 1000 }, checkNow), false);
  assert.equal(updateCheck.shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: checkNow - updateCheck.UPDATE_CHECK_INTERVAL_MS }, checkNow), true);
  assert.equal(updateCheck.shouldPromptUpdate("2.7.1", "2.7.0", { updateSkippedVersion: "2.7.1" }), false);
  assert.equal(updateCheck.shouldPromptUpdate("2.7.1", "2.7.0", { updateSkippedVersion: "2.7.1" }, { manual: true }), true);
  assert.equal(updateCheck.shouldPromptUpdate("2.7.2", "2.7.0", { updateSkippedVersion: "2.7.1" }), true);

  const rel = await updateCheck.checkLatestRelease({
    currentVersion: "2.7.0",
    fetchJson: async () => ({
      tag_name: "v2.7.1",
      html_url: "https://github.com/MatsuriMW/nautilus-spiral/releases/tag/v2.7.1",
      body: "Added About tab and startup update check.",
      published_at: "2026-11-28T16:00:00Z",
    }),
  });
  assert.equal(rel.latestVersion, "2.7.1");
  assert.equal(rel.hasUpdate, true);
  assert.equal(rel.url, "https://github.com/MatsuriMW/nautilus-spiral/releases/tag/v2.7.1");

  const dbg = updateCheck.buildSanitizedDebugInfo({
    version: "2.7.0",
    platform: "darwin",
    locale: "zh",
    capabilities: { desktop: true, homedir: "/Users/secret-user" },
    config: {
      dayStart: 7,
      folder: "PrivateVaultFolder",
      googleClientId: "secret-id",
      priorityMarkers: "[[secret]]",
      gameProcs: "SecretGame",
      steamDir: "/Users/secret-user/Steam",
      journalPolicy: { configured: true, mode: "auto", templateSource: "custom", templateText: "SECRET", aiPlacement: "bottom" },
      updateCheck: true,
    },
  });
  assert.equal("homedir" in dbg.capabilities, false);
  assert.equal("folder" in dbg.config, false);
  assert.equal("googleClientId" in dbg.config, false);
  assert.equal("priorityMarkers" in dbg.config, false);
  assert.equal("gameProcs" in dbg.config, false);
  assert.equal("steamDir" in dbg.config, false);
  assert.equal("templateText" in dbg.config.journalPolicy, false);
  assert.equal(dbg.config.dayStart, 7);
  assert.equal(dbg.config.updateCheck, true);

  // 7. Pure chip-list helpers & empty priorityMarkers safety
  assert.deepEqual(pathUtils.parseChipTokens("⭐， #urgent\n[[important]], "), ["⭐", "#urgent", "[[important]]"]);
  assert.deepEqual(pathUtils.mergeChipValues(["⭐", "‼️"], ["⭐", "#P0"]), { items: ["⭐", "‼️", "#P0"], changed: true });
  assert.deepEqual(pathUtils.mergeChipValues(["⭐"], ["⭐"]), { items: ["⭐"], changed: false });
  assert.equal(pathUtils.formatChipList([" ⭐ ", "", "‼️"]), "⭐, ‼️");
  assert.equal(journal.parseJournal("- TODO 无标记任务", { ...cfg, priorityMarkers: "" })[0].prio, false);
  assert.equal(journal.parseJournal("- TODO 未定义标记", { ...cfg, priorityMarkers: undefined })[0].prio, false);

  // 8. DONE progress cleanup, unified hasClock, and boundary-aware priorityMarkers
  assert.equal(journal.parseJournal("- DONE 10:00-11:00 写文档 50%", cfg)[0].progress, null);
  assert.equal(spiralMath.formatSpiralLabel({ label: "写文档", start: 600, end: 660, totalDur: 60, done: true, progress: 0.5 }, 18, false).meta, "10:00–11:00 · 1h");
  assert.equal(journal.toDone("- DOING 09:15 写文档 50% ^id1\r", "09:15", "09:45"), "- DONE 09:15-09:45 写文档 ^id1\r");
  assert.equal(journal.toKeyword("- DOING 09:15 写文档 50%", "DONE", "10:00"), "- DONE 09:15-10:00 写文档");
  assert.equal(journal.toKeyword("- DOING 09:15 写文档 50%", "DONE", "10:00", { hasClock: true }), "- DONE 10:00 写文档");
  assert.equal(journal.toKeyword("- DOING 和好友玩游戏", "DONE", "21:40", { hasClock: false, since: "20:00" }), "- DONE 20:00-21:40 和好友玩游戏");
  assert.equal(journal.toKeyword("- DOING 和好友玩游戏", "DONE", "21:40", { hasClock: true, since: "20:00" }), "- DONE 21:40 和好友玩游戏");
  assert.equal(journal.toKeyword("- TODO 和好友玩游戏", "DONE", "21:40", { hasClock: false, since: "20:00" }), "- DONE 21:40 和好友玩游戏");
  assert.equal(journal.markDone("- DOING 09:15 写文档 75%", "10:00"), "- DONE 09:15-10:00 写文档");
  const cyc1 = journal.cycleUpNextStatus("- TODO 写文档 50%", null, "10:00");
  assert.equal(cyc1.nextRaw, "- DONE 10:00 写文档");
  const cyc2 = journal.cycleUpNextStatus(cyc1.nextRaw, cyc1.origRaw, "10:05");
  const cyc3 = journal.cycleUpNextStatus(cyc2.nextRaw, cyc2.origRaw, "10:10");
  assert.equal(cyc3.nextRaw, "- TODO 写文档 50%", "cycleUpNextStatus still restores original progress losslessly");

  const markerCfg = { ...cfg, priorityMarkers: "⭐, !, P1, #重要" };
  const pmItems = journal.parseJournal([
    "- TODO ![[嵌入笔记#^b1]] 10m",
    "- TODO [文档](https://example.com/P1/!) 10m",
    "- TODO implement feature 10m",
    "- TODO P1 修复崩溃 10m",
    "- TODO ! 紧急发布 10m",
    "- TODO #重要 处理反馈 10m",
    "- TODO ⭐ 核心事项 10m",
  ].join("\n"), markerCfg);
  assert.deepEqual(pmItems.map((x) => x.prio), [false, false, false, true, true, true, true]);
  assert.equal(pmItems[3].label, "修复崩溃");
  assert.equal(pmItems[4].label, "紧急发布");
  assert.equal(pmItems[5].label, "处理反馈");
  assert.equal(pmItems[6].label, "核心事项");

  const { summarizeEstimateRows } = await import(pathToFileURL(path.join(ROOT_DIR, "src/core/review.js")).href);
  const emptyEstSummary = summarizeEstimateRows([], 30);
  assert.deepEqual(emptyEstSummary, { n: 0, days: 30, catMap: {}, worstUnder: [], worst: [], cats: [] });
  const estSummary = summarizeEstimateRows([
    { day: "2026-11-28", label: "开发 A", est: 60, actual: 90, cats: ["#dev"] },
    { day: "2026-11-29", label: "开发 B", est: 60, actual: 30, cats: ["#dev"] },
    { day: "2026-11-30", label: "整理 C", est: 40, actual: 42, cats: ["#ops"] },
  ], 30);
  assert.equal(estSummary.n, 3);
  assert.equal(estSummary.sumE, 160);
  assert.equal(estSummary.sumA, 162);
  assert.equal(estSummary.over, 1);
  assert.equal(estSummary.under, 1);
  assert.equal(estSummary.catMap["#dev"].n, 2);
  assert.equal(estSummary.cats.length, 1);
  assert.equal(estSummary.worst[0].label, "开发 A");
  assert.equal(estSummary.worstUnder[0].label, "开发 B");

  // Guard fmtDate against hostile Date.prototype.format monkey-patching by third-party plugins
  const { fmtDate } = await import(pathToFileURL(path.join(ROOT_DIR, "src/core/time.js")).href);
  Date.prototype.format = function () { return "2026-02-16 00:00:00"; };
  try {
    assert.equal(fmtDate(new Date(2026, 1, 16, 0, 0, 0), "YYYY_MM_DD"), "2026_02_16");
    assert.equal(fmtDate({ format: (f) => `M:${f}` }, "YYYY_MM_DD"), "M:YYYY_MM_DD");
  } finally {
    delete Date.prototype.format;
  }

  console.log("PASS unit-core: pure core isolation, buildSpiralScene ViewModel, label policy/scale, pomodoro, journal, CRLF, update-check, chip-list, and review passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
