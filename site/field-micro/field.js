import { Battle } from './battle.js';
const $ = id => document.getElementById(id);
const set = (id, label) => $(id).textContent = label;
const html = (id, markup) => $(id).innerHTML = markup;
const zh = () => document.documentElement.lang === 'zh-CN';
const L = (cn,en) => zh() ? cn : en;
const fmt = n => n.toLocaleString('en-US');
const diff = n => (n>0?'+':n<0?'−':'') + fmt(Math.abs(n));
const tone = n => n>0?'good':n<0?'bad':'';
const ARM = ['A','J','V'];
const title = a => ({A:L('N2937 原版','Stock N2937'),J:L('V5 模仿后强化','V5 imitation + RL'),V:L('V5 弹体修正','V5 projectile fix')})[a];
const result = v => v.win ? L('胜','Win') : L('负','Loss');
const rate = (w,n) => (100*w/n).toFixed(2)+'%';
const mapLabel = m => m==='HeartbreakRidge'?'Heartbreak Ridge':m;
const cases = [
  {id:'locutus',block:'tb-031',frame:21952,actor:310,lo:21880,hi:22030,
   tag:['Locutus　补刀','Locutus · Last hit'],
   question:['同一套 V5 权重，为什么会选中不同目标？','Same V5 weights, different targets?'],
   note:['旧规则把已到终点的炮弹又算了一次，退回原目标 #411。修正后，#310 转火击杀 #403。它的价值是 125 + 2 × 50 = 225。','The old rule counted a shot that had already arrived and fell back to #411. With the fix, #310 switched to #403 and killed it. Its value was 125 + 2 × 50 = 225.']},
  {id:'bananabrain',block:'tc-018',frame:14320,actor:294,lo:14260,hi:14400,
   tag:['BananaBrain　局部得失','BananaBrain · Trade'],
   question:['补刀成功，为什么这场交战还亏了？','A clean last hit, but a losing trade?'],
   note:['第 14,342 帧，#294 击杀了只剩 14 点生命和护盾的龙骑士。第 11 号交战中我方损失 4,025 点资源，仍净亏 2,675 点。','At frame 14,342, #294 finished a Dragoon with 14 combined HP and shields. We lost 4,025 resources in fight 11, a net loss of 2,675.']},
  {id:'stardust',block:'tc-029',frame:9400,actor:246,lo:9360,hi:9460,
   tag:['Stardust　重复集火','Stardust · Overkill'],
   question:['修正后还会重复集火吗？','Can two Dragoons still waste a shot?'],
   note:['#246 和 #244 相隔 8 帧转火同一目标。#244 在第 9,430 帧完成击杀，#246 的弹体未命中。点下方两个选敌时刻查看。','Dragoons #246 and #244 switched to the same enemy eight frames apart. #244 killed it at frame 9,430. The other shot did not land. Compare the two picks below.']},
  {id:'skynet',block:'tb-059',frame:14872,actor:307,lo:14820,hi:14940,
   tag:['Skynet　赢局亏兵','Skynet · Costly win'],
   question:['赢下整局就说明微操更好吗？','Does winning mean better micro?'],
   note:['#307 保留目标，4 帧后友军先将其击杀。修正版赢下整局，却在部队交战中净亏 2,525 点。原版也赢了，净赚 800 点。','Dragoon #307 kept its target. An ally finished it four frames later. The fixed version won but traded at −2,525. Stock N2937 also won, with a net +800.']}
];
const drawing = new Battle($('battle'));
const base = new URL('./archive.html',location.href);
const metric = (label,value,cl='') => `<div class="metric"><span>${label}</span><strong class="${cl}">${value}</strong></div>`;
const button = (f,label,actor='') => `<button data-frame="${f}" data-actor="${actor}">${label} ${fmt(f)}</button>`;
function options(id,rows,value) {
  const node=$(id);
  node.replaceChildren(...rows.map(([val,text])=>new Option(text,val)));
  if(value!=null) node.value=String(value);
}
function selectText(id,str) { $(id).setAttribute('aria-label',str); $(id).title=str; }
function url(values={},anchor='') {
  const u=new URL(base);
  u.searchParams.set('lang',L('zh','en'));
  for (const [k,v] of Object.entries(values)) if(v!=null) u.searchParams.set(k,v);
  u.hash=anchor;
  return u.href;
}
const linkTo = (key,frame,pick) => url({match:key,frame,pick:pick?.row});
let blocks=[], picks=[], pair, arm, game, shots=[], story, selected, activeFight, change, camFocus;
let frame=0, low=0, high=0, excerpt=true, mode='both', running=false, stamp=0, tick=0, clock=0, request=0, abort;
let page=0, catalogueReady=false;
let pose='follow', fetching=false;
const filtered = () => blocks.filter(b=> (!$('map').value||b.map===$('map').value) &&
  (!$('opponent').value||b.opponent===$('opponent').value) && (!$('round').value||b.round===+$('round').value) &&
  `${b.id} ${b.seed} ${mapLabel(b.map)} ${b.opponent}`.toLowerCase().includes($('search').value.trim().toLowerCase()));
