'use strict';

const $ = id => document.getElementById(id);
const SEC_PER_FRAME = 0.042;
let lang = 'en';
let indexData = null;
let selectedOpponent = 'ALL';
let currentPair = null;
let telemetry = null;
let plutoItems = [];
let currentPluto = null;
let arenaData = null;
let selectedArenaScenario = 0;
let currentArena = null;
const arenaPlayer = {
  view: 'all', speed: 1, viewer: null, frame: 0, playing: false,
  viewApplied: null, liveSeek: null, target: null, raf: 0,
};
const plutoPlayer = {
  view: 'all', speed: 4, viewer: null, frame: 0, playing: false,
  liveSeek: null, target: null, focusFrame: null, raf: 0, segments: [], sampleKey: '',
};

const state = {
  view: 'all',
  speed: 4,
  raf: 0,
  base: { viewApplied: null, frame: 0, lastRendered: -1, playing: false, liveSeek: null, liveTarget: null },
  nn: { viewApplied: null, frame: 0, lastRendered: -1, playing: false, liveSeek: null, liveTarget: null },
};

const UNIT_ZH = {
  'Zealot': '狂热者',
  'Dragoon': '龙骑士',
  'Dark Templar': '隐刀',
  'Archon': '执政官',
  'Probe': '探机',
  'Photon Cannon': '炮台',
  'Reaver': '金甲虫',
  'High Templar': '圣堂武士',
  'Pylon': '水晶',
  'Observer': '叮当',
  'Shuttle': '运输机',
  'Unit': '单位',
};

const DIR_ZH = {
  E: '东', SE: '东南', S: '南', SW: '西南', W: '西', NW: '西北', N: '北', NE: '东北', Stay: '原地'
};

