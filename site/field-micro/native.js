// Native OpenBW playback. All times in this module are replay frames (BWAPI frame − 1).
// Keep a single simulator. Never substitute a projected clock or a synthetic game frame.
const clamp = (x,lo,hi) => Math.min(hi,Math.max(lo,x));
const lerp = (a,b,t) => a+(b-a)*t;
const speedOf = x => clamp(Number(x)||1,.25,64);
const CHANGED = '#22d3ee', KEPT = '#ffc857', TARGET = '#ff647e', INK = '#091112';
// New traces include the last valid frame of each order. Older bundles keep
// only 48 frames of samples and have no explicit command-expiry field.
const lastFrame = event => event.until ?? event.frame+48;
const decisions = game => game.decisions ?? game.changes ?? [];

function wake(w) {
  w.hold_viewer_main_loop_awake?.(1400);
  w.resume_viewer_main_loop?.();
}

// Use OpenBW's current palette, including its red/blue override. Player slots
// can change between matches. The corresponding info-bar rows are one-based.
function playerColors(w,side) {
  const slots=w.players||[];
  if (slots.length!==2) return [null,null];
  const own=slots.indexOf(side);
  if (own<0) return [null,null];
  const colors=slots.map((slot,i)=>{
    w.set_color(i+1,w._player_get_value(slot,w.C_COLOR));
    return w.document.querySelector('.player_color'+(i+1))?.style.borderTopColor||null;
  });
  return [colors[own],colors[1-own]];
}

function cameraAt(path,frame) {
  if (!path?.length) return null;
  let lo=0,hi=path.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (path[mid][0]<=frame) lo=mid+1;
    else hi=mid;
  }
  const a=path[Math.max(0,lo-1)], b=path[Math.min(path.length-1,lo)];
  const t=clamp((frame-a[0])/Math.max(1,b[0]-a[0]),0,1);
  return {x:lerp(a[1],b[1],t),y:lerp(a[2],b[2],t)};
}

// Only interpolate observations of the same unit during this decision window.
function position(unit,event,frame) {
  const start=event.frame;
  if (!unit || (unit.death!=null && frame>=unit.death)) return null;
  let {x,y}=unit,t=start;
  if (frame===start) return {x,y};
  const points=unit.points||[];
  for (let i=0;i<points.length;i+=3) {
    const next=points[i];
    if (next<=t) continue;
    if (frame<=next) {
      const f=(frame-t)/(next-t);
      return {x:lerp(x,points[i+1],f),y:lerp(y,points[i+2],f)};
    }
    x=points[i+1]; y=points[i+2]; t=next;
  }
  return event.until==null && frame-t<=6 ? {x,y} : null;
}

function activeOrders(game,opts,frame) {
  if (!opts.orders && !opts.labels) return [];
  const active=[],seen=new Set();
  const rows=decisions(game);
  for (let i=rows.length-1;i>=0;i--) {
    const event=rows[i];
    if (event.frame>frame) continue;
    // In our vision, only mark a confirmed target on the actual decision frame.
    if (opts.vision==='self' && event.frame<frame) break;
    if (seen.has(event.actor.uid)) continue;
    // A newer decision supersedes the previous one even if it did not send a
    // command. Mark it seen before testing expiry so stale choices never return.
    seen.add(event.actor.uid);
    // Expiry is per actor, so an earlier order can outlive a later one.
    if (frame>lastFrame(event)) continue;
    const a=position(event.actor,event,frame);
    const b=position(event.new,event,frame);
    if (!a || !b) continue;
    const item={event,a,b};
    if (event===opts.focus) active.unshift(item);
    else active.push(item);
  }
  return active;
}