const picksFor = b => picks.filter(t=>t.key===b);
const currentKey = () => pair.id+'-'+arm;
function quickNav(){
  set('kicker',L('MICRO 03　/　实战微操复盘','MICRO 03   /   FIELD MICRO REVIEW'));
  set('population',L('两轮合并　120 组　360 局','2 rounds　120 groups　360 games'));
  set('results-link',L('查看三版战绩与全部对局  ↓','Compare results and browse all games ↓'));
  html('cases',cases.map((s,i)=>`<a href="${url({case:s.id})}" data-route aria-current="${s===story}"><span>0${i+1}</span>${L(...s.tag)}</a>`).join('')+
       `<a href="#games">${L('筛选对手与地图','Filter by bot & map')} ↓</a>`);
  set('title',story?L(...story.question):`${pair.opponent}  /  ${mapLabel(pair.map)}  ·  ${title(arm)}`);
}
function staticUI(){
  const names={
    'labels-t':['编号','IDs'],'orders-t':['指令','Orders'],'variants':['同组的三场独立对局','Three games under matched conditions'],
    'fight-label':['交战与净交换','Engagements & trades'],'pick-label':['弹体修正改变选敌的时刻','Decisions affected by the fix'],
    'change-label':['实际改令记录','Actual targeting changes'],'copy':['复制当前帧链接','Copy frame link'],
    'caveat':['每组固定地图、对手、主客场、出生位置、种子和模型副本。实际对局会各自演进，切换版本时跳到该局的关键片段。','Map, bot, hosting role, spawn, seed and replica match within a group. Games evolve independently. Switching versions opens a moment from that game.'],
    'result-tag':['N2937　/　两轮合并','N2937   /   BOTH ROUNDS'],
    'result-head':['三版战绩与部队交战净交换','Win rates and army trades'],
    'method-head':['如何计分、核验与解读同帧重算','Scoring, verification and limits of recomputation'],
    'archive':['全部 120 组对局','All 120 groups'],'how':['点击胜负与净交换查看对应对局','Choose a result to open its tactical review'],
    'reset':['重置','Reset'],'previous':['上一页','Previous'],'forward':['下一页','Next'],
    'footer':['OpenBW 本地实测　/　轨迹来自两轮真实对局','Local OpenBW matches   /   Two rounds of recorded events'],
    'up':['返回复盘 ↑','Back to player ↑'],
    'disclaimer':['二维日志复盘，单位位置每 6 帧采样，帧间位置为插值。开火、命中和阵亡使用事件帧。','2D log reconstruction. Positions are interpolated between six-frame samples. Shots, hits and deaths use recorded event frames.']
  };
  for(const [id,val] of Object.entries(names))set(id,L(...val));
  for(const [id,cn,en] of [['battle','战术地图，可拖动和缩放','Tactical map, drag or zoom'],['seek','回放进度','Seek by frame'],['back','后退一帧','Back one frame'],['next','前进一帧','Next frame'],['speed','播放速度','Playback speed'],['camera','镜头','Camera'],['opponent','对手','Opponent'],['map','地图','Map'],['round','轮次','Round'],['search','组号或种子','Group ID or seed']]) selectText(id,L(cn,en));
  $('search').placeholder=L('查组号或种子','Find group or seed');
  options('camera',[['follow',L('跟随','Follow')],['map',L('全图','Map')],['free',L('自由镜头','Free')]],pose);
  const filters=[['opponent',L('全部对手','All bots')],['map',L('全部地图','All maps')],['round',L('两轮','Both rounds')]];
  for(const [k,all] of filters){
    const values=[...new Set(blocks.map(x=>x[k]))].sort();
    options(k,[['',all],...values.map(v=>[v,k==='round'?L(`第 ${v} 轮`,`Round ${v}`):mapLabel(v)])],$(k).value);
  }
  fullLabel();
  showSummary();
  catalogue();
}
function showSummary(){
  const head=(arr)=>`<thead><tr>${arr.map(x=>`<th>${x}</th>`).join('')}</tr></thead>`;
  const sum=(arr,k)=>arr.reduce((s,v)=>s+Number(v[k]),0);
  html('summary',head(L(['选敌方式','第一轮','第二轮','合计胜 / 负','胜率','部队交战','每局净交换','有改令的对局'],['Policy','Round 1','Round 2','Wins / losses','Win rate','Fights','Net / game','Games with changes']))+
    '<tbody>'+ARM.map(a=>{
      const rows=blocks.map(b=>b.games[a]),w=sum(rows,'win');
      const net=sum(rows,'net')/rows.length;
      return `<tr><td>${title(a)}</td>${[1,2].map(i=>`<td>${sum(blocks.filter(b=>b.round===i).map(b=>b.games[a]),'win')} / 60</td>`).join('')}<td>${w} / ${rows.length-w}</td><td class="${a==='V'?'good':''}">${rate(w,rows.length)}</td><td>${sum(rows,'battles')}</td><td class="${tone(net)}">${net>0?'+':''}${net.toFixed(1)}</td><td>${rows.filter(t=>t.changes>0).length} / 120</td></tr>`;
    }).join('')+'</tbody>');
  set('interpretation',L('弹体修正版比原版多赢 6 局，每局净交换提高 350.4 点。净交换差的 95% 配对置信区间为 [−38.0, +738.9]。去掉 Skynet 和 Locutus，两版都是 60 胜 36 负。两款 V5 都学过 Pluto，无法单独归因于模仿学习。','The projectile fix won six more games than stock, gaining 350.4 resources per game. The paired 95% interval for the trade difference was [−38.0, +738.9]. Without Skynet and Locutus both went 60–36. Both V5 variants learned from Pluto, so these results do not isolate imitation learning.'));
  set('training-head',L('两版 V5 如何训练，实战时有何区别？','How the two V5 variants were trained and deployed'));
  const train=L([
    ['V5 模仿后强化','从 444 局 Pluto 对战中提取 7,729 次龙骑士选敌。网络根据距离、血盾和友军火力等信息预测优势方的目标，训练 10 轮。随后从 58 局历史规则对战中提取 104 个局部场景，加入 24 个人工场景反复对战，将后续敌我阵亡价值之差除以初始总兵力价值作为奖励，用 PPO 更新选敌策略。每个副本经历 44,800 个短回合、1,400 次强化学习更新。'],
    ['V5 弹体修正版','直接复用模仿后强化得到的三个副本，未重新训练。同组两版使用同一份权重。普通 V5 统计指向该目标的所有可见友方龙骑士弹体。修正版只计入剩余计时大于 0 且尚未到达飞行终点的弹体。两版都计入同帧已分配的火力，再按网络评分选敌。']
  ],[
    ['V5 imitation + RL','The network learned from 7,729 target choices by the stronger side in 444 Pluto games over 10 epochs. Inputs include distance, health, shields and allied fire. PPO then optimized target selection across 104 scenarios drawn from 58 historical games and 24 synthetic scenarios using subsequent enemy losses minus allied losses, scaled by starting army value. Each replica ran 44,800 short episodes and 1,400 PPO updates.'],
    ['V5 projectile fix','The fix reuses all three trained replicas without retraining. Each matched pair uses identical weights. Standard V5 counts all visible allied Dragoon projectiles aimed at a target. The fix counts only those with time left that have yet to reach their endpoint. Both include fire already assigned this frame and rank eligible targets using the network.']
  ]);
  html('training',train.map(([head,body])=>`<article><h3>${head}</h3><p>${body}</p></article>`).join(''));
  set('training-note',L('三次训练分别使用不同的随机种子，每个副本在每版各测 40 局。全部 360 局只用于评测。生产、调兵和走位均由 N2937 控制。','Three independent training seeds, 40 games per replica per variant. All 360 matches were evaluation only. N2937 handles production, deployment and movement.'));
  const terms=L([
    '单位价值按矿物 + 2 × 瓦斯计算，合体单位按组成成本折算。交战净交换为敌军阵亡价值减我军阵亡价值。按局加总时只计无静态防御参与的部队交战，工人及建筑另计。64 局没有符合条件的交战，记零。',
    '地图为 Benzene、Destination、Heartbreak Ridge。每版每轮对 10 个对手各打 6 局。全部 360 局自然结束。技术异常按原条件补跑，出生位不符的启动不计胜负。Stardust 与 tscmoo 使用本地候选版。',
    '预计每发对龙骑士扣 18 点、对狂热者扣 8 点，仅用于选敌，不代替伤害结算。',
    '对修正版的 3,726 个决策点固定输入和评分，旧规则会在 58 局的 291 个时刻选出不同目标。其中 192 次实际发令，99 次维持当前目标。同帧重算只描述选择，不预测后续战果。改令指实战中改变 C++ 原定目标，和新旧规则差异是不同的统计。',
    '两轮的原始 .rep 已清理，本页使用保存的指令、单位时间轴和交战记录。龙骑士选敌按当时可见信息重算，复盘图可显示双方。43 条常规攻击指令无法确定目标，未画出目标连线。所有模型改令都能定位目标。'
  ],[
    'Unit value is minerals + 2 × gas, with merged units valued by inputs. Subtract our lost army value from theirs. Game totals count direct army fights without static defenses. Workers and structures are separate. All 64 games with no such fights count as zero.',
    'Each round pairs six games per bot and variant across Benzene, Destination and Heartbreak Ridge. All 360 games ended naturally. Failed attempts were retried under the original assignment. Reversed spawns did not count. Stardust and tscmoo are local candidate builds.',
    'The 18 points per Dragoon target and 8 per Zealot target are planning estimates, not recorded damage.',
    'Recomputing the old rule on 3,726 fixed-version decisions, with identical inputs and scores, changes 291 picks across 58 games. The fixed version sent 192 orders and kept 99 targets at these points. This does not simulate an alternate outcome. An actual targeting change is a departure from the C++ order, a separate count.',
    'The original .rep files were pruned. This view reconstructs recorded commands, positions and engagements for both sides. Targeting is evaluated only on what was visible at the time. Targets could not be resolved for 43 ordinary attacks. All model changes have known targets.'
  ]);
  terms.push(L('蓝色为我方，红色为敌方。决策帧的绿色实线表示实际目标，橙色虚线表示重算目标。绿色实心点表示计入的弹体，橙色带斜线的圆点表示已排除的弹体。','Blue denotes our side and red the enemy. At a decision, the green arrow shows the actual choice and the dashed orange arrow shows the recomputed choice. Green dots count as incoming shots. Slashed orange dots are excluded.'));
  html('methods',terms.map(t=>`<p>${t}</p>`).join(''));
}
function catalogue(){
  const arr=filtered(),pages=Math.max(1,Math.ceil(arr.length/12));
  page=Math.min(page,pages-1);
  const head=L(['组号','对手','地图','轮次'],['Group','Bot','Map','Round']).concat(ARM.map(title));
  html('catalog','<thead><tr>'+head.map(t=>`<th>${t}</th>`).join('')+'</tr></thead><tbody>'+
    arr.slice(page*12,page*12+12).map(b=>`<tr><td>${b.id}</td><td>${b.opponent}</td><td>${mapLabel(b.map)}</td><td>${b.round}</td>`+
      ARM.map(a=>{
        const z=b.games[a],key=b.id+'-'+a;
        return `<td><a data-route class="${pair && key===currentKey()?'active':''}" aria-label="${b.id} ${title(a)} ${result(z)} ${diff(z.net)}" href="${linkTo(key)}">${result(z)}　${diff(z.net)}</a></td>`;
      }).join('')+'</tr>').join('')+'</tbody>');
  set('count2',L(`${arr.length} 组 / ${3*arr.length} 局`,`${arr.length} groups / ${3*arr.length} games`));
  set('page',`${page+1} / ${pages}`);
  $('previous').disabled=page===0;$('forward').disabled=page+1>=pages;
}

