'use strict';

const $ = id => document.getElementById(id);
let games, game, player, viewer, timer, target, follow = true, state = 'loading', error = '';
let lang = document.documentElement.lang.startsWith('zh') ? 'zh' : 'en';
const tr = (zh, en) => lang === 'zh' ? zh : en;

const captions = {
  rl: ['旧版 RL 对射', 'Previous RL', '同一开局，旧版先失一兵', 'First loss in the old RL duel',
    '双方各有 3 名龙骑士。第 180 帧，我方剩 2 名，Pluto 仍有 3 名。可与第 02 场的同一开局对照。旧版包含规则回退。',
    'Each side starts with three Dragoons. At frame 180 the earlier RL build has two left, Pluto three. Compare the identical setup in 02. The RL build includes fallback rules.'],
  duel: ['V3 对射', 'V3 duel', '3 对 3 的最后一击', 'Last shot in the 3v3',
    '第 360 帧双方仍各有 3 名龙骑士。接下来 107 帧内有 5 名龙骑士阵亡，V3 最后保住了 1 名。两场对射只展示具体打法。',
    'Both armies still have three Dragoons at frame 360. Five fall in the next 107 frames. V3 keeps one alive. These two examples illustrate individual fights.'],
  mixed: ['混编 A', 'Mixed A', '同样剩 8 个兵，谁还在输出？', 'Eight units each. How many Dragoons?',
    '第 360 帧，V3 和 Pluto 的生命与护盾总和分别是 937 和 934，但龙骑士数量是 4 对 6。到第 960 帧，V3 只剩 1 名狂热者。',
    'At frame 360 the armies have 937 and 934 combined HP and shields, but four versus six Dragoons. By frame 960 only one V3 Zealot remains.'],
  reverse: ['混编 B', 'Mixed B', '换边后，V3 保留了更多龙骑士', 'More V3 Dragoons survive the side swap',
    '与第 03 场交换初始位置。第 360 帧双方的狂热者都已阵亡，V3 还保有 6 名龙骑士。到时限仍是 3 对 2，记为超时。',
    'Starting sides are swapped from 03. All Zealots are gone by frame 360, with six V3 Dragoons still alive. At the limit V3 leads 3 to 2, recorded as a timeout.'],
  line: ['交错阵型', 'Mixed line', '近战和远程排在同一条线上', 'Zealots and Dragoons in one line',
    '双方各有 4 名狂热者和 6 名龙骑士。第 180 帧，V3 已损失 1 名龙骑士。交战结束时，Pluto 的 6 名龙骑士全部存活。',
    'Each side fields four Zealots and six Dragoons. V3 loses a Dragoon before frame 180. All six Pluto Dragoons survive the engagement.'],
  ramp: ['坡道战', 'Ramp', 'Destination 坡道上的混编战', 'Fighting on the Destination ramp',
    '把同样的兵种组合放到真实地图的坡道上。第 360 帧，V3 和 Pluto 各剩 3 名狂热者，龙骑士数量已是 3 对 6。',
    'The same unit mix now fights on a real map. At frame 360 both sides have three Zealots left, but V3 has three Dragoons to Pluto’s six.'],
  dragoon: ['6 对 6 龙骑士', '6v6 Dragoons', '龙骑士从 3 对 3 扩大到 6 对 6', 'Six Dragoons on each side',
    '对照第 02 场。第 360 帧，双方还剩 5 名和 6 名龙骑士。到第 712 帧，V3 已全灭，Pluto 还剩 4 名。',
    'Compare with 02. V3 has five Dragoons to Pluto’s six at frame 360. At frame 712 Pluto has four left and V3 has none.'],
  zealot: ['5 对 5 狂热者', '5v5 Zealots', '狂热者近距离交战', 'Zealots at close range',
    '双方各有 5 名狂热者。第 360 帧，V3 已经损失 1 名。到时间上限时，V3 剩 1 名，Pluto 的 5 名狂热者全部存活。',
    'Five Zealots start on each side. V3 has lost one at frame 360. At the time limit one V3 Zealot and all five Pluto Zealots survive.'],
  choke: ['狭窄路口', 'Choke point', 'Destination 狭窄路口的混编战', 'A narrow passage on Destination',
    '与第 06 场使用相同兵力。第 360 帧双方仍然满员。到第 960 帧，V3 只剩 2 名龙骑士，Pluto 仍有 6 名。',
    'The armies match those in 06. No units have fallen at frame 360. At frame 960 V3 has two Dragoons left and Pluto still has six.']
};
const model = g => g.id === 'rl' ? 'RL 607' : 'V3';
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
  return tr('超时', 'Timeout');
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
  $('intro').textContent = tr('12 月第二次汇报精选 9 场。双方兵力相同，直接交战，不采矿、不造兵。胜负均从我方视角记录。', 'December report 02. Nine selected battles with equal armies, no mining or production. Results are from our perspective.');
  $('foot').textContent = tr('红色为我方，蓝色为 Pluto。第 01 场为旧版自博弈模型，第 02–09 场为先模仿 Pluto 再强化学习的 V3。回放沿用原始 .rep 文件，首次加载游戏数据约 90 MB。', 'We play red, Pluto blue. 01 uses the earlier self-play build. 02–09 use V3 trained by imitation and reinforcement learning. Original .rep files. First visit loads about 90 MB of game data.');
  $('matches').replaceChildren(...games.map((g,i) => {
    const link = document.createElement('a');
    link.href = matchURL(g);
    const meta = document.createElement('small');
    meta.textContent = number(i) + ' / ' + result(g);
    link.append(meta, tr(...captions[g.id].slice(0,2)));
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
  $('verdict').textContent = tr('第 '+game.lock+' 帧判定 · ','Frame '+game.lock+' · ') + result(game);
  $('note').textContent = tr('按生命值大于零统计存活单位，一方全灭即判胜负。到第 960 帧仍有双方单位存活，记为超时。可点击帧号暂停复盘。', 'Units with positive HP count as alive. Elimination decides the winner. If both sides survive to frame 960 the result is a timeout. Select a frame to review it.');
  $('chapters').replaceChildren(...[0,180,360,game.lock].map(f => {
    const b = document.createElement('button');
    b.textContent = f === 0 ? tr('开局','Start') : tr(f+' 帧','F'+f);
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
  $('play').textContent = tr('播放','Play');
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
fetch('matches.json',{cache:'no-cache'}).then(r => r.json()).then(data => { games = data; load(); }).catch(fail);