function followTarget(game,opts,frame,orders,screen) {
  if (orders.length) {
    // Keep simultaneous choices together on narrow displays. If they span
    // separate fights, keep the selected Dragoon and its target in view.
    if (orders.length>1) {
      const units=orders.flatMap(o=>[o.a,o.b]);
      const xs=units.map(p=>p.x),ys=units.map(p=>p.y);
      const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
      if (right-left+42<=screen.width && bottom-top+42<=screen.height)
        return {x:(left+right)/2,y:(top+bottom)/2};
    }
    const {a,b}=orders[0];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2};
  }
  const q=opts.focus;
  // Once a highlighted choice expires or is superseded, release its camera too.
  if (q?.actor && q.new && opts.vision!=='self' && frame>=q.frame-36 && frame<=lastFrame(q)
      && (frame<q.frame || (!opts.orders && !opts.labels))) {
    return {x:(q.actor.x+q.new.x)/2,y:(q.actor.y+q.new.y)/2};
  }
  if (q && frame>=(q.start??q.frame-64) && frame<=(q.end??q.frame+64)) {
    if (q.x!=null && q.y!=null && Math.abs(frame-q.frame)<=50) return q;
    // A fight's x/y is the peak exchange only, sometimes minutes after start.
    if (!game.camera?.length && q.x!=null && q.y!=null) return q;
  }
  return cameraAt(game.camera,frame);
}

function ring(c,p,r,ink,active) {
  c.beginPath(); c.arc(p.x,p.y,r,0,2*Math.PI);
  c.fillStyle=ink+(active?'26':'17'); c.fill();
  c.strokeStyle=INK+'d6'; c.lineWidth=active?4.7:3.6; c.stroke();
  c.strokeStyle=ink; c.lineWidth=active?2.6:2; c.stroke();
}
function arrow(c,a,b,r0,r1,active) {
  const d=Math.hypot(b.x-a.x,b.y-a.y);
  if (d<10) return;
  const ux=(b.x-a.x)/d,uy=(b.y-a.y)/d;
  const from=Math.min(r0+1,d*.31), to=Math.min(r1+2,d*.31);
  const x=b.x-to*ux,y=b.y-to*uy,s=Math.min(d*.20,active?11:9);
  c.beginPath(); c.moveTo(a.x+ux*from,a.y+uy*from); c.lineTo(x-s*.65*ux,y-s*.65*uy);
  c.strokeStyle=INK+'bc'; c.lineWidth=active?4.5:3.3; c.stroke();
  c.strokeStyle=TARGET; c.lineWidth=active?2.5:1.8; c.stroke();
  c.beginPath(); c.moveTo(x,y);
  c.lineTo(x-s*(ux+.48*uy),y-s*(uy-.48*ux));
  c.lineTo(x-s*(ux-.48*uy),y-s*(uy+.48*ux)); c.closePath();
  c.strokeStyle=INK; c.lineWidth=1; c.stroke(); c.fillStyle=TARGET; c.fill();
}
function label(c,p,text,ink,bounds,taken,links) {
  c.font='600 12px system-ui, "Microsoft YaHei", sans-serif';
  const width=Math.ceil(c.measureText(text).width)+14, height=22;
  const r=p.r;
  let best=null;
  for (const shift of [0,26,52]) for (let i=0;i<8;i++) {
    const a=i*Math.PI/4,ux=Math.cos(a),uy=Math.sin(a);
    const tx=p.x+ux*(r+8+width/2+shift)-width/2;
    const ty=p.y+uy*(r+8+height/2+shift)-height/2;
    const x=clamp(tx,bounds.left+4,bounds.right-4-width);
    const y=clamp(ty,bounds.top+4,bounds.bottom-4-height);
    let score=shift+Math.abs(tx-x)+Math.abs(ty-y);
    if (taken.some(rect=>x<rect.right+4 && y<rect.bottom+4 && x+width+4>rect.left && y+height+4>rect.top)) continue;
    for (const {from,to} of links) {
      for (let k=0;k<=10;k++) {
        const ax=lerp(from.x,to.x,k/10),ay=lerp(from.y,to.y,k/10);
        const gap=k===0?from.r+2:k===10?to.r+2:5;
        if (Math.hypot(ax-clamp(ax,x,x+width),ay-clamp(ay,y,y+height))<gap) score+=90;
      }
    }
    if (!best || score<best.score) best={x,y,score};
  }
  if (!best) return;
  const {x,y}=best;
  c.beginPath();
  if (c.roundRect) c.roundRect(x,y,width,height,4);
  else c.rect(x,y,width,height);
  c.fillStyle='#081314eb'; c.fill(); c.strokeStyle=ink; c.lineWidth=1; c.stroke();
  c.textBaseline='middle'; c.fillStyle=ink; c.fillText(text,x+7,y+height/2);
  taken.push({left:x,top:y,right:x+width,bottom:y+height});
}

