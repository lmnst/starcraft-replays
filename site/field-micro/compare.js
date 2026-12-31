import { NativePlayer } from './native.js?decisions=4';
const $=id=>document.getElementById(id);
const set=(id,s)=>{const node=$(id);if(node.textContent!==String(s))node.textContent=s};
const zh=()=>document.documentElement.lang==='zh-CN';
const L=(cn,en)=>zh()?cn:en;
const sign=n=>n>0?'+'+n:n<0?'−'+Math.abs(n):'0';
const tone=n=>n>0?'positive':n<0?'negative':'zero';
const num=n=>String(n).padStart(2,'0');
function time(frame) {
  const t=Math.floor(frame*.042);
  return num(Math.floor(t/60))+':'+num(t%60);
}
const mapTitle=m=>m==='HeartbreakRidge'?'Heartbreak Ridge':m;
const policy=a=>a==='V'?'N2937 + V5':L('N2937 原版','Stock N2937');
const result=m=>m.win?L('胜','Win'):L('负','Loss');
const base='./native-data/';
const previousPairs=new Map([['tc-058','Steamhammer'],['tc-018','BananaBrain']]);
const replayURL=meta=>base+meta.rep+'?v='+meta.sha256.slice(0,12);
let records,meta,game,player,ready=false,serial=0;
let state={frame:0,end:1,playing:false,seeking:false},scrubbing=false;
let view='free',vision=locVision(),highlight=false,focus=null,chapters=[],shareTimer;
let message={state:'loading'};
function locVision(){return new URL(location.href).searchParams.get('vision')==='self'?'self':'all'}
const loc=()=>new URL(location.href);
function href(id,micro=false,frame=null) {
  const u=new URL('./',location.href);
  u.searchParams.set('lang',L('zh','en'));
  u.searchParams.set('game',id);
  if(micro)u.searchParams.set('targets','1');
  if(vision==='self')u.searchParams.set('vision','self');
  if(frame!==null) u.searchParams.set('frame',frame);
  return u.href;
}
const row=id=>records.find(r=>r.id===id);
// The third view shares V5's recording, but has its own link and selected state.
const link=(r,css,content,micro=false)=>`<a class="${css}" data-game="${r.id}"${micro?' data-micro="1"':''} href="${href(r.id,micro)}" aria-current="${meta.id===r.id&&highlight===micro}">${content}</a>`;
function fullLabel(){
  set('full',document.fullscreenElement || $('stage').classList.contains('expanded')
    ?L('退出全屏','Exit fullscreen'):L('全屏','Fullscreen'));
}
function headings(){
  const labels={
    headline:['V5 实战对比','V5 match comparison'], 'count-label':['3 个对手 · 6 场精选重跑对局','3 opponents · 6 selected reruns'],
    globalVision:['全局视野','Full map'],ownVision:['我方视野','Our vision'],retry:['重新加载','Retry'],follow:['跟随战斗','Follow fights'],
    'vision-end':['我方已退出对局。切换至全局视野可查看终局。','Our player has left the game. Select Full map to see the final position.'],
    prevOrder:['上一次选敌','Prev pick'],nextOrder:['下一次选敌','Next pick'],
    'same-label':['与原版一致','Same pick'],'different-label':['与原版不同','Different pick'],
    targets:['攻击目标','Targets'],'focus-key':['集火数','Focus fire'],
    'l-head':['实时战损','Live army losses'],'cum-label':['累计净交换','Net so far'],
    'jump-label':['关键时刻','Key moments'],restart:['从头播放','Play from start'],
    share:['复制当前时刻链接','Copy timestamp link'],download:['下载 .rep','Download .rep'],
    'pair-link':['对照两局 ↑','Compare ↑'],watch:['观看回放 ↓','Watch replay ↓'],
    notes:['这 3 组特意选取了原版负、V5 胜的重跑对局，仅作演示，未计入原实验的 240 局。','These three rerun pairs were selected for a stock loss and a V5 win. They are separate from the 240 experimental games.']
  };
  Object.entries(labels).forEach(([id,s])=>set(id,L(...s)));
  fullLabel();
  $('pair-summary').setAttribute('aria-label',L('选择回放','Choose replay'));
  $('vision').setAttribute('aria-label',L('回放视野','Replay vision'));
  $('speed').setAttribute('aria-label',L('播放速度','Speed'));
  $('seek').setAttribute('aria-label',L('回放进度','Replay position'));
}
function panels(){
  $('fixtures').innerHTML=records.filter(r=>r.arm===meta.arm).map((r,i)=>{
    return link(r,'fixture',`<em>${num(i+1)}</em><b>${r.opponent}</b><small>${mapTitle(r.map)}</small>`,highlight);
  }).join('');
  const pair=['A','V'].map(a=>row(meta.block+'-'+a));
  const v5=pair[1], title=L('V5 微操高亮','V5 highlights');
  set('map',mapTitle(meta.map)+'　·　'+time(meta.end));
  set('versus',policy(meta.arm)+' vs '+meta.opponent);
  const cleared=meta.last_building!=null;
  const left=!cleared&&meta.opponent_left!=null;
  set('result',L('重跑','Rerun · ')+result(meta)+(cleared?L(' · 敌方建筑全毁',' · All enemy buildings destroyed'):left?L(' · 对手退出',' · Opponent left'):''));
  const winner=meta.win?policy(meta.arm):meta.opponent;
  set('finish',(cleared?meta.opponent+L(' 建筑全毁',' lost all buildings'):left?meta.opponent+L(' 退出对局',' left the game'):L('对局结束','Game over'))+
    ' · '+winner+L(' 获胜',' wins'));
  $('result').className=meta.win?'positive':'negative';
  const different=v5.opportunities-v5.agree,held=different-v5.changes;
  set('story',highlight
    ?L(`本局 V5 参与选敌 ${v5.opportunities} 次，${v5.agree} 次与原版在同一时刻建议的目标一致。其余 ${different} 次中，${v5.changes} 次发出新指令，${held} 次龙骑士已经在攻击 V5 选中的目标。`,`Of ${v5.opportunities} V5 decisions, ${v5.agree} matched the C++ proposal at that moment. Of the ${different} different picks, ${v5.changes} issued new orders and ${held} kept attacking the current target.`)
    :meta.arm==='A'
    ?L('原版 C++ 规则决定龙骑士的攻击目标。切到 V5，观察相同开局下双方如何集火。','C++ rules choose each Dragoon’s target. Switch to V5 to compare focus fire from the same starting setup.')
    :L(`本局 V5 参与了 ${meta.opportunities} 次龙骑士选敌。切到「V5 微操高亮」，可以对比 V5 与原版的选择。走位和调兵仍由原版负责。`,`V5 made ${meta.opportunities} Dragoon targeting decisions. Use V5 highlights to compare them with C++ proposals. Movement and deployment stayed with N2937.`));
  $('download').href=replayURL(meta);
  $('download').download=meta.rep;
  set('pair-heading',meta.opponent+L(' · 回放对照',' · Replay comparison'));
  set('conditions',mapTitle(meta.map)+' · '+L('相同出生点 · 实验种子','Same spawns · Experiment seed')+' '+meta.seed);
  $('pair-summary').innerHTML=pair.map(r=>{
    const values=[[L('时长','Duration'),time(r.end)],[L('交战次数','Fights'),r.battles],[L('V5 选敌','V5 picks'),r.arm==='A'?'—':r.opportunities],[L('净交换','Net'),sign(r.net),tone(r.net)]];
    return link(r,'sum-card',`<div class="bar"><b>${policy(r.arm)}</b><b class="${r.win?'positive':'negative'}">${result(r)}</b></div>
    <div class="sum-grid">${values.map(([k,v,c])=>`<div><small>${k}</small><strong class="${c||''}">${v}</strong></div>`).join('')}</div>`);
  }).join('')+link(v5,'sum-card micro-card',`
    <div class="bar"><b>${title}</b><small>${L('同一场 V5 回放','Same V5 match')}</small></div>
    <div class="micro-key">
      <span><i class="shooter same" aria-hidden="true"></i>${L('与原版一致','Same pick')} <b>${v5.agree}</b></span>
      <span><i class="shooter" aria-hidden="true"></i>${L('与原版不同','Different pick')} <b>${different}</b></span>
    </div>`,true);
  set('independent',L('净交换 = 敌方战损 − 我方战损。阵亡单位按矿物 + 2 × 瓦斯计价。','Net = enemy losses − our losses. Each fallen combat unit counts as minerals + 2 × gas.'));
}