const T = {
  en: {
    eyebrow: 'C++17 STANDALONE MICRO NETWORK · SAME-SEED A/B',
    title: 'Neural network micro comparison',
    intro: 'Side-by-side replays comparing the pure C++ baseline (RSI v3 Champion v4) on the left against the same bot augmented with our standalone Protoss micro neural network (MicroScorerNet, 233k params, 912.8 KB) on the right, using identical OpenBW seeds. The neural network takes over Zealot/Dragoon/DT/Archon focus-fire and equivariant movement within 448px of combat while keeping all macro logic unchanged.',
    openMicroViz: 'Open per-unit highlight overlay viewer →',
    filterOpponent: 'Filter by opponent',
    arenaTitle: 'Training arena rollouts (12 replays · 6 scenarios)',
    arenaFilter: 'Scenario',
    arenaAll: 'All scenarios',
    arenaCount: (shown, total) => `${shown} / ${total} arena replays`,
    arenaError: 'Unable to load the training arena replay list.',
    arenaShotsMoves: (shots, moves) => `${shots} shots · ${moves} moves`,
    arenaRemain: (own, ene) => `End units ${own} vs ${ene}`,
    stagesTitle: 'Three-stage training curriculum',
    stages: [
      {
        title: 'Stage A: Fast smoke training',
        scale: '~60k games',
        lead: 'Scenarios 1–3:',
        items: [
          '① Dragoon mirrors (3v3 / 6v6)',
          '② Dragoon kiting vs Zealots',
          '③ Zealot duels + Probe defense',
        ],
      },
      {
        title: 'Stage B: Full-scenario main training',
        scale: '~350k games',
        lead: 'All 6 scenario classes (newly added):',
        items: [
          '④ Mixed Zealot/Dragoon large battles (8v8–16v16)',
          '⑤ Real ramp / bridge terrain slices from 3 eval maps',
          '⑥ Combined Photon Cannon / Reaver / detected DT / Archon fights',
        ],
      },
      {
        title: 'Stage C: Large-battle fine-tuning',
        scale: '~100k games',
        lead: 'Focused on 10v10–16v16 mixed Zealot/Dragoon skirmishes, asymmetric disadvantage kiting, and clean advantage sweeps.',
        items: [],
      },
    ],
    allOpponents: 'All opponents',
    pairsCount: (shown, total) => `${shown} / ${total} pairs (${shown * 2} replays)`,
    stat90: '90-game A/B win rate',
    statSame: 'Strict same-seed (84g)',
    statModel: 'MicroScorerNet C++17',
    statScope: 'Takeover boundary',
    statScopeVal: '448px · 4-frame tick',
    statScopeSub: 'Zealot / Dragoon / DT / Archon only',
    win: 'Win',
    loss: 'Loss',
    sideBase: 'Baseline v4',
    sideNn: 'Neural Micro',
    viewAll: 'Full map',
    viewSelf: 'Our vision',
    playBoth: 'Play both',
    pauseBoth: 'Pause both',
    syncLeft: 'Sync left ← right',
    prevBurst: '◀ Prev fight',
    nextBurst: 'Next fight ▶',
    speed: 'Speed',
    play: 'Play',
    pause: 'Pause',
    fullscreen: 'Fullscreen',
    exitFullscreen: 'Exit fullscreen',
    loading: 'Loading replay…',
    ready: 'Ready',
    seed: 'Seed',
    spawn: 'Spawn',
    frame: 'Frame',
    decisionsShort: n => `${n.toLocaleString()} NN decisions`,
    burstsShort: n => `${n} battles`,
    pairResultChip: (b, n) => `Baseline ${b} → Neural ${n}`,
    pillActive: n => `NN Active · ${n} unit${n === 1 ? '' : 's'}`,
    pillIdle: 'NN Idle · Macro bot',
    hudState: 'Real-time neural status',
    hudWindow: 'Live 24-frame action mix',
    hudCum: 'Cumulative NN decisions',
    hudSample: 'Live micro decision',
    hudBursts: 'Neural engagement bursts (click to seek both players)',
    stateOn: n => `Active micro (${n} unit${n === 1 ? '' : 's'})`,
    stateOff: 'Standby (macro / marching)',
    unitsIdle: 'No combat threat within 448px — baseline macro active',
    mixLabel: (a, m, s) => `Attack ${a} · Move ${m}${s ? ` · Stay ${s}` : ''}`,
    mixIdle: '0 decisions in current 24f window',
    cumSub: (a, m) => `Atk ${a.toLocaleString()} (${a + m ? Math.round(a * 100 / (a + m)) : 0}%) · Move ${m.toLocaleString()}`,
    sampleIdle: 'Waiting for combat engagement (448px takeover radius)…',
    sampleAtk: ex => `${ex.ut} → Focus ${ex.tgt} (target HP ${ex.thp}% · conf ${ex.conf}%)`,
    sampleMv: ex => `${ex.ut} → ${ex.cd > 0 ? `Cooldown kite ${ex.dir} (CD ${ex.cd}f)` : `Move ${ex.dir}`} (conf ${ex.conf}%)`,
    sampleStay: ex => `${ex.ut} → Hold / Stay (CD ${ex.cd}f · conf ${ex.conf}%)`,
    burstsSummary: (n, pct) => `${n} bursts · active ${(pct * 100).toFixed(1)}% of game`,
    burstChip: b => `${clockFrame(b.start)} · ${b.peak_units}u · ${b.decisions} dec`,
    help: 'Left: pure C++ RSI v3 Champion v4 baseline · Right: same bot + NeuralMicro. Switch "Full map / Our vision" to compare fog-of-war views; click any green engagement burst below the right player to jump both replays to the exact battle.',
    plutoTitle: 'Pluto v2_base replays',
    plutoIntro: 'Five losses and one win from C++ RSI v3 Champion v4 + Pluto v2_base. Select a match to watch the full replay.',
    plutoDownload: 'Download replay',
    plutoView: 'Replay vision',
    plutoHighlight: 'Highlight vision',
    plutoFocus: 'Center on units',
    plutoPreviousOrder: '◀ Previous order',
    plutoNextOrder: 'Next order ▶',
    plutoNoOrders: 'Pluto issued no group orders in this match',
    plutoDirection: ['east','southeast','south','southwest','west','northwest','north','northeast'],
    plutoDestination: (direction, x, y) => direction + ' · destination (' + x + ', ' + y + ')',
    plutoAttackTarget: (id, x, y) => 'target unit #' + id + ' · (' + x + ', ' + y + ')',
    plutoLegend: 'Blue rings: controlled · Yellow: selected · Dashed: rejected by the engine',
    plutoDecisionLoading: 'Loading decision log…',
    plutoDecisionUnavailable: 'Decision log unavailable',
    plutoNoDecision: 'No takeover decision at this frame',
    plutoDecisionActions: ['No order','Move','Attack unit','Attack move','Hold','Stop','Patrol'],
    plutoDecisionLabel: (frame, controlled, group, accepted, action) =>
      'Frame ' + frame + ' · Controlled ' + controlled + ' · Group ' + group + ' · ' + action + ' · Accepted ' + accepted + '/' + group,
    plutoSeek: 'Replay progress',
    plutoPrevious: '◀ Previous takeover',
    plutoNext: 'Next takeover ▶',
    plutoWindow: 'Last sampled action mix',
    plutoSegments: 'Sampled takeover segments',
    plutoSampling: 'Logs sampled about every 240 frames during takeover',
    plutoActive: 'Inference recorded',
    plutoStandby: 'No recent inference logged',
    plutoNoSample: 'No samples yet',
    plutoActions: (none, attack, move, other) => 'No order ' + none + ' · Attack ' + attack + ' · Move ' + move + ' · Other ' + other,
    plutoOrders: (n, accepted) => n + ' group orders · ' + accepted + ' accepted unit orders',
    plutoError: 'Unable to load the Pluto replay list.',
    loadError: 'Failed to load neural replay data',
    footer: 'Neural network micro experiment · 12 original OpenBW replays (6 matched A/B pairs) + 24-frame live telemetry',
  },
  zh: {
    eyebrow: 'C++17 独立微操神经网络 · 同种子 A/B 对照',
    title: '神经网络微操实战对比',
    intro: '左侧为纯 C++ 底层基线（RSI v3 Champion v4），右侧为在保持运营/建造逻辑完全不变的前提下接入独立神族微操网络（MicroScorerNet，23.3 万参数 / 912.8 KB）的同种子对照回放。当狂热者/龙骑/隐刀/执政官 448px 内存在可攻击敌军时，神经网络以 4 帧周期实时接管集火与走位拉扯。',
    openMicroViz: '打开逐单位高亮可视化回放器（NN / 代码 / 轨迹 / 集火 / 小旗子）→',
    filterOpponent: '按对手筛选',
    arenaTitle: '训练场 6 场景对战台回放（12 场）',
    arenaFilter: '按场景筛选',
    arenaAll: '全部场景',
    arenaCount: (shown, total) => `已显示 ${shown} / ${total} 场训练场回放`,
    arenaError: '训练场回放列表加载失败。',
    arenaShotsMoves: (shots, moves) => `开火 ${shots} 次 · 走位 ${moves} 次`,
    arenaRemain: (own, ene) => `终局剩余兵力 ${own} vs ${ene}`,
    stagesTitle: '三阶段训练流程',
    stages: [
      {
        title: '阶段 A：快速冒烟',
        scale: '~6 万场',
        lead: '场景 1–3：',
        items: [
          '① 龙骑对射（3v3/6v6）',
          '② 龙骑风筝狂热者',
          '③ 拼叉 + 农民协防',
        ],
      },
      {
        title: '阶段 B：全场景主训',
        scale: '~35 万场',
        lead: '全部 6 类场景（新增）：',
        items: [
          '④ 叉龙混编大团战（8v8–16v16）',
          '⑤ 3 张评测图真实坡口/桥梁地形切片',
          '⑥ 炮台/金甲/已侦测隐刀/白球综合战',
        ],
      },
      {
        title: '阶段 C：大团战精调',
        scale: '~10 万场',
        lead: '侧重 10v10–16v16 叉龙混战、非对称劣势拉扯与优势全歼',
        items: [],
      },
    ],
    allOpponents: '全部对手',
    pairsCount: (shown, total) => `已显示 ${shown} / ${total} 组（共 ${shown * 2} 局回放）`,
    stat90: '三轮 90 局总胜率',
    statSame: '严格同种子 84 局',
    statModel: '纯 C++17 微操网络',
    statScope: '安全接管边界',
    statScopeVal: '448px · 4 帧决策',
    statScopeSub: '仅接管狂热者 / 龙骑 / 隐刀 / 执政官',
    win: '胜',
    loss: '负',
    sideBase: '原版 v4',
    sideNn: '接入神经网络',
    viewAll: '全局视角',
    viewSelf: '我方视角',
    playBoth: '双屏播放',
    pauseBoth: '双屏暂停',
    syncLeft: '左侧对齐右侧帧',
    prevBurst: '◀ 上一波交火',
    nextBurst: '下一波交火 ▶',
    speed: '倍速',
    play: '播放',
    pause: '暂停',
    fullscreen: '全屏',
    exitFullscreen: '退出全屏',
    loading: '回放载入中…',
    ready: '已就绪',
    seed: '种子',
    spawn: '出生点',
    frame: '帧',
    decisionsShort: n => `微操 ${n.toLocaleString()} 次`,
    burstsShort: n => `${n} 波交火`,
    pairResultChip: (b, n) => `原版 ${b} → 神经 ${n}`,
    pillActive: n => `神经网络工作中 · 接管 ${n} 单位`,
    pillIdle: '待机中 · 原 Bot 宏观运营',
    hudState: '神经网络实时状态',
    hudWindow: '当前 24 帧动作分布',
    hudCum: '累计微操决策',
    hudSample: '实时决策采样',
    hudBursts: '神经网络活跃交火片段（点击可同步跳转左右双屏）',
    stateOn: n => `活跃接管中（${n} 个作战单位）`,
    stateOff: '待机中（宏观运营 / 行军）',
    unitsIdle: '当前 448px 内无交火敌军，由原版 v4 负责运营与行军',
    mixLabel: (a, m, s) => `集火攻击 ${a} · 走位拉扯 ${m}${s ? ` · 原地 ${s}` : ''}`,
    mixIdle: '当前 24 帧窗口无微操输出',
    cumSub: (a, m) => `攻击 ${a.toLocaleString()} (${a + m ? Math.round(a * 100 / (a + m)) : 0}%) · 走位 ${m.toLocaleString()}`,
    sampleIdle: '等待交火接管（448px 接敌触发神经网络）…',
    sampleAtk: ex => `${uName(ex.ut)} → 集火 敌方${uName(ex.tgt)}（目标血盾 ${ex.thp}% · 置信度 ${ex.conf}%）`,
    sampleMv: ex => `${uName(ex.ut)} → ${ex.cd > 0 ? `冷却走位拉扯 ${dName(ex.dir)}（武器CD ${ex.cd}帧` : `走位调整 ${dName(ex.dir)}（` } · 置信度 ${ex.conf}%）`,
    sampleStay: ex => `${uName(ex.ut)} → 原地待机（武器CD ${ex.cd}帧 · 置信度 ${ex.conf}%）`,
    burstsSummary: (n, pct) => `共 ${n} 波主要交火 · 活跃占全场 ${(pct * 100).toFixed(1)}%`,
    burstChip: b => `${clockFrame(b.start)} · ${b.peak_units}单位 · ${b.decisions}次`,
    help: '左侧为原版 RSI v3 Champion v4，右侧为接入神经网络微操版。上方可一键切换「全局视角 / 我方视角」，点击右侧下方绿色交火片段可将左右回放同步跳转至同一波战斗时刻对比微操表现。',
    plutoTitle: 'Pluto v2_base 完整回放',
    plutoIntro: 'C++ RSI v3 Champion v4 + Pluto v2_base 的五局败局和一局胜局。选择对局即可观看完整回放。',
    plutoDownload: '下载回放',
    plutoView: '回放视角',
    plutoHighlight: '高亮视角',
    plutoFocus: '定位接管单位',
    plutoPreviousOrder: '◀ 上一条指令',
    plutoNextOrder: '下一条指令 ▶',
    plutoNoOrders: 'Pluto 本局未发出组命令',
    plutoDirection: ['东','东南','南','西南','西','西北','北','东北'],
    plutoDestination: (direction, x, y) => '方向 ' + direction + ' · 目标点 (' + x + ', ' + y + ')',
    plutoAttackTarget: (id, x, y) => '目标单位 #' + id + ' · (' + x + ', ' + y + ')',
    plutoLegend: '蓝圈为接管单位 · 黄圈为本次选中的编队 · 虚线表示指令未被引擎接受',
    plutoDecisionLoading: '正在加载逐步决策日志…',
    plutoDecisionUnavailable: '逐步决策日志不可用',
    plutoNoDecision: '当前帧没有接管决策',
    plutoDecisionActions: ['不下命令','移动','攻击单位','攻击移动','原地坚守','停止','巡逻'],
    plutoDecisionLabel: (frame, controlled, group, accepted, action) =>
      '决策帧 ' + frame + ' · 接管 ' + controlled + ' · 编队 ' + group + ' · ' + action + ' · 引擎接受 ' + accepted + '/' + group,
    plutoSeek: '回放进度',
    plutoPrevious: '◀ 上一段接管',
    plutoNext: '下一段接管 ▶',
    plutoWindow: '最近采样窗口动作分布',
    plutoSegments: '有推理记录的接管时段',
    plutoSampling: '接管期间约每 240 帧采样',
    plutoActive: '有微操推理记录',
    plutoStandby: '近期无微操推理记录',
    plutoNoSample: '尚无采样记录',
    plutoActions: (none, attack, move, other) => '不下令 ' + none + ' · 攻击 ' + attack + ' · 移动 ' + move + ' · 其他 ' + other,
    plutoOrders: (n, accepted) => '组命令 ' + n + ' 条 · 引擎接受 ' + accepted + ' 条单位指令',
    plutoError: 'Pluto 回放列表加载失败。',
    loadError: '神经网络回放数据加载失败',
    footer: '神族微操神经网络实验 · 12 份原始 OpenBW 回放（6 组同种子对照）+ 24 帧实时微操遥测',
  }
};