export class NativePlayer {
  constructor(host,{onFrame,onStatus,onViewChange}={}) {
    this.host=host;
    this.onFrame=onFrame;
    this.onStatus=onStatus;
    this.onViewChange=onViewChange;
    this.pointers=new Map();
  }
  load(game,options={}) {
    this.destroy();
    this.game=game;
    this.opts={zh:true,labels:false,orders:false,view:'free',vision:'all',focus:null,...options};
    this.frame=0;
    this.end=game.end;
    this.activeOrder=this.ownColor=this.enemyColor=null;
    this.activeCount=this.keptCount=this.targetCount=0;
    this.speed=speedOf(options.speed);
    this.playing=!!options.playing;
    this.target=Math.max(0,Math.round(Number(options.frame)||0));
    this.zoom=1;
    this.miniSize=null;
    this.snap=true;
    this.cachedKey='';
    this.overlayVisible=false;
    this.ready=false;
    this.stopped=false;
    this.created=performance.now();
    this.listeners=new AbortController();
    const {signal}=this.listeners;
    const promise=new Promise(resolve=>{this.resolveLoad=resolve;});
    const iframe=this.iframe=document.createElement('iframe');
    iframe.title=this.opts.zh?'星际争霸实战回放':'Brood War replay';
    iframe.style.cssText='position:absolute;inset:0;display:block;border:0;transform-origin:0 0;width:100%;height:100%;pointer-events:none';
    iframe.tabIndex=-1;
    iframe.allow="autoplay 'none'";
    const canvas=this.canvas=document.createElement('canvas');
    canvas.setAttribute('aria-hidden','true');
    canvas.style.cssText='position:absolute;inset:0;display:block;width:100%;height:100%;touch-action:none;cursor:grab';
    this.ctx=canvas.getContext('2d');
    const src=new URL('../viewer/native.html',import.meta.url);
    const rep=new URL(options.rep||game.rep,document.baseURI);
    src.searchParams.set('rep',rep.href);
    src.searchParams.set('lang',this.opts.zh?'zh':'en');
    if (game.opponent) {
      src.searchParams.set('nick1','ModelBot');
      src.searchParams.set('name1',game.arm==='V'?'N2937 + V5':'N2937');
    }
    window.addEventListener('message',e=>{
      if (this.stopped || e.origin!==src.origin || e.source!==iframe.contentWindow || e.data?.type!=='pilot-status') return;
      const {state,percent,message}=e.data;
      if (state==='error' && !String(message).includes('ResizeObserver loop')) this.fail(message);
      if (state==='download' && !this.ready) this.onStatus?.({state,percent});
      if (state==='playing') this.start();
    },{signal});
    iframe.addEventListener('load',()=>{
      const w=iframe.contentWindow;
      if (this.stopped || w.location.href!==src.href) return;
      this.prepare(w);
      this.start();
    },{signal});
    this.bindGestures();
    this.resize=new ResizeObserver(()=>this.invalidate());
    this.resize.observe(this.host);
    this.onStatus?.({state:'loading'});
    iframe.src=src.href;
    this.host.replaceChildren(iframe,canvas);
    this.loop=requestAnimationFrame(t=>this.tick(t));
    return promise;
  }
  prepare(w) {
    const doc=w.document;
    if (doc.getElementById('native-embed')) return;
    const style=doc.createElement('style');
    style.id='native-embed';
    style.textContent=
      'html,body,#replay-viewer,.widget_replay_viewer_widget,#canvas-area{inset:0!important;margin:0!important;padding:0!important;'+
      'position:absolute!important;width:100%!important;height:100%!important;min-height:0!important;max-height:none!important;overflow:hidden!important}'+
      '.widget_replay_viewer_widget>:not(#canvas-area),#canvas-area>:not(#canvas-zoom-outer){display:none!important}';
    doc.head.append(style);
    // Only silence this embedded instance. Do not change browser or viewer preferences.
    w.apply_audio_settings_to_runtime=()=>{
      // info-bar may try to restore sound before callMain constructs the UI.
      if (w.main_has_been_called) w.Module?.set_volume?.(0);
    };
    w.schedule_canvas_resize?.(true);
  }
  start() {
    if (this.w || this.stopped) return;
    const w=this.iframe?.contentWindow;
    if (!w?.main_has_been_called || !w._replay_get_value?.(4) || w.players?.length!==2) return;
    this.prepare(w);
    this.w=w;
    w._replay_set_value(1,1);
    w.Module.set_volume?.(0);
    w._observer_set_value?.(0);
    this.mySlot=w.players.find(slot=>w.UTF8ToString(w._player_get_value(slot,w.C_NICK))==='ModelBot')??this.game.side;
    [this.ownColor,this.enemyColor]=playerColors(w,this.mySlot);
    this.applyVision();
    w._replay_set_value(0,this.speed);
    this.end=w._replay_get_value(4);
    this.scale(this.host.clientWidth<510 ? .76 : 1);
    this.seek(this.target,this.playing);
  }
  setOptions(options={}) {
    if (!this.opts) return;
    const previous=this.opts.vision;
    this.opts={...this.opts,...options};
    if(this.w && this.opts.vision!==previous)this.applyVision();
    if (options.zh!=null && this.iframe) {
      this.iframe.title=options.zh?'星际争霸实战回放':'Brood War replay';
      this.w?.postMessage({type:'replay-language',lang:options.zh?'zh':'en'},location.origin);
    }
    this.invalidate();
  }
  setSpeed(speed) {
    this.speed=speedOf(speed);
    this.w?._replay_set_value(0,this.speed);
    this.emit();
  }
  play(on=true) {
    if (!this.opts || this.stopped) return;
    this.playing=!!on;
    if (this.playing && this.target==null && this.frame>=this.end) return this.seek(0,true);
    if (this.w && this.target==null) {
      this.w._replay_set_value(1,this.playing?0:1);
      wake(this.w);
    }
    this.emit();
  }
  pause() { this.play(false); }
  seek(frame,playing=false,snap=false) {
    if (!this.opts || this.stopped) return;
    this.snap=snap||!this.ready;
    this.playing=!!playing;
    this.target=clamp(Math.round(Number(frame)||0),0,this.end);
    this.activeOrder=null;
    this.activeCount=this.keptCount=this.targetCount=0;
    const w=this.w;
    if (!w) return;
    w._replay_set_value(1,1);
    this.settlingSince=performance.now();
    this.previousFrame=null;
    w.pendingRequestedReplayFrame=this.target;
    wake(w);
    this.clear();
    this.emit();
  }
  emit() {
    if (!this.w || this.stopped) return;
    const {frame,end,playing,speed,activeOrder,activeCount,keptCount,targetCount,ownColor,enemyColor}=this;
    const orderNumber=activeOrder ? decisions(this.game).indexOf(activeOrder)+1 : 0;
    // OpenBW clears the vision bit on the frame a player leaves the game.
    // Mask the viewer instead of revealing the whole map on that frame.
    const noVision=this.opts.vision==='self' && !this.w._player_get_value(this.mySlot,this.w.C_PLAYER_ACTIVE);
    const state={frame,end,playing,seeking:this.target!=null,speed,activeOrder,orderNumber,activeCount,keptCount,targetCount,ownColor,enemyColor,noVision};
    // A new selection may refer to another Dragoon on the same paused frame.
    const key=[frame,end,playing,state.seeking,speed,orderNumber,activeCount,keptCount,targetCount,ownColor,enemyColor,noVision].join('/');
    if (key===this.cachedKey) return;
    this.cachedKey=key;
    this.onFrame?.(state);
  }
  invalidate() {
    this.dirty=true;
    if (this.w && !this.stopped) wake(this.w);
  }
  tick(time) {
    if (this.stopped) return;
    this.loop=requestAnimationFrame(t=>this.tick(t));
    if (!this.w) {
      this.start();
      if (!this.w && time-this.created>1800000) this.fail('Replay data timed out');
      return;
    }
    const w=this.w;
    try {
      const current=w._replay_get_value(2);
      if (this.target!=null) {
        if (current!==this.target || w.pendingRequestedReplayFrame!=null) {
          if (time-this.settlingSince>90000) this.fail('Seek timed out at F'+current+' / F'+this.target);
          return;
        }
        this.target=null;
        if(this.opts.vision==='self' && w._player_get_value(this.mySlot,w.C_PLAYER_ACTIVE)
           && w._fog_of_war_vision_get_value()!==(1<<this.mySlot))this.applyVision();
        this.dirty=true;
        if (this.playing && current<this.end) {
          w._replay_set_value(1,0);
          wake(w);
        }
      }
      if (current>=this.end && this.playing) {
        w._replay_set_value(1,1);
        this.playing=false;
      }
      this.frame=current;
      const size=w.Module.canvas.width+'x'+w.Module.canvas.height;
      if (this.previousFrame!==current || this.dirty || this.previousSize!==size) {
        const orders=activeOrders(this.game,this.opts,current);
        this.activeOrder=orders[0]?.event||null;
        // Counts describe the replay frame even when the camera is panned away.
        this.activeCount=orders.length;
        this.keptCount=orders.filter(o=>o.event.kept===true).length;
        this.targetCount=new Set(orders.map(o=>o.event.new.uid)).size;
        if (this.dirty || this.previousSize!==size)this.syncMinimap();
        if (this.snap || (this.opts.view==='follow' && this.opts.vision!=='self')) {
          this.snap=false;
          const target=followTarget(this.game,this.opts,current,orders,w.Module.canvas);
          if (target) this.center(target.x,target.y);
        }
        if (!this.playing) w._ui_force_static_redraw?.();
        this.draw(orders);
        this.previousFrame=current;
        this.previousSize=size;
        this.dirty=false;
      }
      this.emit();
      if (!this.ready) {
        this.ready=true;
        this.resolveLoad?.(true);
        this.resolveLoad=null;
        this.onStatus?.({state:'ready'});
      }
    } catch (e) { this.fail(e.message); }
  }
  center(x,y) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !this.w) return;
    const w=this.w;
    (w._ui_set_screen_center_manual||w._ui_set_screen_center)(Math.round(x),Math.round(y));
  }
  // The WASM surface has a logical width distinct from CSS width when either
  // zoom control is active. Project through both iframe and nested viewport.
  projection() {
    const w=this.w;
    const frame=this.iframe.getBoundingClientRect(), host=this.canvas.getBoundingClientRect();
    const area=w.document.getElementById('canvas-area').getBoundingClientRect();
    const source=w.Module.canvas, rect=source.getBoundingClientRect();
    const sx=frame.width/w.innerWidth, sy=frame.height/w.innerHeight;
    const dx=frame.left-host.left,dy=frame.top-host.top;
    const x0=w._ui_get_screen_pos(0),y0=w._ui_get_screen_pos(1);
    const kx=rect.width*sx/source.width, ky=rect.height*sy/source.height;
    const ox=dx+sx*rect.left,oy=dy+sy*rect.top;
    const bounds={
      left:Math.max(0,dx+sx*area.left,ox),top:Math.max(0,dy+sy*area.top,oy),
      right:Math.min(host.width,dx+sx*area.right,dx+sx*rect.right),
      bottom:Math.min(host.height,dy+sy*area.bottom,dy+sy*rect.bottom)
    };
    return {bounds,kx,ky,host,world:p=>({x:x0+(p.x-ox)/kx,y:y0+(p.y-oy)/ky}),
      project:p=>({x:ox+(p.x-x0)*kx,y:oy+(p.y-y0)*ky})};
  }
  clear() {
    if (!this.overlayVisible) return;
    const c=this.ctx;
    c.setTransform(1,0,0,1,0,0);
    c.clearRect(0,0,this.canvas.width,this.canvas.height);
    this.overlayVisible=false;
  }
  draw(orders) {
    this.clear();
    if (!orders.length) return;
    const projection=this.projection();
    const {bounds,kx,ky,project,host}=projection;
    const {left,top,right,bottom}=bounds;
    if (right<=left || bottom<=top || !kx || !ky) return;
    const {width,height}=host;
    const dpr=Math.min(window.devicePixelRatio||1,3,Math.sqrt(12000000/(width*height)));
    const c=this.ctx,canvas=this.canvas;
    const cw=Math.round(dpr*width),ch=Math.round(dpr*height);
    if (canvas.width!==cw || canvas.height!==ch) { canvas.width=cw; canvas.height=ch; }
    c.setTransform(cw/width,0,0,ch/height,0,0);
    c.save();
    // Keep the native minimap usable and clear even while dragging or zooming.
    const mini=this.minimapRect(projection),taken=[];
    const excluded=mini && {
      left:mini.left-3,top:mini.top-3,
      right:mini.left+mini.width+3,bottom:mini.top+mini.height+3
    };
    c.beginPath(); c.rect(left,top,right-left,bottom-top);
    if (excluded) {
      const x=Math.max(left,excluded.left),y=Math.max(top,excluded.top);
      c.rect(x,y,Math.min(right,excluded.right)-x,Math.min(bottom,excluded.bottom)-y);
      taken.push(excluded);
    }
    c.clip('evenodd');
    c.lineCap='round'; c.lineJoin='round';
    const radius=unit=>clamp((unit.type===65?14:21)*(kx+ky)/2,8,48);
    const visible=p=>p.x>=left && p.y>=top && p.x<=right && p.y<=bottom &&
      !(excluded && p.x>=excluded.left && p.x<=excluded.right && p.y>=excluded.top && p.y<=excluded.bottom);
    // A target can be shared by several Dragoons. Draw its marker once and
    // converge all arrows at the same projected position, matching by replay UID.
    const targets=new Map();
    const links=orders.map(({a,b,event},i)=>{
      const from={...project(a),r:radius(event.actor),id:event.actor.id,ink:event.kept===true?KEPT:CHANGED};
      const uid=event.new.uid;
      if (!targets.has(uid)) {
        targets.set(uid,{...project(b),r:radius(event.new),id:event.new.id,count:0,main:i===0});
      }
      const to=targets.get(uid);
      to.count++;
      return {from,to,main:i===0};
    });
    this.overlayVisible=links.some(({from,to})=>visible(from)||visible(to));
    if (this.overlayVisible) {
      if (this.opts.orders) for (let i=links.length-1;i>=0;i--) {
        const {from,to,main}=links[i];
        if (!visible(from) && !visible(to)) continue;
        arrow(c,from,to,from.r,to.r,main);
      }
      for (const {from,main} of links) if (visible(from)) ring(c,from,from.r,from.ink,main);
      for (const to of targets.values()) if (visible(to)) ring(c,to,to.r,TARGET,to.main||to.count>1);
      if (this.opts.labels) {
        const shooter=links[0].from;
        if (visible(shooter)) label(c,shooter,'V5 #'+shooter.id,shooter.ink,bounds,taken,links);
        for (const to of targets.values()) {
          if (!visible(to) || (!to.main && to.count===1)) continue;
          const text=to.count>1 ? '#'+to.id+'  ×'+to.count : (this.opts.zh?'目标 #':'Target #')+to.id;
          label(c,to,text,TARGET,bounds,taken,links);
        }
      }
    }
    c.restore();
  }
  scale(value) {
    this.zoom=clamp(value,.57,2.3);
    const style=this.iframe.style;
    style.width=style.height=(100/this.zoom)+'%';
    style.transform='scale('+this.zoom+')';
    if (this.w) {
      this.w.schedule_canvas_resize?.(true);
      this.w.resize_canvas?.(this.w.Module.canvas);
      this.invalidate();
    }
  }
  applyVision() {
    const w=this.w, self=this.opts.vision==='self';
    w.Module.set_primary_perspective_player?.(self?this.mySlot:-1);
    w._fog_of_war_set_value(self?1:0);
    for(const slot of w.players)w._fog_of_war_player_set_value(slot, !self||slot===this.mySlot?1:0);
    this.clear();
    this.activeOrder=null;
    this.activeCount=this.keptCount=this.targetCount=0;
    w._ui_force_static_redraw?.();
    this.invalidate();
  }
  freeCamera() {
    this.snap=false;
    if(this.opts.view==='free')return;
    this.opts.view='free';
    this.onViewChange?.('free');
  }
  syncMinimap() {
    // OpenBW anchors the map four render pixels from the lower left.
    // Set its reference independently of camera zoom so it remains easy to use.
    const w=this.w, src=w.Module.canvas;
    const width=this.host.clientWidth, height=this.host.clientHeight;
    if(!width||!height||!src.width||!src.height)return;
    const scale=Math.min(1, width/440, height/265);
    const rw=Math.round(width/scale), rh=Math.round(height/scale);
    w._ui_set_minimap_reference_size(rw,rh);
    this.miniSize={width:Math.round(this.game.tiles[0]*src.width/rw),
      height:Math.round(this.game.tiles[1]*src.height/rh)};
  }
  minimapRect(projection) {
    if(!this.miniSize||!this.w)return null;
    const {kx,ky,bounds}=projection||this.projection();
    const height=ky*this.miniSize.height;
    return {left:bounds.left+4*kx,top:bounds.bottom-4*ky-height,width:kx*this.miniSize.width,height};
  }
  locate(p,rect) {
    this.freeCamera();
    const nx=clamp((p.x-rect.left)/rect.width,0,1);
    const ny=clamp((p.y-rect.top)/rect.height,0,1);
    this.center(nx*this.game.tiles[0]*32,ny*this.game.tiles[1]*32);
    this.invalidate();
  }
  move(from,to,factor=1) {
    if (!this.w || !this.ready) return;
    const before=this.projection().world(from);
    if (factor!==1) this.scale(this.zoom*factor);
    const {kx,ky,host}=this.projection();
    this.freeCamera();
    this.center(before.x+(host.width/2-to.x)/kx,before.y+(host.height/2-to.y)/ky);
    this.invalidate();
  }
  bindGestures() {
    const canvas=this.canvas;
    const on=(event,fn)=>canvas.addEventListener(event,fn,{passive:false,signal:this.listeners.signal});
    const local=e=>{
      const r=canvas.getBoundingClientRect();
      return {x:e.clientX-r.left,y:e.clientY-r.top};
    };
    const gesture=()=>{
      const [a,b]=this.pointers.values();
      return !b?{...a,d:1}:{x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    };
    let mapDrag=null;
    const hitMap=(p,r)=>r&&p.x>=r.left&&p.x<=r.left+r.width&&p.y>=r.top&&p.y<=r.top+r.height;
    on('pointerdown',e=>{
      if (!this.ready || this.target!=null || e.button!==0 || mapDrag || this.pointers.size>=2) return;
      const p=local(e), rect=this.minimapRect();
      canvas.setPointerCapture(e.pointerId);
      if(!this.pointers.size && hitMap(p,rect)){
        mapDrag={id:e.pointerId,rect};
        canvas.style.cursor='crosshair';
        this.locate(p,rect);
        return;
      }
      this.pointers.set(e.pointerId,p);
      canvas.style.cursor='grabbing';
    });
    on('pointermove',e=>{
      if(mapDrag){
        if(mapDrag.id===e.pointerId)this.locate(local(e),mapDrag.rect);
        return;
      }
      if(!this.pointers.has(e.pointerId)){
        if(!this.pointers.size && e.pointerType==='mouse')canvas.style.cursor=hitMap(local(e),this.minimapRect())?'crosshair':'grab';
        return;
      }
      const prev=gesture();
      this.pointers.set(e.pointerId,local(e));
      const next=gesture();
      if (prev.x!==next.x || prev.y!==next.y || prev.d!==next.d) this.move(prev,next,next.d/prev.d);
    });
    for (const type of ['pointerup','pointercancel','lostpointercapture']) on(type,e=>{
      if(mapDrag){
        if(mapDrag.id!==e.pointerId)return;
        if(type==='pointerup')this.locate(local(e),mapDrag.rect);
        mapDrag=null;
      }
      this.pointers.delete(e.pointerId);
      if (!this.pointers.size) canvas.style.cursor='grab';
    });
    on('wheel',e=>{
      if (!this.ready || e.deltaY===0) return;
      e.preventDefault();
      const p=local(e);
      if(mapDrag || hitMap(p,this.minimapRect()))return;
      const step=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1;
      this.move(p,p,Math.exp(clamp(-e.deltaY*step*.0015,-.5,.5)));
    });
  }
  fail(reason) {
    if (this.stopped) return;
    this.destroy();
    this.onStatus?.({state:'error',message:String(reason||'Replay unavailable').slice(0,200)});
  }
  destroy() {
    this.stopped=true;
    this.ready=false;
    this.listeners?.abort();
    this.resize?.disconnect();
    this.pointers.clear();
    cancelAnimationFrame(this.loop);
    this.resolveLoad?.(false);
    this.resolveLoad=null;
    this.activeOrder=this.ownColor=this.enemyColor=null;
    this.activeCount=this.keptCount=this.targetCount=0;
    this.iframe?.remove();
    this.canvas?.remove();
    this.w=this.iframe=this.canvas=this.ctx=this.game=this.opts=null;
  }
}