function renderCards(){
  set('condition',`${pair.id}　·　${L('种子','Seed')} ${pair.seed}　·　${L('出生位','Spawn')} ${pair.spawn+1}　·　${pair.host?L('主场','Host'):L('客场','Guest')}　·　${L('训练副本','Replica')} ${pair.replica}`);
  html('arms',ARM.map(a=>{
    const v=pair.games[a], s=title(a);
    const target = a==='V' ? cases.find(t=>t.block===pair.id) : null;
    const href = target ? url({case:target.id}) : linkTo(pair.id+'-'+a);
    return `<a class="arm" href="${href}" data-route aria-current="${a===arm}">
      ${metric(`<b>${s}</b>`,result(v),v.win?'good':'bad')}
      ${metric(`<small>${L('整局净交换','Net trade')}　/　${v.battles} ${L('次交战','fights')}</small>`,diff(v.net),tone(v.net))}
    </a>`;
  }).join(''));
}
const category = c => ({army:L('部队','Army'),defense:L('静态防御','Defense'),worker:L('工人','Worker'),building:L('建筑','Structure')})[c] || L('其他','Other');
const targetLabel = t => `${t.type===66?L('龙骑士','Dragoon'):L('狂热者','Zealot')} #${t.id}`;
const signed = n => n<0?'−'+fmt(-n):fmt(n);
const cost = (t,old) => {
  const air = old?t.oldAir:t.newAir, count=air+t.reserved;
  return `${t.hp+t.shield} − ${count*t.nominal} = ${signed(old?t.oldRemain:t.newRemain)}`;
};
function fightFor(at){
  const candidates=game.fights.filter(f=>f.start<=at && f.end>=at);
  return candidates.length===1?candidates[0]:null;
}
function selectors(){
  const items = game.fights.map(f=>[f.fight,`#${f.fight}　${category(f.category)}　${fmt(f.start)}–${fmt(f.end)}　${f.category==='army'?diff(f.net):L('另计','excluded')}`]);
  options('fights',[['',L('跳至一场交战','Jump to a fight')],...items],activeFight?.fight??'');
  const pickOpts=shots.map(s=>[s.row,`${fmt(s.frame)}　#${s.actor.id}  →  #${s.new.id}`]);
  options('picks',[['',arm!=='V'?L('仅修正版提供同帧重算','Available for the fixed version only'):L(`本局 ${shots.length} 次差异`,`${shots.length} different picks`)],...pickOpts],selected?.row??'');
  const changeOpts=game.changes.map((t,i)=>[i,`${fmt(t[0])}　${L('射手','Shooter')} ${t[1]}　${t[5]>0?L('命中','Hit'):t[4]>0?L('开火','Shot'):L('改令','Order')}`]);
  options('changes',[['',L(`本局 ${changeOpts.length} 次改令`,`${changeOpts.length} changes`)],...changeOpts],change?game.changes.indexOf(change):'');
  for(const id of ['fights','picks','changes']) $(id).disabled=$(id).options.length<2;
}
function inspect(){
  if(!game)return;
  const p=selected, f=activeFight;
  let intro='', logic='', outcome='', jumps=[];
  const jump = (n,cn,en,actor) => { if(n>0 && n<=game.end)jumps.push(button(n,L(cn,en),actor)); };
  if(p){
    const s=p.new;
    intro=`<h2>${L('同一帧，切换弹体判断','One frame, two projectile rules')}</h2>
      <p>${L(`第 ${fmt(p.frame)} 帧　射手 #${p.actor.id}　固定局面与网络评分`,`Frame ${fmt(p.frame)}　Shooter #${p.actor.id}　Same state and scores`)}</p>
      <div id="mode">${[['both','对照','Compare'],['actual','实测','Actual'],['old','旧规则重算','Recomputed']].map(([key,cn,en])=>`<button data-mode="${key}" aria-pressed="${key===mode}">${L(cn,en)}</button>`).join('')}</div>`;
    const t=(s.oldAir===s.newAir && p.old.oldAir!==p.old.newAir)?p.old:s;
    const attribution=L('同帧重算仅还原选敌，不推演后续战果。','Only the target choice is recomputed, not the outcome.');
    logic=`<div class="metric"><b class="bad">${targetLabel(t)}</b><span>${t.hp} ${L('生命','HP')} + ${t.shield} ${L('护盾','shields')}</span></div>
      ${metric(L('旧规则预计剩余','Old estimate'),cost(t,true),'old')}
      ${metric(L('修正后预计剩余','Fixed estimate'),cost(t,false),'good')}
      <p>${L(`计入在途 ${t.oldAir} → ${t.newAir} 发，同帧预留 ${t.reserved} 发。对该目标每发估算 ${t.nominal} 点。`,`Incoming ${t.oldAir} → ${t.newAir}, reserved this frame ${t.reserved}. Each shot is estimated at ${t.nominal}.`)}</p>
      <div class="metric formula"><span class="old">${L('旧规则重算','Old rule')} → #${p.old.id}</span><b class="good">${L('实测','Actual')} → #${s.id}</b></div>
      <p>${p.sent?L('已发出攻击指令。','Attack order sent. '):L('维持已有攻击目标，没有新指令。','Kept the current target without a new order. ')}${attribution}</p>`;
    const isKill=p.hit && p.killer===p.actor.uid && p.hit===p.death;
    const detail=story && p.featured ? L(...story.note) :
      (p.hit?L(`第 ${fmt(p.hit)} 帧命中，记录伤害 ${p.damage.toFixed(1)} 点。`,`Hit at frame ${fmt(p.hit)}, dealing ${p.damage.toFixed(1)} damage.`)
      :p.shot?L('该次射击未记录到命中。','No hit recorded for this shot.'):L('未追踪到射手向该目标发射新弹体。','No new shot at this target was tracked.'));
    outcome=`<h3 class="good">${isKill?L(`第 ${fmt(p.hit)} 帧，目标阵亡`,`Target killed at frame ${fmt(p.hit)}`):L('后续发生了什么？','What happened next?')}</h3><p>${detail}</p>`;
    if(!f)outcome+='<p>'+L('此帧无法与目标阵亡的交战直接对应，仅列整局结果。','The fight where the target died does not cover this decision. Only the game total is shown.')+'</p>';
    if(!p.encoded)outcome+=`<p class="old">${L('该帧友军特征未完全复原，重算采用原始决策输入。','Ally features could not be fully reconstructed. The recorded inputs were used for recomputation.')}</p>`;
    jump(p.frame,'选敌','Pick',p.actor.id);
    if(p.featured && story?.id==='stardust')jump(p.frame===9400?9408:9400,'另一射手','Other pick',p.frame===9400?244:246);
    jump(p.shot,'开火','Fire');
    jump(p.hit,isKill?'击杀':'命中',isKill?'Kill':'Hit');
    if(!isKill && p.death && p.death>=p.frame && p.death<=p.frame+160)jump(p.death,'阵亡','Death');
  }else if(change){
    const [start,uid,rule,actual,shot,hit,damage]=change;
    intro=`<h2>${L('这次改令执行了吗？','Did the new order take effect?')}</h2><p>${L(`第 ${fmt(start)} 帧，射手轨迹编号 ${uid}`,`Frame ${fmt(start)}, shooter track ${uid}`)}</p>`;
    logic=metric(L('原 C++ 目标','Original C++ target'),rule<0?'—':'#'+rule,'old')+metric(L('模型实际目标','Actual model target'),actual<0?'—':'#'+actual,'good')+
      `<p>${L('本栏使用轨迹编号。改令比较的是 C++ 原目标与实战目标，和弹体规则重算分开记录。','These are track IDs. Order changes compare C++ intent with actual orders, independently of projectile recomputation.')}</p>`;
    outcome=metric(L('开火帧','Shot frame'),shot>0?fmt(shot):'—')+metric(L('命中帧','Hit frame'),hit>0?fmt(hit):'—')+
      metric(L('记录伤害','Damage recorded'),Number(damage||0).toFixed(1));
    jump(start,'改令','Order');jump(shot,'开火','Fire');jump(hit,'命中','Hit');
  }else{
    const z=pair.games[arm];
    intro=`<h2>${title(arm)}　${result(z)}</h2><p>${L(`本局共 ${z.battles} 次常规交战，${z.changes} 次实际改令。`,`${z.battles} army fights, ${z.changes} actual order changes.`)}</p>`;
    if(f){
      logic=`<h3>${L(`交战 #${f.fight}　${category(f.category)}`,`Fight #${f.fight}　${category(f.category)}`)}</h3><p>${L('起止帧','Frames')}　${fmt(f.start)} – ${fmt(f.end)}</p>`+
        metric(L('初始兵力价值（我 / 敌）','Opening value (us / them)'),`${fmt(f.own48)} / ${fmt(f.enemy48)}`)+
        metric(L('增援价值（我 / 敌）','Reinforcements (us / them)'),`${fmt(f.own_reinforcement)} / ${fmt(f.enemy_reinforcement)}`)+
        metric(L('实际改令','Changed orders'),fmt(f.network))+`<p>${L('初始兵力按交战开始后 48 帧内参战的部队计算。','Opening value covers units engaged in the first 48 frames.')}</p>`;
      jump(f.start,'交战开始','Start');jump(f.end,'结束','End');
    } else {
      logic=`<p>${L('当前未选定交战，可在时间轴查看整局轨迹。','No fight selected. Use the timeline to inspect the full game.')}</p>`;
      jump(game.end,'终局','End');
    }
    outcome=`<p>${L('蓝色为我方，红色为敌方。可从交战列表定位具体片段。','Blue represents our units, red the opposing side. Select a fight to locate a moment.')}</p>`;
  }
  if(f){
    outcome+=metric(L(`交战 #${f.fight}`,`Fight #${f.fight}`),f.category==='army'?`${fmt(f.enemy_loss)} − ${fmt(f.own_loss)} = ${diff(f.net)}`:L('不计入','Excluded'),f.category==='army'?tone(f.net):'');
  }
  const net=pair.games[arm].net;
  outcome+=metric(L('整局净交换','Game net'),diff(net),tone(net));
  html('explain',intro);html('logic',logic);html('effects',outcome);html('moments',jumps.join(''));
  selectors();
}
function bounds(){
  if(!excerpt){low=0;high=game.end;}
  else if(selected?.featured && story){
    low=story.lo;high=story.hi;
  }else if(selected||change){
    const f=selected?.frame??change[0];
    low=Math.max(0,f-72);high=Math.min(game.end,Math.max(f+120,(selected?.hit??change?.[5]??0)+18));
  }else if(activeFight){low=Math.max(0,activeFight.start-48);high=Math.min(game.end,activeFight.end+24);}
  else{low=0;high=game.end;}
  $('seek').min=low;$('seek').max=high;
  set('wide',excerpt?L('看整局','Full game'):L('看片段','Clip only'));
  $('wide').disabled=!(selected||change||activeFight);
  set('clip',excerpt?selected?.featured&&story?.id==='locutus'?L('回看前 3 秒','From 3 s earlier'):L('重播片段','Replay clip'):L('从头播放','Restart'));
  const marks=excerpt?[...$('moments').querySelectorAll('button')].map(b=>+b.dataset.frame):game.fights.filter(f=>f.category==='army').map(f=>f.start);
  html('marks',marks.filter(t=>t>=low&&t<=high).map(t=>`<i style="left:${100*(t-low)/Math.max(1,high-low)}%"></i>`).join(''));
}
function selectPoint(p,f,ch,at,whole=false){
  stop();selected=p;activeFight=f;
  story=p?.featured?cases.find(s=>s.block===pair.id):null;
  quickNav();
  change=ch;mode='both';pose='follow';$('camera').value=pose;
  excerpt=!whole && !!(p||f||ch);
  drawing.resetView();
  camFocus=p||ch||f||null;
  inspect();bounds();
  seek(at??p?.frame??ch?.[0]??f?.start??0);
}
function showMatch(){
  set('caption',`${mapLabel(pair.map)}　/　${L('第 '+pair.round+' 轮','Round '+pair.round)}　/　${pair.id}　/　${title(arm)}`);
  renderCards();quickNav();
}
function pickFight(p){
  return game.fights.find(f=>p.fight===f.fight && f.start<=p.frame && f.end>=p.frame);
}

