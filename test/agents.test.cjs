const assert = require('node:assert/strict');
const { DEFAULT_SOURCE, loadBuiltBundle, makeMockEl } = require('./helpers.cjs');

const source = DEFAULT_SOURCE;
const { Plugin, core, OB, code: js } = loadBuiltBundle(source, { lang: 'zh' });
const { AiUsage, parseLink, DEFAULTS, parseJournal, applyWork, schedule, isAutoTask, formatTaskDur, formatTaskTip, detectJournal, formatRegex, bindAgentArcHover } = core;
const ai = new AiUsage(DEFAULTS);
const tool = (name,input) => ({type:'assistant',message:{content:[{type:'tool_use',name,input}]}});
ai.liveClaude({type:'user',message:{content:'实现设置'}},'claude-test',1);
ai.liveClaude(tool('TaskCreate',{subject:'增加配置'}),'claude-test',2);
ai.liveClaude(tool('TaskCreate',{subject:'验证'}),'claude-test',3);
ai.liveClaude(tool('TaskUpdate',{taskId:'1',status:'completed'}),'claude-test',4);
assert.equal(ai.live.get('claude-test').todo.done,1);
assert.equal(ai.live.get('claude-test').todo.total,2);
assert.equal(ai.live.get('claude-test').todo.cur,'验证');
assert.equal(ai.live.get('claude-test').turns,1);
ai.liveClaude({type:'user',message:{content:[{type:'tool_result',content:'ok'}]}},'claude-test',5);
assert.equal(ai.live.get('claude-test').turns,1);
ai.liveClaude({type:'user',message:{content:'继续'}},'claude-test',6);
assert.equal(ai.live.get('claude-test').turns,2);
console.log('PASS Claude steps and real-user turns');
const sid='11111111-2222-3333-4444-555555555555';
assert.equal(parseLink(`\t- 🔗 Antigravity：任务 \`${sid}\``).agent,'antigravity');
assert.equal(DEFAULTS.aiAgents.claude,true);
assert.equal(DEFAULTS.aiAgents.codex,true);
assert.equal(DEFAULTS.aiAgents.workbuddy,false);
assert.equal(DEFAULTS.aiAgents.dsh,false);
assert.equal(DEFAULTS.aiAgents.antigravity,false);
// 只隔离日历归属与用量累积，验证实际 Antigravity 事件解析。
ai.stale=()=>false;
ai.touchSess=()=>({key:'day',day:{},s:{}});
ai.addPrompt=()=>{};
const fc={sid,titles:new Map(),msgs:new Map()};
const ingest = (d,n) => ai.ingestAntigravity(JSON.stringify({...d,created_at:new Date(1000*n).toISOString()}),fc,new Set());
ingest({type:'USER_INPUT',content:'<USER_REQUEST>实现功能</USER_REQUEST>'},1);
assert.equal(ai.live.get(sid).turns,1);
ingest({type:'PLANNER_RESPONSE',content:'完成'},2);
assert.equal(ai.live.get(sid).state,'wait');
ingest({type:'USER_INPUT',content:'验证结果'},3);
assert.equal(ai.live.get(sid).turns,2);
assert.equal(ai.live.get(sid).state,'run');
console.log('PASS Antigravity link, states and two turns; DSH enabled');
const {aiSegmentSessions, aiHoverSession} = core;
const sessions = [
 {sid:'short',agent:'codex',min:200,segs:[[1400,1440],[1450,1500]],title:'短重叠',out:300},
 {sid:'long',agent:'codex',min:60,segs:[[1420,1490]],title:'长重叠',out:200},
 {sid:'other',agent:'claude',min:90,segs:[[1420,1490]]},
];
const hits=aiSegmentSessions(sessions,'codex',1430,1470);
assert.deepEqual(Array.from(hits,x=>[x.sid,x.overlap]),[['long',40],['short',30]]);
assert.equal(sessions[0].overlap,undefined);
assert.equal(hits[0].out,200); // 本日用量原样保留，不能冒充本段用量
const info=aiHoverSession(hits[0],{state:'run',turns:3,model:'test-model',lastText:'最近回复'},true);
assert.equal(info.state,'run');assert.equal(info.progress,'第 3 轮');
const historical=aiHoverSession(hits[0],{state:'run',turns:3,lastText:'今天的回复'},false);
assert.equal(historical.state,null);assert.equal(historical.reply,'');
console.log('PASS agent hover uses segment overlap and separates daily tokens from historical/live state');

assert.equal(aiHoverSession(hits[0],{lastText:'- [发布说明](https://example.com/very-long-url)'},true).reply,'发布说明');
console.log('PASS reply previews strip Markdown links and list markers');