const t = () => T[lang];
const uName = raw => (lang === 'zh' ? (UNIT_ZH[raw] || raw) : raw);
const dName = raw => (lang === 'zh' ? (DIR_ZH[raw] || raw) : raw);
const clockSec = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const clockFrame = f => clockSec(Math.max(0, Math.floor(f * SEC_PER_FRAME)));
const resText = r => (r === 'win' ? t().win : t().loss);
const roundText = p => (lang === 'zh' ? p.round_zh : p.round_en);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function lastAt(arr, frame, getF) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (getF(arr[mid]) <= frame) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function viewerWindow(iframeId) {
  try {
    const w = $(iframeId).contentWindow;
    return w && w.main_has_been_called && typeof w._replay_get_value === 'function' && w._replay_get_value(4) > 0 ? w : null;
  } catch {
    return null;
  }
}

function applyViewToWindow(w, selfName, view = state.view) {
  if (!w || typeof w._fog_of_war_set_value !== 'function' || typeof w._fog_of_war_player_set_value !== 'function') return false;
  const selfOnly = view === 'self';
  w._fog_of_war_set_value(selfOnly ? 1 : 0);
  for (const p of w.players) {
    const nick = w.UTF8ToString(w._player_get_value(p, w.C_NICK));
    w._fog_of_war_player_set_value(p, (!selfOnly || nick === selfName) ? 1 : 0);
  }
  if (typeof w.update_fow_button === 'function') w.update_fow_button();
  if (typeof w.update_player_vision_buttons === 'function') w.update_player_vision_buttons();
  if (typeof w.request_static_repaint_if_needed === 'function') w.request_static_repaint_if_needed();
  return true;
}

function setWindowPlaying(w, stSide, on, maxFrame) {
  if (!w) return;
  if (on && stSide.frame >= maxFrame) stSide.liveSeek = 0;
  w._replay_set_value(1, on ? 0 : 1);
  if (typeof w.sync_viewer_runtime_state === 'function') w.sync_viewer_runtime_state();
  if (on && typeof w.hold_viewer_main_loop_awake === 'function') w.hold_viewer_main_loop_awake(2000);
  if (on && typeof w.resume_viewer_main_loop === 'function') w.resume_viewer_main_loop();
  stSide.playing = !!on;
}

function setWindowSpeed(w, spd) {
  if (!w) return;
  w._replay_set_value(0, spd);
  if (typeof w.update_speed === 'function') w.update_speed(spd);
}

function seekSide(sideKey, frame, pause) {
  if (!currentPair) return;
  const maxF = sideKey === 'base' ? currentPair.baseline.frame : currentPair.neural.frame;
  const f = Math.max(0, Math.min(maxF, Math.round(frame)));
  const stSide = state[sideKey];
  const w = viewerWindow(sideKey === 'base' ? 'base-viewer' : 'nn-viewer');
  stSide.liveSeek = f;
  stSide.frame = f;
  if (w && pause && typeof w.ensure_paused === 'function') w.ensure_paused();
  if (sideKey === 'base') renderBaseFrame();
  else renderNeuralFrame();
}

function seekBoth(frame, pause) {
  seekSide('base', frame, pause);
  seekSide('nn', frame, pause);
}

function renderStages() {
  const root = $('nn-stages');
  if (!root) return;
  root.replaceChildren();
  for (const st of t().stages) {
    const card = el('article', 'nn-stage-card');
    const top = el('div', 'nn-stage-top');
    top.append(el('h3', 'nn-stage-title', st.title), el('span', 'nn-stage-scale', st.scale));
    card.append(top, el('p', 'nn-stage-lead', st.lead));
    if (st.items && st.items.length) {
      const ul = el('ul', 'nn-stage-list');
      for (const line of st.items) ul.append(el('li', null, line));
      card.append(ul);
    }
    root.append(card);
  }
}

