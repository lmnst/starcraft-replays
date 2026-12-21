'use strict';

const $ = id => document.getElementById(id);
let games, game, player, viewer, timer, target, follow = true, state = 'loading', error = '';
let lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en';
const tr = (zh, en) => lang === 'zh' ? zh : en;

const captions = {
  'duel': ['V3 · 龙骑士 3 对 3（原始测试）', 'V3 · 3v3 Dragoons (original test)', 'V3 赢下最后的单挑', 'V3 wins the final duel',
    '这是 V3 在原始 24 场测试中的胜局。第 360 帧双方各有 3 名龙骑士，随后打成一对一。第 467 帧，V3 击败 Pluto 最后一名龙骑士。',
    'This win comes from the original 24-game V3 test. Each side still has three Dragoons at frame 360. The fight comes down to a duel, and V3 eliminates the final Pluto Dragoon at frame 467.'],
  'rl-3v3': ['旧版 · 龙骑士 3 对 3', 'RL · 3v3 Dragoons', '从一打二追到单挑', 'Down to a duel',
    '第 351 帧，旧版只剩 1 名龙骑士，对面还有 2 名。第 498 帧，双方各剩 1 名，Pluto 在 32 帧后拿下最后一击。',
    'RL has one Dragoon against two at frame 351. The fight becomes a duel at frame 498. Pluto lands the final shot 32 frames later.'],
  'rl-6v6': ['旧版 · 龙骑士 6 对 6', 'RL · 6v6 Dragoons', '率先击杀，却没能保住优势', 'An early lead slips away',
    '第 658 帧，旧版率先击杀 1 名龙骑士。第 855 帧，场上兵力变为 2 对 4。Pluto 的这 4 名龙骑士一直存活到最后。',
    'RL scores the first kill at frame 658. By frame 855, it is down to two Dragoons against four. All four of Pluto’s survivors make it to the end.'],
  'rl-mix': ['旧版 · 混编', 'RL · Mixed', '最先阵亡的是两名龙骑士', 'Two Dragoons fall first',
    '双方各有 4 名狂热者和 6 名龙骑士。旧版在第 686、706 帧接连损失两名龙骑士。到第 1016 帧，剩下的两名龙骑士要面对 Pluto 的 7 个单位。',
    'Each army starts with four Zealots and six Dragoons. RL loses Dragoons at frames 686 and 706. At frame 1016 its last two Dragoons face seven units.'],
  'v3-3v3': ['V3 · 龙骑士 3 对 3', 'V3 · 3v3 Dragoons', '率先击杀，随后连失两兵', 'The lead changes in 41 frames',
    '第 215 帧，V3 率先击杀一名龙骑士，取得 3 对 2 的优势。但在接下来的 41 帧里，V3 连续损失两名龙骑士，局面变为 1 对 2。',
    'V3 gets the first kill at frame 215, taking a three-to-two lead. It loses two Dragoons over the next 41 frames, leaving one against two.'],
  'v3-6v6': ['V3 · 龙骑士 6 对 6', 'V3 · 6v6 Dragoons', '第一轮交换后，兵力差距拉开', 'An uneven opening exchange',
    '第 269 帧到第 359 帧，V3 连续损失 3 名龙骑士。到第 386 帧，Pluto 才损失第一名龙骑士。此时场上是 3 对 5。',
    'V3 loses three Dragoons between frames 269 and 359. Pluto loses its first at frame 386, leaving V3 with three against five.'],
  'v3-mix': ['V3 · 混编', 'V3 · Mixed', '龙骑士先于狂热者全灭', 'V3 loses its ranged units first',
    '第 328 帧，V3 还剩 4 名龙骑士。到第 565 帧，V3 的 3 名狂热者仍在场，龙骑士却已全部阵亡。Pluto 还保有 5 名龙骑士。',
    'V3 has four Dragoons left at frame 328. By frame 565 it has lost them all while three of its Zealots are still alive. Pluto retains five Dragoons.'],
  'v3-zealots': ['V3 · 狂热者 5 对 5', 'V3 · 5v5 Zealots', '长时间追击后的近战', 'A long chase before the first kill',
    '直到第 917 帧，场上才出现第一名阵亡的狂热者。V3 剩下的最后一名狂热者在第 1686 帧击杀一名对手，45 帧后阵亡。',
    'The first Zealot falls at frame 917. The last V3 Zealot scores a kill at frame 1686 and falls 45 frames later.'],
  'v3-close': ['V3 · 近距离 5 对 5', 'V3 · Close 5v5', '缩短狂热者的起始间距', 'Zealots start closer together',
    '与第 07 场兵力相同，双方起始位置更近。第 566 帧，V3 已经只剩两名狂热者。第 951 帧，局面变成 1 对 5。',
    'Both sides have five Zealots as in 07, but start closer together. V3 is down to two at frame 566. By frame 951 it has one against five.'],
  'v3-line': ['V3 · 交错阵型', 'V3 · Mixed line', '狂热者全员在场，龙骑士已全灭', 'Four Zealots left, no Dragoons',
    '双方的狂热者和龙骑士交错站位。第 314 帧，V3 率先击杀一名狂热者。第 570 帧，V3 的 4 名狂热者全部存活，6 名龙骑士却已全部阵亡。',
    'Zealots and Dragoons alternate in the starting line. V3 kills a Zealot at frame 314. By frame 570 all four V3 Zealots are alive but all six Dragoons have fallen.']
};
const model = g => g.model;
const number = i => String(i + 1).padStart(2, '0');
function matchURL(g) {
  const url = new URL(location.href);
  url.searchParams.set('id', g.id);
  return url.href;
}
function result(g) {
  const [,a,b,c,d] = g.counts.at(-1);
  if (a + b === 0) return tr('负', 'Loss');
  if (c + d === 0) return tr('胜', 'Win');
  return tr('未决', 'Undecided');
}