function paint(){
  if(!game||fetching)return;
  const pivot = selected?.frame??change?.[0];
  let focus=camFocus;
  if(pivot!=null && Math.abs(frame-pivot)>132)focus=null;
  if(!excerpt && activeFight && !selected && !change && (frame<activeFight.start-48||frame>activeFight.end+24))focus=null;
  drawing.draw(frame,{focus,mode,zh:zh(),view:pose,orders:$('orders').checked,labels:$('labels').checked});
}
function seek(v){
  if(!game||fetching)return;
  frame=Math.max(low,Math.min(high,Math.round(v)));$('seek').value=frame;
  if(selected && frame!==selected.frame && mode==='old'){
    mode='actual';
    for(const b of $('mode').children)b.setAttribute('aria-pressed',b.dataset.mode===mode);
  }
  set('time',`F ${fmt(frame)} / ${fmt(high)}`);
  for(const b of $('moments').children)b.classList.toggle('active',+b.dataset.frame===frame);
  paint();
}
function playLabel(){
  set('play',running?L('暂停','Pause'):L('播放','Play'));
}
function stop(){
  running=false;cancelAnimationFrame(tick);playLabel();
}
function step(t){
  if(!running)return;
  clock+=Math.min(t-stamp,200)*.024*parseFloat($('speed').value);
  stamp=t;
  const next=Math.floor(clock);
  if(next!==frame)seek(next);
  if(frame>=high)stop();
  else tick=requestAnimationFrame(step);
}
function play(){
  if(!game||fetching)return;
  if(running){stop();return;}
  if(frame>=high)seek(low);
  running=true;playLabel();stamp=performance.now();clock=frame;
  tick=requestAnimationFrame(step);
}
function jump(t){
  stop();
  if(t<low||t>high){excerpt=false;bounds();}
  seek(t);
}
function fullLabel(){
  const expanded=document.fullscreenElement||$('stage').classList.contains('expanded');
  document.body.classList.toggle('expanding',!!expanded);
  set('full',expanded?L('退出全屏','Exit'):L('全屏','Fullscreen'));
}
$('full').onclick=async()=>{
  const s=$('stage');
  if(document.fullscreenElement)await document.exitFullscreen();
  else if(s.classList.contains('expanded'))s.classList.remove('expanded');
  else {
    try {await s.requestFullscreen();}
    catch {s.classList.add('expanded');}
  }
  fullLabel();
};
document.addEventListener('fullscreenchange',fullLabel);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){$('stage').classList.remove('expanded');fullLabel();}
  if(!game||fetching||e.altKey||e.metaKey||e.ctrlKey)return;
  if(e.target!==$('battle') && e.target!==document.body)return;
  if(e.code==='Space'){play();e.preventDefault();}
  if(['ArrowLeft','ArrowRight'].includes(e.key)){
    stop();seek(frame+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?24:1));e.preventDefault();
  }
});
$('play').onclick=play;
$('seek').oninput=e=>{stop();seek(+e.target.value);};
$('back').onclick=()=>{stop();seek(frame-1);};
$('next').onclick=()=>{stop();seek(frame+1);};
$('clip').onclick=()=>{stop();seek(low);play();};
$('wide').onclick=()=>{
  stop();excerpt=!excerpt;bounds();
  seek(frame>=low&&frame<=high?frame:selected?.frame??change?.[0]??activeFight?.start??low);
};
drawing.onViewChange=v=>{pose=v;$('camera').value=v;};
$('camera').onchange=e=>{
  const desired=e.target.value;
  if(desired!=='free')drawing.resetView();
  pose=desired;$('camera').value=pose;
  paint();
};
$('orders').onchange=$('labels').onchange=paint;
$('explain').onclick=e=>{
  const m=e.target.dataset.mode;
  if(!m||!selected)return;
  mode=m;
  for(const b of $('mode').children)b.setAttribute('aria-pressed',b.dataset.mode===mode);
  jump(selected.frame);
};
$('moments').onclick=e=>{
  const {frame:f,actor}=e.target.dataset;
  if(!f)return;
  const p=actor && shots.find(p=>p.frame===+f && p.actor.id===+actor);
  if(p && p!==selected)selectPoint(p,pickFight(p));
  else jump(+f);
};
function jumpToViewer(){
  if($('study').getBoundingClientRect().top<-20)$('study').scrollIntoView({block:'start'});
}
$('picks').onchange=e=>{
  const p=shots.find(p=>String(p.row)===e.target.value);
  if(p){selectPoint(p,pickFight(p));jumpToViewer();}
};
$('fights').onchange=e=>{
  const f=game.fights.find(f=>String(f.fight)===e.target.value);
  if(f){selectPoint(null,f);jumpToViewer();}
};
$('changes').onchange=e=>{
  const ch=game.changes[e.target.value];
  if(ch){selectPoint(null,fightFor(ch[0]),ch);jumpToViewer();}
};
let copied;
$('copy').onclick=async()=>{
  if(!game||fetching)return;
  const href=url({match:currentKey(),frame,pick:selected?.row,
    change:change?game.changes.indexOf(change):null,fight:!selected&&!change?activeFight?.fight:null,
    full:excerpt?null:1,mode:selected && mode!=='both'?mode:null});
  try{
    await navigator.clipboard.writeText(href);
    set('copy',L(`已复制第 ${fmt(frame)} 帧`,`Copied frame ${fmt(frame)}`));
    clearTimeout(copied);copied=setTimeout(()=>set('copy',L('复制当前帧链接','Copy frame link')),2300);
  }catch{
    window.prompt(L('请复制当前帧链接','Copy this frame link'),href);
  }
};
function filter(){page=0;catalogue();}
for(const k of ['opponent','map','round'])$(k).onchange=filter;
$('search').oninput=filter;
$('previous').onclick=()=>{page=Math.max(0,page-1);catalogue();};
$('forward').onclick=()=>{page++;catalogue();};
$('reset').onclick=()=>{
  for(const k of ['opponent','map','round','search'])$(k).value='';
  filter();
};