function renderSummary() {
  const root = $('nn-summary');
  root.replaceChildren();
  if (!indexData) return;
  const b = indexData.benchmark_90;
  const d = el('div', 'nn-stat');
  const basePct = ((b.baseline_wins / b.total_games) * 100).toFixed(1);
  const nnPct = ((b.neural_wins / b.total_games) * 100).toFixed(1);
  d.append(
    el('span', 'nn-stat-k', t().stat90),
    el('span', 'nn-stat-v good', `${basePct}% → ${nnPct}%`),
    el('span', 'nn-stat-sub', `${b.baseline_wins}/${b.total_games} → ${b.neural_wins}/${b.total_games} (+${b.neural_wins - b.baseline_wins})`)
  );
  root.append(d);
}

function filteredItems() {
  if (!indexData) return [];
  if (selectedOpponent === 'ALL') return indexData.items;
  return indexData.items.filter(it => it.opponent === selectedOpponent);
}

function renderFilters() {
  const box = $('nn-opponents');
  box.replaceChildren();
  if (!indexData) return;
  const counts = new Map();
  for (const it of indexData.items) counts.set(it.opponent, (counts.get(it.opponent) || 0) + 1);

  const mkBtn = (key, label) => {
    const btn = el('button', null, label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(selectedOpponent === key));
    btn.onclick = () => {
      selectedOpponent = key;
      renderFilters();
      renderCards();
      const vis = filteredItems();
      if (vis.length && (!currentPair || !vis.some(x => x.id === currentPair.id))) {
        selectPair(vis[0].id, true);
      }
    };
    box.append(btn);
  };

  mkBtn('ALL', `${t().allOpponents} (${indexData.items.length})`);
  for (const opp of indexData.opponents) {
    mkBtn(opp, `${opp} (${counts.get(opp) || 0})`);
  }
  const vis = filteredItems();
  $('nn-count').textContent = t().pairsCount(vis.length, indexData.items.length);
}

function renderCards() {
  const root = $('nn-cards');
  root.replaceChildren();
  const items = filteredItems();
  for (const it of items) {
    const btn = el('button', 'nn-card' + (currentPair && currentPair.id === it.id ? ' selected' : ''));
    btn.type = 'button';
    const top = el('div', 'nn-card-top');
    top.append(el('span', 'nn-card-round', `${roundText(it)} · ${it.match_id} · ${t().seed} ${it.seed}`));
    const isFlipWin = it.baseline.result === 'loss' && it.neural.result === 'win';
    const delta = el('span', 'nn-delta ' + (isFlipWin ? 'flip-win' : 'flip-loss'),
      t().pairResultChip(resText(it.baseline.result), resText(it.neural.result)));
    top.append(delta);

    const h3 = el('h3', null, `vs ${it.opponent} · ${it.map}`);
    const meta = el('p', 'nn-card-meta',
      `${t().sideBase} ${clockSec(it.baseline.seconds)}  |  ${t().sideNn} ${clockSec(it.neural.seconds)}`);
    const telLine = el('p', 'nn-card-tel',
      `${t().decisionsShort(it.neural.total_decisions)} · ${t().burstsShort(it.neural.burst_count)} · ${(it.neural.active_ratio * 100).toFixed(1)}%`);

    btn.append(top, h3, meta, telLine);
    btn.onclick = () => selectPair(it.id, true);
    root.append(btn);
  }
}

function formatUnitsBreakdown(uArr) {
  if (!uArr || uArr.length < 4) return '';
  const names = ['Zealot', 'Dragoon', 'Dark Templar', 'Archon'];
  const parts = [];
  for (let i = 0; i < 4; i++) {
    if (uArr[i] > 0) parts.push(`${uName(names[i])} ×${uArr[i]}`);
  }
  return parts.join(' · ');
}

function renderBaseFrame() {
  if (!currentPair) return;
  const f = Math.max(0, Math.min(currentPair.baseline.frame, Math.floor(state.base.frame)));
  state.base.lastRendered = f;
  $('base-seek').value = f;
  $('base-clock').textContent = `${clockFrame(f)} / ${clockFrame(currentPair.baseline.frame)} · ${t().frame} ${f}`;
}

function renderNeuralFrame() {
  if (!currentPair) return;
  const maxF = currentPair.neural.frame;
  const f = Math.max(0, Math.min(maxF, Math.floor(state.nn.frame)));
  state.nn.lastRendered = f;
  $('nn-seek').value = f;
  $('nn-clock').textContent = `${clockFrame(f)} / ${clockFrame(maxF)} · ${t().frame} ${f}`;

  if (!telemetry || !telemetry.windows) return;
  const wins = telemetry.windows;
  const wi = lastAt(wins, f, w => w.f);
  const w = wi >= 0 ? wins[wi] : null;
  const isActive = !!(w && w.on === 1 && (f - w.f) <= 36);

  const pill = $('nn-live-pill');
  pill.className = 'nn-live-pill ' + (isActive ? 'active' : 'idle');
  $('nn-live-pill-text').textContent = isActive ? t().pillActive(w.n || 1) : t().pillIdle;

  const stMain = $('hud-state-main');
  stMain.className = 'nn-hud-state ' + (isActive ? 'is-on' : 'is-off');
  stMain.textContent = isActive ? t().stateOn(w.n || 1) : t().stateOff;
  $('hud-units-sub').textContent = isActive ? (formatUnitsBreakdown(w.u) || t().stateOn(w.n || 1)) : t().unitsIdle;

  if (isActive) {
    const a = w.a || 0, m = w.m || 0, s = w.s || 0;
    const tot = Math.max(1, a + m + s);
    $('hud-mix-atk').style.width = `${Math.round((a / tot) * 100)}%`;
    $('hud-mix-mv').style.width = `${Math.round(((m + s) / tot) * 100)}%`;
    $('hud-mix-sub').textContent = t().mixLabel(a, m, s);
  } else {
    $('hud-mix-atk').style.width = '0%';
    $('hud-mix-mv').style.width = '0%';
    $('hud-mix-sub').textContent = t().mixIdle;
  }

  const cd = w ? (w.cd || 0) : 0;
  const ca = w ? (w.ca || 0) : 0;
  const cm = w ? (w.cm || 0) : 0;
  $('hud-cum-main').textContent = cd.toLocaleString();
  $('hud-cum-sub').textContent = t().cumSub(ca, cm);

  if (isActive && w.ex) {
    const ex = w.ex;
    if (ex.act === 'atk') $('hud-sample-text').textContent = t().sampleAtk(ex);
    else if (ex.act === 'mv') $('hud-sample-text').textContent = t().sampleMv(ex);
    else $('hud-sample-text').textContent = t().sampleStay(ex);
  } else {
    $('hud-sample-text').textContent = t().sampleIdle;
  }

  // Highlight active burst chip
  const chips = $('nn-bursts').children;
  for (let i = 0; i < chips.length; i++) {
    const stF = +chips[i].dataset.start;
    const enF = +chips[i].dataset.end;
    chips[i].classList.toggle('active', f >= stF && f <= enF + 36);
  }
}

function renderHeatbarAndBursts() {
  const bar = $('nn-heatbar');
  const box = $('nn-bursts');
  bar.replaceChildren();
  box.replaceChildren();
  if (!currentPair || !telemetry) return;

  const endF = Math.max(1, currentPair.neural.frame);
  const bursts = telemetry.bursts || [];
  $('hud-bursts-summary').textContent = t().burstsSummary(bursts.length, telemetry.active_ratio || 0);

  for (const b of bursts) {
    const seg = el('span', 'nn-heat-seg');
    const leftPct = Math.max(0, Math.min(100, (b.start / endF) * 100));
    const widthPct = Math.max(0.4, Math.min(100 - leftPct, ((b.end - b.start) / endF) * 100));
    seg.style.left = `${leftPct}%`;
    seg.style.width = `${widthPct}%`;
    bar.append(seg);

    const btn = el('button', 'nn-burst-btn', t().burstChip(b));
    btn.type = 'button';
    btn.dataset.start = b.start;
    btn.dataset.end = b.end;
    btn.onclick = () => seekBoth(b.start, false);
    box.append(btn);
  }
}