// All inferences, including an explicit choice to continue the current attack.
// Keep the original override list intact for links using the old order index.
function decisions(data){
  const rows=[...data.changes,...(data.extra||[])].map(o=>({
    ...o,kept:o.old==null||o.old.uid===o.new.uid
  })).sort((a,b)=>a.frame-b.frame||a.actor.uid-b.actor.uid);
  const last=new Map();
  for(const row of rows){
    const older=last.get(row.actor.uid);
    if(older)older.until=Math.min(older.until,row.frame-1);
    last.set(row.actor.uid,row);
  }
  return rows;
}
// Start with both colors on the same target so the comparison is visible.
function featuredOrder(){
  const rows=game.decisions;
  const shared=rows.find(o=>o.hit!=null && rows.some(s=>s.kept&&s.frame===o.frame&&s.new.uid===o.new.uid));
  if(shared)return shared;
  // Some games never have a simultaneous volley at a shared target.
  const mixed=rows.find(o=>rows.some(s=>s.kept!==o.kept && activeAt(s,o.frame)
    && Math.hypot(s.actor.x-o.actor.x,s.actor.y-o.actor.y)<320));
  return mixed || rows.find(o=>o.hit!=null) || rows[0];
}
const inWindow=(o,f)=>o?.actor && o.frame<=f && f<=(o.until??o.frame+48);
const activeAt=(o,f)=>inWindow(o,f)&&(vision!=='self'||o.frame===f);
function makeChapters(){
  const fights=game.fights.filter(f=>f.category==='army').sort((a,b)=>a.start-b.start);
  const big=fights.find(f=>f.fight===game.focus.fight)||game.focus;
  const choices=[];
  function add(item,label,frame,order=false){
    const at=Math.max(0,frame);
    if(choices.some(c=>Math.abs(at-c.at)<(order?12:165)))return;
    choices.push({item,label,at,order});
  }
  add(big,L('主力交战','Main engagement'),Math.max(big.start-64,big.frame-100));
  if(highlight){
    const order=featuredOrder();
    add(order,L('V5 选敌高亮','V5 targeting'),order.frame,true);
  }
  if(fights.length){
    if(fights[0]!==big || big.frame-big.start>240) add(fights[0],L('首次部队交战','First engagement'),fights[0].start-72);
    const last=fights.at(-1);
    if(last!==big) add(last,L('最后一次交战','Last engagement'),last.start-72);
    else if(last.end-big.frame>300) add(last,L('交战尾声','Closing exchange'),last.end-150);
  }
  const closing=Math.max(0,(game.last_building??game.opponent_left??game.end)-Math.round(12/.042));
  const label=game.last_building!=null?L('最后一栋被摧毁前 12 秒','12s before the final building falls'):
    game.opponent_left!=null?L('对手退出前 12 秒','12s before opponent leaves'):L('对局最后 12 秒','Final 12 seconds');
  choices.push({item:{frame:closing},label,at:closing,order:false});
  chapters=choices.sort((a,b)=>a.at-b.at);
  $('chapters').innerHTML=chapters.map((c,i)=>`<button data-chapter="${i}" ${ready?'':'disabled'}><small>${time(c.at)}</small><span>${c.label}</span><b aria-hidden="true">${c.order?'◎':'▶'}</b></button>`).join('');
  const orders=highlight?game.decisions:[];
  $('marks').innerHTML=[...fights.map(f=>[f.start,'']),...orders.map(o=>[o.frame,o.kept?'order same':'order'])].map(([at,k])=>`<i class="${k}" style="left:${(100*at/game.end).toFixed(3)}%"></i>`).join('');
}
function teamLabel(id,color,name){
  const team=$(id);
  const [r,,b]=color.match(/\d+/g).map(Number);
  const blue=b>r;
  team.dataset.color=blue?'blue':'red';
  team.querySelector('b').textContent=blue?L('蓝方','Blue'):L('红方','Red');
  team.querySelector('strong').textContent=name;
}
function updateTeams(s){
  $('teams').hidden=!(s.ownColor&&s.enemyColor);
  if($('teams').hidden)return;
  teamLabel('own-team',s.ownColor,policy(meta.arm));
  teamLabel('enemy-team',s.enemyColor,meta.opponent);
}
function updateOptions(){
  const self=vision==='self';
  $('globalVision').setAttribute('aria-pressed',!self);
  $('ownVision').setAttribute('aria-pressed',self);
  $('follow').disabled=!ready||self;
  $('follow').title=self?L('切回全局视野可开启战斗跟随','Switch to full map to follow fights'):'';
  set('camera-help',self&&highlight
    ? L('我方视野下，仅在选敌当帧标出目标。切换到全局视野可连续跟踪。','Our vision marks targets only on the decision frame. Use Full map for continuous tracking.')
    :self
    ? L('我方视野已开启战争迷雾。可拖动主画面或左下角小地图，战损统计来自整局回放。','Fog of war is on. Drag the view or minimap. Losses use full replay data.')
    : L('拖动画面平移，点击或拖动左下角小地图定位，滚轮或双指缩放。','Drag to pan. Click or drag the lower-left minimap to move. Scroll or pinch to zoom.'));
  $('follow').setAttribute('aria-pressed',view==='follow');
  $('micro-bar').hidden=!highlight;
  for (const id of ['prevOrder','nextOrder'])$(id).disabled=!ready||!highlight;
  $('legend').hidden=!highlight;
  showOrder(state.frame);
  player?.setOptions({zh:zh(),view,vision,labels:highlight,orders:highlight,focus});
}
function controls(){
  for(const id of ['seek','speed','play','follow','restart','globalVision','ownVision']) $(id).disabled=!ready;
  for(const b of $('chapters').children)b.disabled=!ready;
  $('share').disabled=!ready;
  updateOptions();
}
function target(u){
  const names={61:['黑暗圣堂武士','Dark Templar'],64:['探机','Probe'],65:['狂热者','Zealot'],66:['龙骑士','Dragoon'],67:['高阶圣堂武士','High Templar'],68:['执政官','Archon'],83:['金甲虫','Reaver'],162:['光子炮','Photon Cannon']};
  const unit=names[u.type]?L(...names[u.type]):L('单位','Unit');
  return unit+' #'+u.id+' ('+u.hp+' + '+u.shield+')';
}
function showOrder(frame){
  if(!game||!highlight)return;
  const event=state.activeOrder;
  const active=!state.seeking && activeAt(event,frame);
  set('same-count',active?state.keptCount:0);
  set('different-count',active?state.activeCount-state.keptCount:0);
  set('target-count',active?state.targetCount:0);
  if(!active){
    delete $('legend').dataset.choice;
    set('legend',L('当前帧无高亮。点击「上一次选敌」或「下一次选敌」定位。','No highlights on this frame. Jump to the previous or next pick.'));
    return;
  }
  $('legend').dataset.choice=event.kept?'same':'different';
  const pick=event.kept?L('原版与 V5 均选','C++ and V5 chose')+' '+target(event.new):
    L('原版建议','C++ proposed')+' '+target(event.old)+' → V5 '+target(event.new);
  const command=event.hold?L('继续攻击，未另发指令','Continued attack, no new order'):L('已发出攻击指令','Attack order issued');
  set('legend',L('选敌 ','Pick ')+state.orderNumber+' / '+game.decisions.length+' · F'+event.frame+' · '+L('龙骑士','Dragoon')+' #'+event.actor.id+'　'+
    pick+L('（选敌时生命 + 护盾）',' (HP + shields at selection)')+' · '+command);
}
let ledgerKey='';
function updateFrame(s){
  state=s;
  $('vision-end').hidden=!s.noVision;
  const {frame,end,seeking,playing}=s;
  $('finish').hidden=seeking || frame<end || !game;
  if(!scrubbing)$('seek').value=frame;
  set('frame','F'+frame);
  set('time',time(scrubbing?+$('seek').value:frame)+' / '+time(end));
  set('play',playing?L('暂停','Pause'):frame>=end?L('重播','Replay'):L('播放','Play'));
  $('osd').hidden=!seeking || !ready;
  if(seeking)set('osd',L('正在定位…','Seeking…'));
  if(!game)return;
  showOrder(frame);
  const cost=[0,0],count=[0,0];
  const active=game.fights.filter(f=>f.category==='army'&&f.start<=frame&&f.end>=frame);
  const balances=new Map(active.map(f=>[f.fight,0]));
  for(const d of game.deaths){
    if(d.frame>frame)break;
    if(!d.scored)continue;
    cost[d.side]+=d.cost;
    count[d.side]++;
    if(balances.has(d.fight))balances.set(d.fight,balances.get(d.fight)+(d.side?d.cost:-d.cost));
  }
  const key=[zh(),...cost,...count,s.ownColor,s.enemyColor,...Array.from(balances.entries()),chapters.findIndex(c=>frame>=c.at&&frame<c.at+72)].join('/');
  if(key===ledgerKey)return;
  ledgerKey=key;
  updateTeams(s);
  const net=cost[1]-cost[0];
  $('running-net').className=tone(net);
  set('running-net',sign(net));
  $('casualties').innerHTML=L(['我方损失','敌方损失'],['Ours','Opponent']).map((name,i)=>`<div class="balance"><span><i class="swatch" hidden></i>${name}</span><small>${count[i]} ${L('个单位',count[i]===1?'unit':'units')}</small><b>${cost[i]}</b></div>`).join('');
  $('casualties').querySelectorAll('.swatch').forEach((dot,i)=>{
    const color=i?s.enemyColor:s.ownColor;
    if(color){dot.style.backgroundColor=color;dot.hidden=false}
  });
  $('local-fight').innerHTML=balances.size?Array.from(balances,([id,net])=>
    `<div class="bar"><span>${L('交战 #','Fight #')}${id} · ${L('当前净交换','Net so far')}</span><b class="${tone(net)}">${sign(net)}</b></div>`).join(''):
    `<span class="zero">${L('当前没有计分交战','Between scored fights')}</span>`;
  Array.from($('chapters').children).forEach((b,i)=>b.setAttribute('aria-current',frame>=chapters[i].at&&frame<chapters[i].at+72));
}
function showStatus(m){
  message=m;
  const error=m.state==='error', done=m.state==='ready';
  $('screen-msg').hidden=done;
  $('retry').hidden=!error;
  $('progress').hidden=error;
  if(done)return;
  const got=m.state==='download' && Number.isFinite(m.percent);
  if(got)$('progress').value=m.percent;
  else $('progress').removeAttribute('value');
  set('status',error?L('回放加载失败','Unable to load replay'):got?L('游戏资源加载中 ','Loading assets ')+Math.round(m.percent)+'%':L('正在准备回放…','Preparing replay…'));
  set('substatus',error?m.message:L('首次加载需要下载游戏资源，请稍候。','Your first visit downloads the viewer’s game assets.'));
}
function selectMoment(item,frame,play){
  if(!ready)return;
  focus=item;
  updateOptions();
  player.seek(frame,play,true);
}
async function getJSON(path){
  const res=await fetch(path);
  if(!res.ok)throw Error('HTTP '+res.status+' · '+path);
  return res.json();
}
async function openMatch(){
  const token=++serial;
  ready=false;
  player?.destroy();
  player=game=focus=null;
  view='free'; vision=locVision(); highlight=scrubbing=false;
  $('teams').hidden=true;
  $('vision-end').hidden=true;
  $('finish').hidden=true;
  ledgerKey='';
  $('alert').hidden=true;
  $('chapters').replaceChildren();$('marks').replaceChildren();
  ['casualties','local-fight','running-net','frame'].forEach(id=>set(id,''));
  showStatus({state:'loading'});
  controls();
  try{
    if(!records){
      const index=await getJSON(base+'index.json?pairs=6');
      if(token!==serial)return;
      records=index.games;
    }
    const url=loc(), q=url.searchParams;
    // Bookmarks from the retired timeline cannot reuse frames from a different game.
    if(q.has('match') || q.has('case') || ['#games','#results','#stats'].includes(url.hash)){
      if(!q.has('game')){
        const old=q.get('match');
        const named=records.find(r=>r.arm==='V' && r.opponent.toLowerCase()===q.get('case'));
        const candidate=old?row(old):named;
        for(const k of ['frame','actor','order','pick','targets'])q.delete(k);
        if(candidate)q.set('game',candidate.id);
      }
      q.delete('match');q.delete('case');url.hash='';
      history.replaceState(null,'',url);
    }
    // Open the replacement pair with the same arm and view on old report links.
    // A replacement recording has different frames and targeting decisions.
    const id=q.get('game')||'';
    const oldOpponent=previousPairs.get(id.slice(0,-2));
    if(!row(id)&&oldOpponent&&/-[AV]$/.test(id)){
      const replacement=records.find(r=>r.opponent===oldOpponent && r.arm===id.at(-1));
      if(replacement){
        if(q.has('order')||q.has('pick'))q.set('targets','1');
        for(const k of ['frame','actor','order','pick'])q.delete(k);
        q.set('game',replacement.id);
        history.replaceState(null,'',url);
      }
    }
    meta=row(q.get('game')) || records.find(r=>r.arm==='V');
    highlight=meta.arm==='V' && meta.opportunities>0 && (q.get('targets')==='1'||q.has('order')||q.has('pick'));
    if(highlight&&vision==='all')view='follow';
    panels();
    $('seek').max=meta.end;
    updateFrame({frame:0,end:meta.end,playing:false,seeking:false});
    const data=await getJSON(base+meta.data+'?v='+meta.data_sha256.slice(0,12));
    if(token!==serial)return;
    if(data.id!==meta.id||data.end!==meta.end||data.changes.length!==meta.changes)throw Error('Replay / timeline mismatch');
    const rows=decisions(data);
    if(meta.arm==='V'&&(rows.length!==meta.opportunities||rows.filter(o=>o.kept).length!==meta.agree))throw Error('Incomplete targeting log');
    game={...meta,...data,decisions:rows};
    makeChapters();
    const main=chapters.find(c=>c.item.fight===game.focus.fight && c.at===Math.max(0,game.focus.start-64,game.focus.frame-100))||chapters[0];
    const custom=q.has('frame')&&/^\d+$/.test(q.get('frame'));
    const featured=highlight?featuredOrder():null;
    const frame=custom?Math.min(+q.get('frame'),game.end):(featured?.frame??main.at);
    const legacy=game.changes[Number(q.get('order'))-1];
    const specified=rows[Number(q.get('pick'))-1]||(!custom?featured:
      legacy&&rows.find(o=>o.actor.uid===legacy.actor.uid&&activeAt(o,frame)));
    const selected=highlight&&(activeAt(specified,frame)?specified:
      rows.find(c=>c.frame===frame)||rows.find(c=>activeAt(c,frame)));
    focus=selected||(custom?game.fights.find(f=>f.start<=frame&&frame<=f.end):main.item)||null;
    player=new NativePlayer($('host'),{
      onFrame:s=>{if(token===serial)updateFrame(s)},
      onStatus:m=>{
        if(token!==serial)return;
        showStatus(m);
        if(m.state==='ready'||m.state==='error'){
          ready=m.state==='ready';controls();
        }
      },
      onViewChange:v=>{if(token===serial){view=v;updateOptions()}}
    });
    await player.load(game,{rep:replayURL(meta),frame,playing:false,speed:+$('speed').value,zh:zh(),view,vision,labels:highlight,orders:highlight,focus});
  }catch(e){
    if(token===serial) showStatus({state:'error',message:e.message});
  }
}