async function readFile(path,signal){
  const response=await fetch(path,{signal});
  if(!response.ok)throw new Error(`${path} (${response.status})`);
  if(!path.endsWith('.gz'))return response.json();
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes[0]!==31||bytes[1]!==139)return JSON.parse(new TextDecoder().decode(bytes));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}
function busy(value){
  fetching=value;
  $('loading').hidden=!value;
  for(const id of ['inspector','views','moments','copy','seek','picks','changes','fights','play','next','back','speed','clip','wide']){
    $(id).inert=value;
  }
  if(value)set('loading',L('正在载入对局…','Loading game…'));
}
function fail(error){
  stop();busy(true);
  console.error(error);$('alert').hidden=false;
  set('alert',L('载入失败。请刷新页面，或使用支持 gzip 解压的新版浏览器。','Could not load the review. Refresh or try a current browser with gzip support.'));
  set('loading',L('无法载入对局','Game unavailable'));
}
const signature=()=>{
  const q=new URLSearchParams(location.search);q.delete('lang');return q.toString();
};
let lastRoute;
async function openGame(scroll=false){
  const token=++request;
  stop();abort?.abort();abort=new AbortController();
  busy(true);$('alert').hidden=true;
  const q=new URLSearchParams(location.search);
  lastRoute=signature();
  const id=q.get('match');
  const featured=cases.find(s=>s.id===q.get('case'));
  const b=id && blocks.find(b=>ARM.some(a=>b.id+'-'+a===id));
  story=b?null:(featured||cases[0]);
  pair=b||blocks.find(b=>b.id===story.block);
  arm=b?id.slice(-1):'V';
  const key=currentKey();
  showMatch();catalogue();
  if((id&&!b)||(q.has('case')&&!featured)){
    $('alert').hidden=false;
    set('alert',L('找不到指定对局，显示默认案例。','Unknown game. Showing the default case.'));
  }
  if(scroll)$('main').scrollIntoView({block:'start'});
  try{
    const next=await readFile(`data/games/${key}.json.gz`,abort.signal);
    if(token!==request)return;
    if(next.id!==key||next.map!==pair.map||next.end!==pair.games[arm].end)throw Error('Archive mismatch');
    await drawing.load(next,next.map);
    if(token!==request)return;
    game=next;shots=picksFor(key);
    const at=q.has('frame')&&/^\d+$/.test(q.get('frame'))?Math.min(game.end,Number(q.get('frame'))):undefined;
    const ch=q.has('change')&&/^\d+$/.test(q.get('change'))?game.changes[+q.get('change')]:null;
    let f=game.fights.find(f=>String(f.fight)===q.get('fight'));
    let p=shots.find(p=>String(p.row)===q.get('pick'));
    if(!p && !ch && !f){
      p=story?shots.find(p=>p.frame===story.frame&&p.actor.id===story.actor):
        at!=null?shots.find(p=>p.frame===at):shots.find(p=>p.featured)||shots[0];
    }
    if(p)f=pickFight(p);
    else if(ch)f=fightFor(ch[0]);
    else if(!f && at!=null)f=fightFor(at);
    else if(!f)f=game.fights.filter(f=>f.category==='army').sort((a,b)=>
      b.enemy_loss+b.own_loss-a.enemy_loss-a.own_loss)[0]||game.fights[0];
    busy(false);
    selectPoint(p,f,p?null:ch,at,q.has('full'));
    if(at!=null && at!==frame)jump(at);
    if(p&&(frame===p.frame||q.get('mode')==='actual') && ['old','actual'].includes(q.get('mode'))){
      mode=q.get('mode');inspect();paint();
    }
    quickNav();
    if(['#games','#results','#main'].includes(location.hash))$(location.hash.slice(1)).scrollIntoView();
  }catch(error){if(token===request)fail(error);}
}
document.addEventListener('click',e=>{
  const a=e.target.closest('a[data-route]');
  if(!a || e.defaultPrevented || e.button!==0 || e.shiftKey||e.ctrlKey||e.metaKey||e.altKey)return;
  e.preventDefault();
  history.pushState(null,'',a.href);openGame(true);
});
window.addEventListener('popstate',()=>{
  if(catalogueReady && signature()!==lastRoute)openGame();
});
document.addEventListener('site-language-change',()=>{
  if(!catalogueReady)return;
  staticUI();playLabel();showMatch();
  if(!fetching){inspect();bounds();seek(frame);}
});
async function init(){
  busy(true);
  const [index,data]=await Promise.all(['index','picks'].map(name=>readFile(`data/${name}.json`)));
  blocks=index;picks=data.picks;
  staticUI();catalogueReady=true;
  await openGame();
}
init().catch(fail);