function renderPairStatic() {
  if (!currentPair) return;
  $('nn-stage-wrap').hidden = false;
  $('nn-pair-eyebrow').textContent = `${roundText(currentPair)} · ${currentPair.match_id} · ${currentPair.map} · ${t().seed} ${currentPair.seed}`;
  $('nn-pair-title').textContent = `ModelBot vs ${currentPair.opponent} (${currentPair.map})`;

  const badges = $('nn-pair-badges');
  badges.replaceChildren();
  const isFlipWin = currentPair.baseline.result === 'loss' && currentPair.neural.result === 'win';
  badges.append(el('span', 'nn-delta ' + (isFlipWin ? 'flip-win' : 'flip-loss'),
    t().pairResultChip(resText(currentPair.baseline.result), resText(currentPair.neural.result))));

  const bBadge = $('base-result-badge');
  bBadge.className = `badge ${currentPair.baseline.result}`;
  bBadge.textContent = resText(currentPair.baseline.result);

  const nBadge = $('nn-result-badge');
  nBadge.className = `badge ${currentPair.neural.result}`;
  nBadge.textContent = resText(currentPair.neural.result);

  $('base-seek').max = currentPair.baseline.frame;
  $('nn-seek').max = currentPair.neural.frame;

  $('base-meta').textContent = `${currentPair.baseline.file.split('/').pop()} · ${(currentPair.baseline.bytes / 1024).toFixed(0)} KB · ${t().spawn} ${currentPair.baseline.spawn} · SHA256 ${currentPair.baseline.sha256.slice(0, 12)}…`;
  $('nn-meta').textContent = `${currentPair.neural.file.split('/').pop()} · ${(currentPair.neural.bytes / 1024).toFixed(0)} KB · ${t().spawn} ${currentPair.neural.spawn} · SHA256 ${currentPair.neural.sha256.slice(0, 12)}…`;

  renderHeatbarAndBursts();
  renderBaseFrame();
  renderNeuralFrame();
}

function buildViewerUrl(repFile, sha, sideLabel, players = currentPair) {
  const v = new URL('../viewer/native.html', location.href);
  const rep = new URL(repFile, location.href);
  rep.searchParams.set('v', sha.slice(0, 12));
  v.searchParams.set('rep', rep.href);
  v.searchParams.set('lang', lang);
  v.searchParams.set('nick1', players.self_name);
  v.searchParams.set('name1', sideLabel);
  v.searchParams.set('nick2', players.opponent_name);
  v.searchParams.set('name2', players.opponent);
  return v.href;
}

function plutoMatchTitle(item) {
  return (lang === 'zh' ? '对 ' : 'vs ') + item.opponent + ' · ' + item.map;
}

function renderPluto() {
  const cards = $('pluto-cards');
  cards.replaceChildren();
  for (const item of plutoItems) {
    const selected = currentPluto === item;
    const button = el('button', 'nn-card' + (selected ? ' selected' : ''));
    button.type = 'button';
    button.dataset.pluto = item.id;
    button.setAttribute('aria-pressed', String(selected));
    const top = el('div', 'nn-card-top');
    top.append(el('h3', null, plutoMatchTitle(item)), el('span', 'badge ' + item.result, resText(item.result)));
    button.append(top,
      el('p', 'nn-card-meta', clockFrame(item.frame) + ' · ' + t().seed + ' ' + item.seed),
      el('p', 'nn-card-tel', item.highlight[lang]));
    button.onclick = () => selectPluto(item, true);
    cards.append(button);
  }
  if (currentPluto) {
    $('pluto-playing').textContent = plutoMatchTitle(currentPluto) + ' · ' + resText(currentPluto.result);
    $('pluto-viewer').title = 'Pluto v2_base · ' + plutoMatchTitle(currentPluto);
  }
}

function plutoSegments(samples) {
  const segments = [];
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1], sample = samples[i];
    const decisions = sample.kinds.reduce((sum, n, kind) => sum + n - previous.kinds[kind], 0);
    if (!decisions) continue;
    // Only mark time near a recorded sample when there is a longer gap in the log.
    const start = Math.max(previous.frame, sample.frame - Math.min(240, decisions * 6));
    const last = segments.at(-1);
    if (last && start - last.end <= 24) last.end = sample.frame;
    else segments.push({ start, end: sample.frame });
  }
  return segments;
}

function renderPlutoSegments() {
  const marks = $('pluto-heatbar'), links = $('pluto-segments');
  marks.replaceChildren();
  links.replaceChildren();
  for (const {start, end} of plutoPlayer.segments) {
    const mark = el('span', 'nn-heat-seg');
    mark.style.left = 100 * start / currentPluto.frame + '%';
    mark.style.width = 100 * (end - start) / currentPluto.frame + '%';
    marks.append(mark);
    const button = el('button', 'nn-burst-btn', clockFrame(start) + '–' + clockFrame(end));
    button.type = 'button';
    button.dataset.frame = start;
    button.onclick = () => { plutoPlayer.liveSeek = start; };
    links.append(button);
  }
}

function renderPlutoHud() {
  const {frame, playing, viewer} = plutoPlayer;
  $('pluto-play').textContent = playing ? t().pause : t().play;
  $('pluto-clock').textContent = clockFrame(frame) + ' / ' + clockFrame(currentPluto.frame) + ' · ' + t().frame + ' ' + frame;
  $('pluto-seek').value = frame;
  $('pluto-status').textContent = viewer ? t().ready : t().loading;

  const samples = currentPluto.samples;
  const i = Math.max(0, lastAt(samples, frame, sample => sample.frame));
  const sample = samples[i], previous = samples[Math.max(0, i-1)];
  const recent = i > 0 && frame - sample.frame <= 240;
  const key = [i, recent, lang].join(':');
  if (key === plutoPlayer.sampleKey) return;
  plutoPlayer.sampleKey = key;
  const delta = sample.kinds.map((n, kind) => n - previous.kinds[kind]);
  const decisions = delta.reduce((sum,n) => sum+n,0);
  const attack = delta[2] + delta[3], move = delta[1], other = delta[4] + delta[5] + delta[6];
  const active = recent && decisions > 0;
  $('pluto-hud-state').textContent = active ? t().plutoActive : t().plutoStandby;
  $('pluto-hud-state').className = 'nn-hud-state ' + (active ? 'is-on' : 'is-off');
  $('pluto-hud-sample').textContent = i ? t().frame + ' ' + previous.frame + '–' + sample.frame : t().plutoNoSample;
  $('pluto-hud-mix').textContent = i ? t().plutoActions(delta[0], attack, move, other) : t().plutoNoSample;
  $('pluto-mix-atk').style.width = (decisions ? 100 * attack / decisions : 0) + '%';
  $('pluto-mix-move').style.width = (decisions ? 100 * move / decisions : 0) + '%';
  $('pluto-hud-total').textContent = sample.kinds.reduce((sum,n) => sum+n,0);
  $('pluto-hud-orders').textContent = t().plutoOrders(sample.kinds.slice(1).reduce((sum,n) => sum+n,0), sample.accepted);
}