// 双击 Agent 内圈展开详情卡：直接运行编译产物里的 bindAgentArcHover，
// 确认双击展开的是详情卡 DOM（.naut-ai-hover-card），且单击、悬停、回车的行为没被改掉。
assert.ok(js.includes('hit.dataset.agent'), '产物里应包含 Agent 内圈接线');
assert.ok(js.includes('naut-ai-hover-card'), '展开后创建同一张详情卡');
{
  const listeners = {};
  const hit = {
    dataset: {},
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const vis = makeMockEl('path');
  const hover = makeMockEl('div');
  const findByClass = (node, cls) => {
    if (!node) return null;
    if (String(node.cls || '').split(/\s+/).includes(cls)) return node;
    for (const c of node.children || []) {
      const f = findByClass(c, cls);
      if (f) return f;
    }
    return null;
  };
  let leaveCalls = 0;
  const view = { _agentHoverPinned: null, _agentHoverExpanded: null };
  bindAgentArcHover({
    hit,
    vis,
    arcData: {
      agentKey: 'codex',
      agentName: 'Codex',
      agentColor: '#525663',
      start: 600,
      rawEnd: 630,
      sessions: [{ sid: '11111111-2222-4333-8444-555555555555', agent: 'codex', overlap: 30, min: 30, out: 1000, title: '测试会话' }],
    },
    view,
    plugin: { agentDeck: () => null, openAgentSession() {}, openItem() {} },
    hover,
    hoverController: {
      clearHover(force) {
        if (force) {
          view._agentHoverPinned = null;
          view._agentHoverExpanded = null;
        }
        hover.empty();
        hover.removeClass('is-agent', 'is-pinned', 'is-expanded');
        vis.classList.remove('is-pinned');
      },
      leaveHover() { leaveCalls++; },
    },
    file: new OB.TFile('日记/2026-11-28.md'),
    items: [],
    journalLines: [],
    dayKey: '2026-11-28',
    dayRel: 0,
    playing: false,
    agentDeck: null,
    deckBindings: new Map(),
    aiName: (x) => x.title || x.sid,
  });
  assert.deepEqual(Object.keys(listeners).sort(), ['blur', 'click', 'dblclick', 'focus', 'keydown', 'mouseenter', 'mouseleave'].sort());
  const evt = () => ({ prevented: 0, stopped: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; } });

  listeners.mouseenter();
  assert.equal(hover.hasClass('is-agent'), true, '悬停显示简讯');
  assert.equal(findByClass(hover, 'naut-ai-hover-card'), null, '纯悬停不展开详卡');

  listeners.mouseleave();
  assert.equal(leaveCalls, 1, '移出触发 leaveHover');

  listeners.click();
  assert.equal(hover.hasClass('is-pinned'), true, '单击仍只固定简讯');
  assert.equal(findByClass(hover, 'naut-ai-hover-card'), null, '单击不展开详卡');

  let e = evt();
  listeners.dblclick(e);
  assert.equal(e.prevented, 1);
  assert.equal(e.stopped, 1);
  assert.equal(hover.hasClass('is-expanded'), true, '双击应展开详情卡');
  assert.ok(findByClass(hover, 'naut-ai-hover-card'), '双击创建详情卡 DOM');

  hover.removeClass('is-expanded');
  view._agentHoverExpanded = null;
  e = evt();
  e.key = 'Enter';
  listeners.keydown(e);
  assert.equal(e.prevented, 1);
  assert.equal(hover.hasClass('is-expanded'), true, '回车仍展开详情卡');
  assert.ok(findByClass(hover, 'naut-ai-hover-card'), '回车创建详情卡 DOM');

  hover.removeClass('is-expanded');
  e = evt();
  e.key = 'a';
  listeners.keydown(e);
  assert.equal(e.prevented, 0);
  assert.equal(hover.hasClass('is-expanded'), false, '其他按键不响应');
}
{
  // With Agent Deck openConversation + openSessionBySid, double-click card provides 💬 查看原对话 & ↗ 打开原客户端
  const listeners = {};
  const hit = {
    dataset: {},
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const vis = makeMockEl('path');
  const hover = makeMockEl('div');
  const convCalls = [];
  const clientCalls = [];
  const deckMock = {
    usage: { meta: new Map([['sid-d1', { cwd: '/tmp/proj', title: 'Deck 对话' }]]) },
    openConversation(sess) { convCalls.push(sess); },
    openSessionBySid(sid, agent) { clientCalls.push([sid, agent]); },
  };
  const view = { _agentHoverPinned: null, _agentHoverExpanded: null };
  bindAgentArcHover({
    hit,
    vis,
    arcData: {
      agentKey: 'codex',
      agentName: 'Codex',
      agentColor: '#525663',
      start: 600,
      rawEnd: 630,
      sessions: [{ sid: 'sid-d1', agent: 'codex', overlap: 30, min: 30, out: 1000, title: 'Deck 对话' }],
    },
    view,
    plugin: {
      agentDeck: () => deckMock,
      openAgentConversation(s) { deckMock.openConversation(s); },
      openAgentSession(sid, agent) { deckMock.openSessionBySid(sid, agent); },
      openItem() {},
    },
    hover,
    hoverController: {
      clearHover() { hover.empty(); hover.removeClass('is-agent', 'is-pinned', 'is-expanded'); },
      leaveHover() {},
    },
    file: new OB.TFile('日记/2026-11-28.md'),
    items: [],
    journalLines: [],
    dayKey: '2026-11-28',
    dayRel: -1,
    playing: false,
    agentDeck: deckMock,
    deckBindings: new Map(),
    aiName: (x) => x.title || x.sid,
  });
  listeners.dblclick({ preventDefault() {}, stopPropagation() {} });
  const collectButtons = (node, out = []) => {
    if (!node) return out;
    if (node.tag === 'button') out.push(node);
    for (const c of node.children || []) collectButtons(c, out);
    return out;
  };
  const btns = collectButtons(hover);
  const convBtn = btns.find((b) => b.text === '💬 查看原对话');
  const clientBtn = btns.find((b) => b.text === '↗ 打开原客户端');
  assert.ok(convBtn, 'Agent Deck 双击卡应提供 💬 查看原对话按钮');
  assert.ok(clientBtn, 'Agent Deck 双击卡应提供 ↗ 打开原客户端按钮');
  convBtn.onclick();
  assert.equal(convCalls.length, 1);
  assert.equal(convCalls[0].sid, 'sid-d1');
  listeners.dblclick({ preventDefault() {}, stopPropagation() {} });
  collectButtons(hover).find((b) => b.text === '↗ 打开原客户端').onclick();
  assert.deepEqual(clientCalls, [['sid-d1', 'codex']]);
}
console.log('PASS 双击内圈展开详情卡；单击、悬停、回车行为不变');

const parsedAiTasks = parseJournal([
  '- DONE 🤖 18:46-19:10 修复颜色解析',
  '- DOING 🤖 20:37-21:40 运行测试 30m',
  '- PAUSED 🤖 19:17-19:23 中断任务'
].join('\n'), DEFAULTS);
assert.equal(parsedAiTasks.length, 3);
assert.equal(JSON.stringify(parsedAiTasks.map(it => [it.kind, it.state, it.doing, it.paused, it.label.startsWith('🤖 ')])), JSON.stringify([
  ['task', 'done', false, false, true],
  ['task', 'open', true, false, true],
  ['task', 'open', false, true, true]
]));
console.log('PASS parseJournal 正确识别带 🤖 时段的 DONE/DOING/PAUSED 任务');

// 自动记的未完成行「TOREVIEW 🤖 21:59-00:06」：那段就是 AI 回传的真实占用 → 整段一块、时长也按它算
const lateCfg = { ...DEFAULTS, dayStart: 8, dayEnd: 28, dayCutoff: 4 };
const spanItems = parseJournal([
  '- TOREVIEW 🤖 21:59-00:06 排查箭头',
  '- PAUSED 🤖 06:42-08:19 折叠对齐',
  '- TOREVIEW 🤖 手写没区间的审阅'
].join('\n'), lateCfg);
assert.equal(spanItems[0].dur, 127, '21:59-00:06 按 127 分钟算，不再回落默认时长');
assert.equal(JSON.stringify(spanItems[0].aiSpan), JSON.stringify([1319, 1446]));
assert.equal(spanItems[1].dur, 97, '06:42-08:19 跨 dayCutoff 分界也要算对（以前会得到负数）');
assert.equal(spanItems[2].aiSpan, undefined, '没写区间的行没有 aiSpan');
assert.equal(spanItems[2].dur, lateCfg.defaultDur);
// applyWork：没有 ⏱ 时整段 aiSpan 当 worked；一旦挂有精确 ⏱ 子行，则以 ⏱ 的活动分段与总时长为准
const spanCfg = {...lateCfg, workLog: {}};
const fallbackSpanItems = parseJournal(['- TOREVIEW 🤖 21:59-00:06 排查箭头'].join('\n'), spanCfg);
applyWork(fallbackSpanItems, spanCfg, '2026_11_20', 23 * 60 + 20, 0, {});
assert.equal(JSON.stringify(fallbackSpanItems[0].worked), JSON.stringify([[1319, 1446]]), '无 ⏱ 子行时 worked 回退整段');
assert.equal(fallbackSpanItems[0].spentToday, 127);
const spanItems2 = parseJournal(['- TOREVIEW 🤖 21:59-00:06 排查箭头', '\t- ⏱ 21:59–22:10、22:30–22:40 · 共 21m'].join('\n'), spanCfg);
assert.equal(spanItems2[0].aiSpan, undefined, '存在精确 ⏱ 子行时清除标题粗区间 aiSpan');
applyWork(spanItems2, spanCfg, '2026_11_20', 23 * 60 + 20, 0, {});
assert.equal(JSON.stringify(spanItems2[0].worked), JSON.stringify([[1319, 1330], [1350, 1360]]), '存在 ⏱ 子行时按精确分段计入 worked');
assert.equal(spanItems2[0].spentToday, 21);
console.log('PASS 自动记的 🤖 区间有 ⏱ 取精确分段、无 ⏱ 回退整段（含跨分界）');

// 自动记的 🤖 未完成任务在「没做完 / 接下来」列表的时长文案：不套默认 15m 预估，也不显示假的「99% · 剩 5m」
const autoDurItems = parseJournal([
  '- TOREVIEW 🤖 21:59-00:06 排查箭头',
  '- TOREVIEW 🤖 确认步骤尺方案',
  '\t- ⏱ 14:00–14:07 · 共 7m',
  '- PAUSED 🤖 确认spec第一原则后再落地实现',
  '- DOING 🤖 20:37-20:47 运行测试 30m',
  '- TODO 普通手写任务 20m',
].join('\n'), spanCfg);
applyWork(autoDurItems, spanCfg, '2026_11_20', 23 * 60 + 20, -1, {});
schedule(autoDurItems, spanCfg, 23 * 60 + 20, -1, {});
assert.equal(isAutoTask(autoDurItems[0]), true);
assert.equal(formatTaskDur(autoDurItems[0]), '已做 2h7m', '带 aiSpan 的历史 🤖 行应显示已做时长而非 96% · 剩 5m');
assert.equal(formatTaskTip(autoDurItems[0]), '', '无手写预估的 🤖 行不提示假预估');
assert.equal(formatTaskDur(autoDurItems[1]), '已做 7m', '只记了 ⏱ 的 🤖 行应显示已做 7m 而非 47% · 剩 8m');
assert.equal(formatTaskDur(autoDurItems[2]), '', '无用时的 🤖 任务不显示假默认 15m 时长');
assert.equal(formatTaskDur(autoDurItems[3]), '33% · 剩 20m', '手写了 30m 预估的 🤖 行仍按预估展示进度');
assert.equal(formatTaskDur(autoDurItems[4]), '20m', '普通手写未开始任务照常显示预估时长');
console.log('PASS 自动记的 🤖 未完成任务时长展示（不弹假 99% · 剩 5m）');

// 日记在哪：没手填就自动认出格式和目录（核心「日记」插件 → Periodic Notes → 翻库猜）
assert.ok(formatRegex('YYYY-MM-DD').test('2026-11-20'), 'YYYY-MM-DD 认得出');
assert.ok(!formatRegex('YYYY-MM-DD').test('2026_11_20'), 'YYYY-MM-DD 不认下划线写法');
const p2 = (n) => String(n).padStart(2, '0');
const dname = (ago) => { const d = new Date(Date.now() - ago * 864e5); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const fakeVault = (paths) => ({ vault: { getFiles: () => paths.map((x) => ({ path: x })) } });
const detScan = detectJournal(fakeVault([`日记/${dname(0)}.md`, `日记/${dname(1)}.md`, `归档/${dname(4)}.md`]), { ...DEFAULTS, journalAuto: true });
assert.equal(detScan.folder, '日记', '日期命名的文件最多、最近还在写的那一处');
assert.equal(detScan.format, 'YYYY-MM-DD', '认出的是横线写法，不是默认的下划线');
const detDaily = detectJournal({ ...fakeVault([`Daily/${dname(0)}.md`]), internalPlugins: { getPluginById: (id) => (id === 'daily-notes' ? { enabled: true, instance: { options: { folder: 'Daily', format: 'YYYY/MM/DD' } } } : null) } }, { ...DEFAULTS, journalAuto: true });
assert.equal(detDaily.folder, 'Daily', '核心「日记」插件的设置优先于翻库');
assert.equal(detDaily.format, 'YYYY/MM/DD');
const detManual = detectJournal(fakeVault([`日记/${dname(0)}.md`]), { ...DEFAULTS, journalAuto: false, folder: '我的日记', format: 'YYYY.MM.DD' });
assert.equal(detManual.folder, '我的日记', '手填了就不自动改');
assert.equal(detManual.format, 'YYYY.MM.DD');
console.log('PASS 日记目录/格式自动检测（核心插件优先、翻库猜、手填优先）');