function jumpToSection(id){
  const section=$(id);
  section.focus({preventScroll:true});
  section.scrollIntoView({block:'start'});
}
// Reuse the simulator when switching V5 views through the summary cards.
// Open on a mixed example on first entry; retain an ongoing replay's frame.
function switchV5(micro){
  highlight=micro;
  const opening=!state.playing && state.frame===Math.max(0,game.focus.start-64,game.focus.frame-100);
  const featured=micro&&opening?featuredOrder():null;
  const frame=featured?.frame??state.frame;
  if(featured)view=vision==='all'?'follow':'free';
  if(!micro)view='free';
  const url=new URL(href(meta.id,micro,frame));
  const selected=featured||focus;
  if(micro&&activeAt(selected,frame))url.searchParams.set('pick',game.decisions.indexOf(selected)+1);
  history.pushState({},'',url);
  panels();
  makeChapters();
  ledgerKey='';
  updateFrame(state);
  if(featured)selectMoment(featured,frame,false);
  else updateOptions();
}
document.addEventListener('click',e=>{
  const a=e.target.closest('a[data-game],#watch,#pair-link');
  if(!a||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  e.preventDefault();
  // In-page navigation must not reload the current match or reset its camera.
  if(!a.dataset.game)return jumpToSection(a.hash.slice(1));
  const fromCard=a.classList.contains('sum-card'),micro=!!a.dataset.micro;
  if(a.dataset.game!==meta?.id||micro!==highlight){
    if(ready&&!state.seeking&&a.dataset.game===meta.id)switchV5(micro);
    else{history.pushState({},'',a.href);openMatch()}
  }else if(fromCard&&highlight&&ready&&!state.activeOrder){
    const order=featuredOrder();
    selectMoment(order,order.frame,false);
  }
  if(fromCard)jumpToSection('theater');
});
$('retry').onclick=openMatch;
$('play').onclick=()=>player.play(!state.playing);
$('restart').onclick=()=>selectMoment(null,0,true);
$('speed').onchange=()=>player.setSpeed(+$('speed').value);
$('seek').oninput=()=>{
  scrubbing=true;
  set('time',time(+$('seek').value)+' / '+time(state.end));
};
$('seek').onchange=()=>{
  scrubbing=false;
  const at=+$('seek').value;
  // Scrubbing within a shared attack should keep the selected Dragoon.
  if(!inWindow(focus,at))focus=(highlight&&game.decisions.find(o=>o.frame===at))||null;
  updateOptions();
  player.seek(at,state.playing);
};
$('seek').onpointercancel=()=>{scrubbing=false;updateFrame(state)};
function setVision(next){
  if(!ready||vision===next)return;
  vision=next;
  if(vision==='self')view='free';
  const url=loc();
  if(vision==='self')url.searchParams.set('vision','self');
  else url.searchParams.delete('vision');
  history.replaceState(history.state,'',url);
  for(const a of document.querySelectorAll('[data-game]'))a.href=href(a.dataset.game,!!a.dataset.micro);
  updateOptions();
}
$('globalVision').onclick=()=>setVision('all');
$('ownVision').onclick=()=>setVision('self');
$('follow').onclick=()=>{view=view==='follow'?'free':'follow';updateOptions()};
function stepOrder(step){
  if(!ready||!highlight)return;
  const rows=game.decisions,frame=state.frame;
  const same=state.activeOrder?.frame===frame;
  const c=same?rows[(state.orderNumber-1+step+rows.length)%rows.length]:
    step>0?rows.find(o=>o.frame>frame)||rows[0]:rows.findLast(o=>o.frame<frame)||rows.at(-1);
  if(c)selectMoment(c,c.frame,false);
}
$('prevOrder').onclick=()=>stepOrder(-1);
$('nextOrder').onclick=()=>stepOrder(1);
$('chapters').onclick=e=>{
  const button=e.target.closest('[data-chapter]');
  if(!button||!ready)return;
  const {item,at,order}=chapters[+button.dataset.chapter];
  selectMoment(item,at,!order);
};
$('share').onclick=async()=>{
  const u=new URL(href(meta.id,highlight,state.frame));
  if(highlight&&state.orderNumber)u.searchParams.set('pick',state.orderNumber);
  try{
    await navigator.clipboard.writeText(u.href);
    set('share',L('链接已复制','Copied'));
    clearTimeout(shareTimer);
    shareTimer=setTimeout(()=>set('share',L('复制当前时刻链接','Copy timestamp link')),1900);
  }catch{window.prompt(L('复制链接','Copy link'),u.href)}
};
function expanded(on){
  [document.body,$('stage')].forEach(el=>el.classList.toggle('expanded',on));
  fullLabel();
}
$('full').onclick=async()=>{
  if(document.fullscreenElement)return document.exitFullscreen();
  if($('stage').classList.contains('expanded'))return expanded(false);
  try{await $('stage').requestFullscreen()}catch{expanded(true)}
};
document.addEventListener('fullscreenchange',fullLabel);
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&$('stage').classList.contains('expanded'))expanded(false);
  if(!ready||e.altKey||e.ctrlKey||e.metaKey||e.target.closest('input,select,a,button,summary'))return;
  if(e.code==='Space'){e.preventDefault();player.play(!state.playing)}
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
    e.preventDefault();
    player.seek(state.frame+(e.key==='ArrowLeft'?-120:120),state.playing);
  }
});
document.addEventListener('site-language-change',()=>{
  headings();
  if(meta)panels();
  if(game){makeChapters();updateOptions();updateFrame(state)}
  showStatus(message);
});
window.addEventListener('popstate',openMatch);
headings();
openMatch();