function pollPluto(ts) {
  plutoPlayer.raf = requestAnimationFrame(pollPluto);
  const w = viewerWindow('pluto-viewer');
  if (!w || w.location.href !== $('pluto-viewer').src) return;
  if (!plutoPlayer.viewer) {
    plutoPlayer.viewer = w;
    setWindowSpeed(w, plutoPlayer.speed);
    for (const id of ['pluto-play','pluto-seek']) $(id).disabled = false;
    for (const id of ['pluto-prev','pluto-next']) $(id).disabled = !plutoPlayer.segments.length;
  }
  const vision = plutoPlayer.view === 'highlight' ? 'self' : plutoPlayer.view;
  if (plutoPlayer.viewApplied !== plutoPlayer.view && applyViewToWindow(w, 'ModelBot', vision)) {
    plutoPlayer.viewApplied = plutoPlayer.view;
  }
  if (plutoPlayer.liveSeek != null) {
    w.pendingRequestedReplayFrame = plutoPlayer.liveSeek;
    w.hold_viewer_main_loop_awake?.(2000);
    w.resume_viewer_main_loop?.();
    plutoPlayer.target = {frame: plutoPlayer.liveSeek, since: ts};
    plutoPlayer.liveSeek = null;
  }
  const observed = Math.min(currentPluto.frame, w._replay_get_value(2));
  const target = plutoPlayer.target;
  if (target && Math.abs(observed - target.frame) > 6 && ts - target.since < 20000) {
    plutoPlayer.frame = target.frame;
  } else {
    plutoPlayer.target = null;
    plutoPlayer.frame = observed;
  }
  const speed = String(w._replay_get_value(0));
  if (Array.from($('pluto-speed').options).some(option => option.value === speed)) {
    $('pluto-speed').value = speed;
  }
  plutoPlayer.playing = !w._replay_get_value(1);
  renderPlutoHud();
  plutoHighlight.render(w, observed, plutoPlayer.view === 'highlight');
  if (plutoPlayer.focusFrame === observed) {
    plutoHighlight.focus(w);
    plutoPlayer.focusFrame = null;
  }
}

function jumpPluto(direction) {
  const {segments, frame} = plutoPlayer;
  const segment = direction > 0
    ? segments.find(s => s.start > frame + 24) || segments[0]
    : segments.findLast(s => s.start < frame - 48) || segments.at(-1);
  if (segment) plutoPlayer.liveSeek = segment.start;
}

function selectPluto(item, updateUrl) {
  currentPluto = item;
  if (updateUrl) {
    const url = new URL(location.href);
    url.searchParams.set('pluto', item.id);
    url.searchParams.set('lang', lang);
    history.replaceState(history.state, '', url);
  }
  $('pluto-pane').hidden = false;
  Object.assign(plutoPlayer, { viewer: null, frame: 0, playing: false, viewApplied: null,
    target: null, liveSeek: null, focusFrame: null, segments: plutoSegments(item.samples), sampleKey: '' });
  $('pluto-seek').max = item.frame;
  for (const id of ['pluto-play', 'pluto-seek', 'pluto-prev', 'pluto-next']) $(id).disabled = true;
  $('pluto-download').href = item.file;
  plutoHighlight.select(item);
  $('pluto-viewer').src = buildViewerUrl(item.file, item.sha256, 'Pluto v2_base', {
    self_name: 'ModelBot', opponent_name: item.opponent_name, opponent: item.opponent,
  });
  renderPluto();
  renderPlutoHud();
  renderPlutoSegments();
  cancelAnimationFrame(plutoPlayer.raf);
  plutoPlayer.raf = requestAnimationFrame(pollPluto);
  if (updateUrl) {
    const button = $('pluto-cards').querySelector('.selected');
    if (button) button.focus({ preventScroll: true });
  }
}

function filteredArenaItems() {
  if (!arenaData) return [];
  if (!selectedArenaScenario) return arenaData.items;
  return arenaData.items.filter(it => it.scenario_id === selectedArenaScenario);
}

function renderArenaFilters() {
  const box = $('arena-scenarios');
  if (!box || !arenaData) return;
  box.replaceChildren();
  const counts = new Map();
  for (const it of arenaData.items) counts.set(it.scenario_id, (counts.get(it.scenario_id) || 0) + 1);

  const mkBtn = (scId, label) => {
    const btn = el('button', null, label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(selectedArenaScenario === scId));
    btn.onclick = () => {
      selectedArenaScenario = scId;
      renderArenaFilters();
      renderArenaCards();
    };
    box.append(btn);
  };

  mkBtn(0, `${t().arenaAll} (${arenaData.items.length})`);
  for (const sc of arenaData.scenarios) {
    mkBtn(sc.id, `${sc[lang]} · ${counts.get(sc.id) || 0}`);
  }
  const vis = filteredArenaItems();
  $('arena-count').textContent = t().arenaCount(vis.length, arenaData.items.length);
}

function renderArenaCards() {
  const root = $('arena-cards');
  if (!root || !arenaData) return;
  root.replaceChildren();
  $('arena-note').textContent = arenaData.distribution_note[lang];
  for (const item of filteredArenaItems()) {
    const selected = currentArena === item;
    const btn = el('button', 'nn-card' + (selected ? ' selected' : ''));
    btn.type = 'button';
    btn.dataset.arena = item.id;
    btn.setAttribute('aria-pressed', String(selected));
    const top = el('div', 'nn-card-top');
    const scLabel = lang === 'zh'
      ? `场景${item.scenario_id} · Stage B ${item.stageB_weight} · ${item.units}`
      : `S${item.scenario_id} · Stage B ${item.stageB_weight} · ${item.units}`;
    top.append(
      el('span', 'nn-card-round', scLabel),
      el('span', 'badge ' + item.result, resText(item.result))
    );
    const title = el('h3', null, item.title[lang]);
    const meta = el('p', 'nn-card-meta',
      `${clockFrame(item.frame)} (${item.frame}f) · ${t().arenaShotsMoves(item.shots, item.moves)} · ${t().arenaRemain(item.end_own_cnt, item.end_enemy_cnt)}`);
    const special = item.real_terrain || item.has_buildings;
    const tag = el('span', 'nn-arena-tag' + (special ? ' is-special' : ''), item.terrain[lang]);
    btn.append(top, title, meta, tag);
    btn.onclick = () => selectArena(item, true);
    root.append(btn);
  }
  if (currentArena) renderArenaHeader();
}

function renderArenaHeader() {
  if (!currentArena) return;
  $('arena-playing').textContent = currentArena.title[lang];
  const badge = $('arena-result-badge');
  badge.className = 'badge ' + currentArena.result;
  badge.textContent = resText(currentArena.result);
  $('arena-viewer').title = currentArena.title[lang];
  $('arena-meta').textContent =
    `${currentArena.file.split('/').pop()} · ${(currentArena.bytes / 1024).toFixed(1)} KB · `
    + `${t().seed} ${currentArena.seed} · ${currentArena.units} · `
    + `${t().arenaShotsMoves(currentArena.shots, currentArena.moves)} · `
    + `${t().arenaRemain(currentArena.end_own_cnt, currentArena.end_enemy_cnt)} · `
    + `SHA256 ${currentArena.sha256.slice(0, 12)}…`;
}

function renderArenaHud() {
  if (!currentArena) return;
  const { frame, playing, viewer } = arenaPlayer;
  $('arena-play').textContent = playing ? t().pause : t().play;
  $('arena-clock').textContent = `${clockFrame(frame)} / ${clockFrame(currentArena.frame)} · ${t().frame} ${frame}`;
  $('arena-seek').value = frame;
  $('arena-status').textContent = viewer ? t().ready : t().loading;
}