function renderStatus() {
  const text = {
    loading: tr('正在加载游戏数据…', 'Loading game data…'),
    playing: tr('按回放帧同步剩余兵力', 'Unit counts synced to the replay'),
    end: tr('已到判定帧', 'Scoring frame reached'),
    error: tr('加载失败，请重试。', 'Could not load. Please retry.') + ' ' + error
  };
  $('status').textContent = text[state];
  $('retry').hidden = state !== 'error';
}
function render() {
  $('heading').textContent = tr('原版 Pluto 微操对照', 'Micro battles against Pluto v2.0');
  const wanted = new URLSearchParams(location.search).get('id');
  const retired = wanted && game.id !== wanted;
  const notice = retired ? tr('旧版链接对应的回放已撤下，当前显示第 01 场。', 'This replay has been retired. Showing match 01. ') : '';
  $('intro').hidden = !retired;
  $('intro').textContent = notice;
  $('foot').textContent = tr('第 01 至 09 场为不限时重赛，第 10 场为原始测试中的胜局。双方兵力相同，不采矿、不造兵。首次加载游戏数据约 90 MB。', 'Matches 01–09 are rematches without a fixed time limit. Match 10 is a win from the original test. Both sides start with equal forces and there is no mining or production. The first visit loads about 90 MB of game data.');
  $('matches').replaceChildren(...games.map((g,i) => {
    const link = document.createElement('a');
    link.href = matchURL(g);
    if (g.id === 'duel') link.dataset.win = '';
    const meta = document.createElement('small');
    meta.textContent = number(i);
    link.append(meta, tr(...captions[g.id].slice(0,2)) + ' · ' + result(g));
    if (game === g) link.setAttribute('aria-current','true');
    return link;
  }));
  const c = captions[game.id];
  $('code').textContent = number(games.indexOf(game)) + ' / ' + model(game) + ' vs PLUTO 2.0';
  $('title').textContent = tr(c[2],c[3]);
  $('description').textContent = tr(c[4],c[5]);
  $('units').textContent = tr('剩余兵力','Survivors');
  $('z').textContent = tr('狂热者','Zealots');
  $('d').textContent = tr('龙骑士','Dragoons');
  $('model').textContent = model(game);
  $('model').dataset.color = game.side ? 'blue' : 'red';
  $('opponent').dataset.color = game.side ? 'red' : 'blue';
  $('verdict').textContent = tr('第 ' + game.lock + ' 帧 · ', 'Frame ' + game.lock + ' · ') + model(game) + ' ' + result(game);
  $('note').textContent = tr('点击帧号暂停复盘。兵力按回放逐帧统计，一方全灭时停止播放。', 'Select a frame to pause there. Counts follow the replay until one army is eliminated.');
  const i = games.indexOf(game);
  const other = [3,4,5,0,1,2,7,6,5,3][i];
  $('compare').href = matchURL(games[other]);
  $('compare').textContent = tr('对照第 ' + number(other) + ' 场 · ', 'Compare ' + number(other) + ' · ') + tr(...captions[games[other].id].slice(0,2)) + ' →';
  $('chapters').replaceChildren(...[0,...game.marks,game.lock].map(f => {
    const b = document.createElement('button');
    b.textContent = f === 0 ? tr('开局','Start') : f === game.lock ? tr('终局','End') : tr(f+' 帧','F'+f);
    b.disabled = !viewer;
    b.onclick = () => jump(f);
    return b;
  }));
  $('download').textContent = tr('下载原始回放 .rep','Download original .rep');
  $('download').href = 'reps/' + game.id + '.rep';
  $('camera').textContent = tr('跟随镜头','Follow');
  $('full').textContent = document.fullscreenElement ? tr('退出全屏','Exit') : tr('全屏','Fullscreen');
  $('retry').textContent = tr('重试','Retry');
  $('seek').setAttribute('aria-label', tr('回放进度','Replay position'));
  $('play').textContent = state === 'end' ? tr('重播','Replay') : viewer && !viewer._replay_get_value(1) ? tr('暂停','Pause') : tr('播放','Play');
  renderStatus();
}
function update(f) {
  const values = game.counts.findLast(row => row[0] <= f);
  ['z0','d0','z1','d1'].forEach((id,i) => $(id).textContent = values[i+1]);
  $('clock').textContent = f + ' / ' + game.lock;
  $('seek').value = f;
  if (viewer && follow) {
    const next = Math.min(game.camera.length-1, Math.floor(f/12)+1);
    const a = game.camera[next-1], b = game.camera[next];
    const xy = i => Math.round(a[i]+(b[i]-a[i])*(f-a[0])/(b[0]-a[0]));
    const center = viewer._ui_set_screen_center_manual || viewer._ui_set_screen_center;
    if (center) center(xy(1), xy(2));
  }
}
function wake() {
  viewer.hold_viewer_main_loop_awake?.(2000);
  viewer.resume_viewer_main_loop?.();
}
function jump(frame, paused = true) {
  if (!viewer) return;
  viewer._replay_set_value(1,1);
  target = { frame, paused, since: performance.now() };
  viewer.pendingRequestedReplayFrame = frame;
  wake();
}
function fail(reason) {
  clearInterval(timer);
  state = 'error';
  error = String(reason).slice(0,120);
  renderStatus();
}
function tick() {
  if (!viewer) {
    const w = player.contentWindow;
    if (!w.main_has_been_called || !w._replay_get_value || !w._replay_get_value(4)) return;
    viewer = w;
    $('play').disabled = $('seek').disabled = false;
    $('chapters').querySelectorAll('button').forEach(b => b.disabled = false);
    viewer._replay_set_value(0,1);
    viewer._replay_set_value(1,0);
  }
  const current = viewer._replay_get_value(2);
  if (target) {
    if (current !== target.frame && performance.now()-target.since < 4000) return;
    if (!target.paused && current === target.frame) {
      viewer._replay_set_value(1,0);
      wake();
    }
    target = null;
  }
  if (current >= game.lock && viewer.pendingRequestedReplayFrame == null) {
    viewer._replay_set_value(1,1);
    if (current > game.lock) jump(game.lock);
    state = 'end';
  } else state = 'playing';
  const paused = viewer._replay_get_value(1);
  $('play').textContent = state === 'end' ? tr('重播','Replay') : paused ? tr('播放','Play') : tr('暂停','Pause');
  update(Math.min(current,game.lock));
  renderStatus();
}
function load() {
  clearInterval(timer);
  game = games.find(g => g.id === new URLSearchParams(location.search).get('id')) || games[0];
  viewer = null;
  target = null;
  state = 'loading';
  $('play').disabled = $('seek').disabled = true;
  $('seek').max = game.lock;
  render();
  update(0);
  const url = new URL('../viewer/native.html',location.href);
  const rep = new URL($('download').href);
  rep.searchParams.set('v',game.hash);
  url.search = new URLSearchParams({rep:rep.href,lang,nick1:game.names[0],name1:model(game),nick2:game.names[1],name2:'Pluto v2.0'});
  player = document.createElement('iframe');
  player.title = model(game) + ' vs Pluto';
  player.allowFullscreen = true;
  player.src = url.href;
  $('player').replaceChildren(player);
  timer = setInterval(tick,50);
}
$('play').onclick = () => {
  if (state === 'end') jump(0,false);
  else {
    viewer._replay_set_value(1,viewer._replay_get_value(1) ? 0 : 1);
    wake();
  }
};
$('seek').oninput = e => jump(Number(e.target.value));
$('camera').onclick = () => $('camera').setAttribute('aria-pressed',String(follow = !follow));
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen();
$('retry').onclick = () => location.reload();
document.addEventListener('fullscreenchange', () => { if (game) render(); });
document.addEventListener('site-language-change', e => {
  lang = e.detail.language;
  if (!game) return;
  render();
  player.contentWindow.postMessage({type:'replay-language',lang},location.origin);
});
window.addEventListener('message', e => {
  if (e.origin !== location.origin || e.source !== player?.contentWindow || e.data?.type !== 'pilot-status') return;
  if (e.data.state === 'error') fail(e.data.message);
  if (e.data.state === 'download' && !viewer) $('status').textContent = tr('加载游戏数据 ','Loading game data ') + Math.round(e.data.percent) + '%';
});
fetch('matches.json?v=a068b0495a7d',{cache:'no-cache'}).then(r => r.json()).then(data => { games = data; load(); }).catch(fail);