function pollArena(ts) {
  arenaPlayer.raf = requestAnimationFrame(pollArena);
  const w = viewerWindow('arena-viewer');
  if (!w || !currentArena || w.location.href !== $('arena-viewer').src) return;
  if (!arenaPlayer.viewer) {
    arenaPlayer.viewer = w;
    setWindowSpeed(w, arenaPlayer.speed);
    $('arena-play').disabled = false;
    $('arena-seek').disabled = false;
  }
  if (arenaPlayer.viewApplied !== arenaPlayer.view && applyViewToWindow(w, currentArena.left_name, arenaPlayer.view)) {
    arenaPlayer.viewApplied = arenaPlayer.view;
  }
  if (arenaPlayer.liveSeek != null) {
    w.pendingRequestedReplayFrame = arenaPlayer.liveSeek;
    w.hold_viewer_main_loop_awake?.(2000);
    w.resume_viewer_main_loop?.();
    arenaPlayer.target = { frame: arenaPlayer.liveSeek, since: ts };
    arenaPlayer.liveSeek = null;
  }
  const observed = Math.min(currentArena.frame, w._replay_get_value(2));
  const target = arenaPlayer.target;
  if (target && Math.abs(observed - target.frame) > 6 && ts - target.since < 20000) {
    arenaPlayer.frame = target.frame;
  } else {
    arenaPlayer.target = null;
    arenaPlayer.frame = observed;
  }
  const speed = String(w._replay_get_value(0));
  if (Array.from($('arena-speed').options).some(o => o.value === speed)) {
    $('arena-speed').value = speed;
  }
  arenaPlayer.playing = !w._replay_get_value(1);
  renderArenaHud();
}

function selectArena(item, updateUrl) {
  currentArena = item;
  if (updateUrl) {
    const url = new URL(location.href);
    url.searchParams.set('arena', item.id);
    url.searchParams.set('lang', lang);
    history.replaceState(history.state, '', url);
  }
  $('arena-pane').hidden = false;
  Object.assign(arenaPlayer, {
    viewer: null, frame: 0, playing: false, viewApplied: null, liveSeek: null, target: null,
  });
  $('arena-seek').max = item.frame;
  $('arena-play').disabled = true;
  $('arena-seek').disabled = true;
  $('arena-download').href = item.file;
  $('arena-viewer').src = buildViewerUrl(item.file, item.sha256, item.left_label[lang], {
    self_name: item.left_name,
    opponent_name: item.right_name,
    opponent: item.right_label[lang],
  });
  renderArenaCards();
  renderArenaHud();
  cancelAnimationFrame(arenaPlayer.raf);
  arenaPlayer.raf = requestAnimationFrame(pollArena);
  if (updateUrl) {
    $('arena-pane').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

async function loadArena() {
  try {
    const r = await fetch('data/arena-replays.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    arenaData = await r.json();
    renderArenaFilters();
    renderArenaCards();
    const reqArena = new URLSearchParams(location.search).get('arena');
    const item = reqArena ? arenaData.items.find(x => x.id === reqArena) : null;
    if (item) selectArena(item, false);
  } catch (err) {
    $('arena-error').hidden = false;
    console.error('Unable to load arena replays', err);
  }
}

async function loadPluto() {
  try {
    const response = await fetch('data/pluto-v2-base.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    plutoItems = await response.json();
    for (const item of plutoItems) {
      // Samples contain the frame, seven cumulative action counts, and accepted unit orders.
      item.samples = item.samples.map(sample => ({frame:sample[0], kinds:sample.slice(1,8), accepted:sample[8]}));
    }
    const requested = new URLSearchParams(location.search).get('pluto');
    const item = plutoItems.find(replay => replay.id === requested);
    if (item) selectPluto(item, false);
    else renderPluto();
    return Boolean(item);
  } catch (error) {
    $('pluto-error').hidden = false;
    console.error('Unable to load Pluto replays', error);
    return false;
  }
}

function loadBothPlayers() {
  if (!currentPair) return;
  state.base = { viewApplied: null, frame: 0, lastRendered: -1, playing: false, liveSeek: null, liveTarget: null };
  state.nn = { viewApplied: null, frame: 0, lastRendered: -1, playing: false, liveSeek: null, liveTarget: null };

  const baseName = lang === 'zh' ? '我方 · 原版v4' : 'Ours · Baseline v4';
  const nnName = lang === 'zh' ? '我方 · 神经网络' : 'Ours · Neural Micro';
  $('base-viewer').src = buildViewerUrl(currentPair.baseline.file, currentPair.baseline.sha256, baseName);
  $('nn-viewer').src = buildViewerUrl(currentPair.neural.file, currentPair.neural.sha256, nnName);

  cancelAnimationFrame(state.raf);
  state.raf = requestAnimationFrame(tick);
}

function pollSide(sideKey, iframeId, maxFrame, ts) {
  const stSide = state[sideKey];
  const w = viewerWindow(iframeId);
  if (sideKey === 'base') $('base-status').textContent = w ? t().ready : t().loading;
  if (!w) return;

  if (stSide.viewApplied !== state.view) {
    if (applyViewToWindow(w, currentPair.self_name)) {
      stSide.viewApplied = state.view;
      setWindowSpeed(w, state.speed);
    }
  }
  stSide.playing = !w._replay_get_value(1);
  const playBtn = $(sideKey === 'base' ? 'base-play' : 'nn-play');
  playBtn.textContent = stSide.playing ? t().pause : t().play;

  if (stSide.liveSeek != null) {
    w.pendingRequestedReplayFrame = stSide.liveSeek;
    if (typeof w.hold_viewer_main_loop_awake === 'function') w.hold_viewer_main_loop_awake(2000);
    if (typeof w.resume_viewer_main_loop === 'function') w.resume_viewer_main_loop();
    stSide.liveTarget = { frame: stSide.liveSeek, since: ts };
    stSide.liveSeek = null;
  } else if (w.pendingRequestedReplayFrame == null) {
    const f = Math.min(maxFrame, w._replay_get_value(2));
    const target = stSide.liveTarget;
    if (target && Math.abs(f - target.frame) > 24 && ts - target.since < 18000) return;
    stSide.liveTarget = null;
    if (f !== stSide.lastRendered) {
      stSide.frame = f;
      if (sideKey === 'base') renderBaseFrame();
      else renderNeuralFrame();
    }
  }
}

function tick(ts) {
  state.raf = requestAnimationFrame(tick);
  if (!currentPair) return;
  pollSide('base', 'base-viewer', currentPair.baseline.frame, ts);
  pollSide('nn', 'nn-viewer', currentPair.neural.frame, ts);
}

async function selectPair(pairId, updateUrl) {
  if (!indexData) return;
  const found = indexData.items.find(x => x.id === pairId) || indexData.items[0];
  if (!found) return;
  currentPair = found;
  telemetry = null;

  if (updateUrl) {
    const url = new URL(location.href);
    url.searchParams.set('id', found.id);
    url.searchParams.set('lang', lang);
    history.replaceState(history.state, '', url);
  }

  renderCards();
  renderPairStatic();
  loadBothPlayers();

  try {
    const res = await fetch(found.neural.telemetry, { cache: 'no-cache' });
    if (res.ok) {
      telemetry = await res.json();
      if (currentPair && currentPair.id === found.id) {
        renderHeatbarAndBursts();
        renderNeuralFrame();
      }
    }
  } catch {}
}

function jumpBurst(dir) {
  if (!telemetry || !telemetry.bursts || !telemetry.bursts.length) return;
  const bursts = telemetry.bursts;
  const f = Math.round(state.nn.frame);
  let target = null;
  if (dir > 0) {
    target = bursts.find(b => b.start > f + 24) || bursts[0];
  } else {
    for (let i = bursts.length - 1; i >= 0; i--) {
      if (bursts[i].start < f - 48) { target = bursts[i]; break; }
    }
    if (!target) target = bursts[bursts.length - 1];
  }
  if (target) seekBoth(target.start, false);
}

function translate() {
  document.querySelectorAll('[data-i18n]').forEach(node => {
    const v = t()[node.dataset.i18n];
    if (typeof v === 'string') node.textContent = v;
  });
  $('base-fs').textContent = t()[document.fullscreenElement === $('base-screen') ? 'exitFullscreen' : 'fullscreen'];
  $('nn-fs').textContent = t()[document.fullscreenElement === $('nn-screen') ? 'exitFullscreen' : 'fullscreen'];
  $('pluto-fs').textContent = t()[document.fullscreenElement === $('pluto-screen') ? 'exitFullscreen' : 'fullscreen'];
  $('arena-fs').textContent = t()[document.fullscreenElement === $('arena-screen') ? 'exitFullscreen' : 'fullscreen'];
  renderStages();
  if (arenaData) {
    renderArenaFilters();
    renderArenaCards();
    if (currentArena) renderArenaHud();
  }
  if (!indexData) return;
  renderSummary();
  renderFilters();
  renderCards();
  if (currentPair) renderPairStatic();
}

// Event wiring
$('nn-view').onclick = e => {
  const btn = e.target.closest('[data-view]');
  if (!btn) return;
  state.view = btn.dataset.view;
  state.base.viewApplied = null;
  state.nn.viewApplied = null;
  for (const b of $('nn-view').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b === btn));
  }
};

$('nn-play-both').onclick = () => {
  if (!currentPair) return;
  setWindowPlaying(viewerWindow('base-viewer'), state.base, true, currentPair.baseline.frame);
  setWindowPlaying(viewerWindow('nn-viewer'), state.nn, true, currentPair.neural.frame);
};
$('nn-pause-both').onclick = () => {
  if (!currentPair) return;
  setWindowPlaying(viewerWindow('base-viewer'), state.base, false, currentPair.baseline.frame);
  setWindowPlaying(viewerWindow('nn-viewer'), state.nn, false, currentPair.neural.frame);
};
$('nn-sync-frame').onclick = () => {
  if (!currentPair) return;
  seekSide('base', state.nn.frame, false);
};
$('nn-prev-burst').onclick = () => jumpBurst(-1);
$('nn-next-burst').onclick = () => jumpBurst(1);
$('nn-speed').onchange = e => {
  state.speed = +e.target.value;
  setWindowSpeed(viewerWindow('base-viewer'), state.speed);
  setWindowSpeed(viewerWindow('nn-viewer'), state.speed);
};

$('base-play').onclick = () => {
  if (!currentPair) return;
  setWindowPlaying(viewerWindow('base-viewer'), state.base, !state.base.playing, currentPair.baseline.frame);
};
$('nn-play').onclick = () => {
  if (!currentPair) return;
  setWindowPlaying(viewerWindow('nn-viewer'), state.nn, !state.nn.playing, currentPair.neural.frame);
};
$('base-seek').oninput = e => seekSide('base', +e.target.value, false);
$('nn-seek').oninput = e => seekSide('nn', +e.target.value, false);

$('base-fs').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('base-screen').requestFullscreen();
  } catch {}
};
$('nn-fs').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('nn-screen').requestFullscreen();
  } catch {}
};
$('pluto-view').onclick = e => {
  const button = e.target.closest('[data-view]');
  if (!button) return;
  plutoPlayer.view = button.dataset.view;
  plutoPlayer.focusFrame = null;
  plutoHighlight.setEnabled(plutoPlayer.view === 'highlight');
  for (const b of $('pluto-view').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === button));
};
function seekPlutoOrder(direction) {
  const w = plutoPlayer.viewer;
  if (!w) return;
  const nearby = plutoPlayer.focusFrame ?? w._replay_get_value(2);
  const next = plutoHighlight.orderFrame(nearby, direction);
  if (next == null) return;
  setWindowPlaying(w, plutoPlayer, false, currentPluto.frame);
  plutoPlayer.focusFrame = plutoPlayer.liveSeek = next;
}
$('pluto-prev-order').onclick = () => seekPlutoOrder(-1);
$('pluto-next-order').onclick = () => seekPlutoOrder(1);
$('pluto-focus').onclick = () => plutoHighlight.focus(plutoPlayer.viewer);
$('pluto-speed').onchange = e => {
  plutoPlayer.speed = Number(e.target.value);
  setWindowSpeed(plutoPlayer.viewer, plutoPlayer.speed);
};
$('pluto-play').onclick = () => {
  plutoPlayer.focusFrame = null;
  if (currentPluto) setWindowPlaying(plutoPlayer.viewer, plutoPlayer, !plutoPlayer.playing, currentPluto.frame);
};
$('pluto-seek').oninput = e => {
  plutoPlayer.focusFrame = null;
  plutoPlayer.liveSeek = Number(e.target.value);
};
$('pluto-prev').onclick = () => jumpPluto(-1);
$('pluto-next').onclick = () => jumpPluto(1);
$('pluto-fs').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('pluto-screen').requestFullscreen();
  } catch {}
};
$('arena-view').onclick = e => {
  const btn = e.target.closest('[data-view]');
  if (!btn) return;
  arenaPlayer.view = btn.dataset.view;
  arenaPlayer.viewApplied = null;
  for (const b of $('arena-view').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === btn));
};
$('arena-speed').onchange = e => {
  arenaPlayer.speed = Number(e.target.value);
  setWindowSpeed(arenaPlayer.viewer, arenaPlayer.speed);
};
$('arena-play').onclick = () => {
  if (currentArena) setWindowPlaying(arenaPlayer.viewer, arenaPlayer, !arenaPlayer.playing, currentArena.frame);
};
$('arena-seek').oninput = e => {
  arenaPlayer.liveSeek = Number(e.target.value);
};
$('arena-fs').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('arena-screen').requestFullscreen();
  } catch {}
};
document.addEventListener('fullscreenchange', translate);
document.addEventListener('site-language-change', e => {
  lang = e.detail;
  translate();
  renderPluto();
  if (currentPluto) renderPlutoHud();
});

async function boot() {
  const reqLang = new URLSearchParams(location.search).get('lang');
  lang = reqLang === 'zh' || reqLang === 'en' ? reqLang : (document.documentElement.lang === 'zh-CN' ? 'zh' : 'en');
  translate();
  loadArena();
  const pluto = loadPluto();
  try {
    const r = await fetch('data/index.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    indexData = await r.json();
    translate();
    const reqId = new URLSearchParams(location.search).get('id');
    const initial = (reqId && indexData.items.find(x => x.id === reqId)) ? reqId : indexData.items[0]?.id;
    if (initial && !(await pluto)) await selectPair(initial, false);
  } catch (err) {
    $('nn-error').hidden = false;
    $('nn-error-detail').textContent = String(err.message || err);
  }
}

boot();
