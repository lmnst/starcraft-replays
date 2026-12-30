// Field Micro • Canvas coordinates are CSS pixels. World coordinates are Brood War pixels.
// The playback clock and all event windows are expressed in report frames.
const OWN = '#83cdf9', ENEMY = '#ff9a84', NEW = '#c4db91', OLD = '#f2c58b';
const PAPER = '#e4edeb', INK = '#101515', SHIELD = '#75c7f5';
const TAU = Math.PI * 2;
const clamp = (x, low, high) => Math.max(low, Math.min(x, high));
const mix = (a, b, k) => a + (b - a) * k;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const color = side => side === 0 ? OWN : ENEMY;
const ui = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
const mono = 'ui-monospace, "SFMono-Regular", Consolas, monospace';
const names = {
  60:['海盗船','Corsair'], 61:['隐刀','DT'], 63:['黑暗执政官','Dark Archon'],
  64:['探机','Probe'], 65:['狂热者','Zealot'], 66:['龙骑士','Dragoon'],
  67:['高阶圣堂','Templar'], 68:['执政官','Archon'], 69:['运输机','Shuttle'],
  70:['侦察机','Scout'], 71:['仲裁者','Arbiter'], 72:['航母','Carrier'],
  83:['金甲虫','Reaver'], 84:['观察者','Observer'], 154:['基地','Nexus'],
  156:['水晶塔','Pylon'], 160:['兵营','Gateway'], 162:['光子炮','Cannon']
};
function circle(c,x,y,r,fill,stroke,width=1) {
  c.beginPath(); c.arc(x,y,r,0,TAU);
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.lineWidth = width; c.strokeStyle = stroke; c.stroke(); }
}
function line(c,x,y,toX,toY,stroke,width=1) {
  c.beginPath(); c.moveTo(x,y); c.lineTo(toX,toY);
  c.strokeStyle = stroke; c.lineWidth = width; c.stroke();
}
function box(c,x,y,w,h,r=4) {
  c.beginPath();
  if (c.roundRect) c.roundRect(x,y,w,h,r);
  else c.rect(x,y,w,h);
}
function firstAt(rows,frame,stride=1) {
  let a=0, b=rows.length/stride;
  while (a<b) {
    const i=(a+b)>>>1;
    if ((stride===1 ? rows[i][0] : rows[i*stride]) < frame) a=i+1;
    else b=i;
  }
  return a*stride;
}
function between(rows,from,to,visit) {
  for (let i=firstAt(rows,from); i<rows.length && rows[i][0]<=to; i++) visit(rows[i]);
}
function sample(points,f) {
  // Interpolate movement only. HP and shields stay at the latest observed values.
  const right=firstAt(points,f,5);
  const left=right===0 || points[right]===f ? right : right-5;
  const t=left===right || right===points.length ? 0 : (f-points[left])/(points[right]-points[left]);
  return {
    x:t ? mix(points[left+1],points[right+1],t) : points[left+1],
    y:t ? mix(points[left+2],points[right+2],t) : points[left+2],
    hp:points[left+3], sh:points[left+4]
  };
}

// Terrain data is the measured build-tile grid from the corresponding micro-viz log.
// Shade and smooth between tile centres only for display, never for unit placement.
const terrains = new Map();
async function terrainFor(name,w,h) {
  const key=String(name).toLowerCase().replace(/[^a-z]/g,'');
  if (!['benzene','heartbreakridge','destination'].includes(key)) return null;
  if (!terrains.has(key)) {
    const request=fetch(new URL('./data/maps/'+key+'.json', import.meta.url))
      .then(res=>{ if (!res.ok) throw Error('Map HTTP '+res.status); return res.json(); })
      .then(({tiles,terrain})=>makeRelief(tiles[0],tiles[1],terrain));
    terrains.set(key,request);
    request.catch(()=>terrains.delete(key));
  }
  const image=await terrains.get(key);
  if (image.width!==w*8 || image.height!==h*8) throw Error('Terrain dimensions do not match replay');
  return image;
}
function makeRelief(w,h,tiles) {
  const image=document.createElement('canvas');
  const W=image.width=w*8, H=image.height=h*8;
  const c=image.getContext('2d'), pixels=c.createImageData(W,H);
  const heights=tiles.map(v=>(v>>3)&3), walks=tiles.map(v=>(v&7)*.25);
  const height=new Float32Array(W*H), walk=new Float32Array(W*H);
  for (let y=0;y<H;y++) {
    const ty=clamp((y+.5)/8-.5,0,h-1), y0=Math.floor(ty), y1=Math.min(y0+1,h-1);
    for (let x=0;x<W;x++) {
      const tx=clamp((x+.5)/8-.5,0,w-1), x0=Math.floor(tx), x1=Math.min(x0+1,w-1);
      const a=y0*w+x0, b=y0*w+x1, d=y1*w+x0, e=y1*w+x1;
      const s=tx-x0, t=ty-y0, k=y*W+x;
      height[k]=mix(mix(heights[a],heights[b],s),mix(heights[d],heights[e],s),t);
      walk[k]=mix(mix(walks[a],walks[b],s),mix(walks[d],walks[e],s),t);
    }
  }
  const dst=pixels.data;
  for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
    const k=y*W+x, z=height[k], v=walk[k];
    const prev=x && y ? k-W-1 : k, next=x<W-1 && y<H-1 ? k+W+1 : k;
    const light=(walk[next]-walk[prev])*12+(height[next]-height[prev])*6;
    const ridge=v*Math.max(0,1-Math.abs((z%1)-.5)*9);
    const edge=Math.max(0,1-Math.abs(v-.39)*9);
    const grain=(((x*15331)^(y*7919)^(x*y*17))&31)/22.0;
    const hatch=(x+y)%6===0 ? 4*(1-v) : 0;
    const tint=light+ridge*14+edge*19+hatch+grain;
    dst[k*4]=12+(10+5*z)*v+tint;
    dst[k*4+1]=20+(13+6*z)*v+tint*1.1;
    dst[k*4+2]=21+(11+5*z)*v+tint;
    dst[k*4+3]=255;
  }
  c.putImageData(pixels,0,0);
  return image;
}

// Arc the two decision arrows away from each other even if both targets are collinear.
function arrow(c,a,b,ink,width,curve=0,dashed=false,head=7) {
  const d=distance(a,b);
  if (d<6) return;
  const dx=(b.x-a.x)/d, dy=(b.y-a.y)/d;
  const bend=clamp(curve,-d*.38,d*.38);
  const mid={x:(a.x+b.x)/2-dy*bend, y:(a.y+b.y)/2+dx*bend};
  const len=distance(a,mid), r0=Math.min((a.r||0)+3,d*.22), r1=Math.min((b.r||0)+4,d*.26);
  const ux=(b.x-mid.x)/len, uy=(b.y-mid.y)/len;
  const x=b.x-ux*r1, y=b.y-uy*r1, size=Math.min(d*.22,head);
  c.save();
  c.beginPath(); c.moveTo(a.x+(mid.x-a.x)*r0/len,a.y+(mid.y-a.y)*r0/len);
  c.quadraticCurveTo(mid.x,mid.y,x-ux*size*.5,y-uy*size*.5);
  if (dashed) c.setLineDash(width>1.5 ? [6,5] : [3,4]);
  if (width>1.5) { c.strokeStyle='#0b1213de'; c.lineWidth=width+3; c.stroke(); }
  c.strokeStyle=ink; c.lineWidth=width; c.stroke(); c.setLineDash([]);
  c.beginPath(); c.moveTo(x,y);
  c.lineTo(x-size*(ux+uy*.52),y-size*(uy-ux*.52));
  c.lineTo(x-size*(ux*.72),y-size*(uy*.72));
  c.lineTo(x-size*(ux-uy*.52),y-size*(uy+ux*.52));
  c.closePath(); c.fillStyle=ink; c.fill();
  c.restore();
}

// Abstract unit symbols. Hull and shield bars use their own, independent maxima.
function glyph(c,p,showBars) {
  const {x,y,r,type,side}=p, ink=color(side);
  if (r<3.6) {
    circle(c,x,y,r,ink,'#091212',.8);
    return;
  }
  c.save();
  c.translate(x,y); c.scale(r,r);
  c.strokeStyle=ink; c.fillStyle=side===0 ? '#18384a' : '#4b2a26';
  c.lineWidth=clamp(r*.125,1,2)/r;
  c.beginPath();
  if (type===66) { // four outriggers and a circular core
    for (let i=0;i<4;i++) {
      c.moveTo(-.39,-.57); c.lineTo(-.91,-.86); c.lineTo(-.83,-.32); c.lineTo(-.5,-.16);
      c.rotate(Math.PI/2);
    }
    c.fill(); c.stroke();
    circle(c,0,0,.64,c.fillStyle,ink,c.lineWidth);
    circle(c,0,0,.28,ink);
  } else if (type===65 || type===61) { // double chevron
    c.moveTo(0,-1); c.lineTo(.84,-.08); c.lineTo(.48,.82);
    c.lineTo(0,.45); c.lineTo(-.48,.82); c.lineTo(-.84,-.08); c.closePath();
    c.fill(); c.stroke();
    c.beginPath(); c.moveTo(-.47,.08); c.lineTo(0,-.43); c.lineTo(.47,.08); c.stroke();
  } else if (type>=106) {
    c.rect(-.76,-.76,1.52,1.52); c.fill(); c.stroke();
    c.rotate(Math.PI/4); c.fillStyle=ink; c.fillRect(-.32,-.32,.64,.64);
  } else if (type===64) {
    c.rotate(Math.PI/4); c.rect(-.62,-.62,1.24,1.24); c.fill(); c.stroke();
  } else {
    circle(c,0,0,.8,c.fillStyle,ink,c.lineWidth);
    if (type===67 || type===68) circle(c,0,0,.36,ink);
    else line(c,-.42,0,.42,0,ink,c.lineWidth);
  }
  c.restore();
  if (!showBars || p.hpMax<=0) return;
  const w=Math.round(clamp(r*2.18,13,38)), h=r>=12 ? 2.5 : 2;
  const left=Math.round(x-w/2), top=Math.round(y+r+2);
  c.fillStyle='#081011e8'; c.fillRect(left-1,top-1,w+2,p.shMax>0 ? h*2+3 : h+2);
  if (p.shMax>0) {
    c.fillStyle=SHIELD; c.fillRect(left,top,w*clamp(p.sh/p.shMax,0,1),h);
  }
  const hp=clamp(p.hp/p.hpMax,0,1);
  c.fillStyle=hp<.25 ? '#ff8569' : hp<.55 ? '#f3ce82' : '#a6d889';
  c.fillRect(left,top+(p.shMax>0 ? h+1 : 0),w*hp,h);
}

function normalizeFocus(focus) {
  if (!Array.isArray(focus)) return focus;
  const [frame,actor,old,next,shot,hit,damage]=focus;
  return {kind:'change',frame,actor:{uid:actor},old:{uid:old},new:{uid:next},shot,hit,damage};
}

export class Battle {
  constructor(canvas) {
    this.canvas=canvas;
    this.c=canvas.getContext('2d',{alpha:false});
    this.last=null;
    this.cam=null;
    this.pointers=new Map();
    this.listeners=new AbortController();
    const on=(event,fn)=>canvas.addEventListener(event,fn,{passive:false,signal:this.listeners.signal});
    canvas.style.touchAction='none';
    const relative=e=>{
      const r=canvas.getBoundingClientRect();
      return {x:e.clientX-r.left,y:e.clientY-r.top};
    };
    on('wheel',e=>{
      if (!this.cam || e.deltaY===0) return;
      e.preventDefault();
      const k=e.deltaMode===1 ? 16 : e.deltaMode===2 ? this.h : 1;
      this.zoomBy(Math.exp(clamp(-e.deltaY*k*.0016,-.7,.7)),relative(e));
    });
    on('pointerdown',e=>{
      if (!this.cam || e.button!==0 || this.pointers.size>=2) return;
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId,relative(e));
    });
    const gesture=()=>{
      const [a,b]=this.pointers.values();
      return !b ? {...a,d:1} : {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,distance(a,b))};
    };
    on('pointermove',e=>{
      if (!this.pointers.has(e.pointerId) || !this.cam) return;
      const prev=gesture();
      this.pointers.set(e.pointerId,relative(e));
      const now=gesture();
      if (now.x!==prev.x || now.y!==prev.y || now.d!==prev.d) this.zoomBy(now.d/prev.d,prev,now);
    });
    for (const name of ['pointerup','pointercancel','lostpointercapture']) on(name,e=>this.pointers.delete(e.pointerId));
    this.resize=new ResizeObserver(()=>this.redraw());
    this.resize.observe(canvas);
    window.addEventListener('resize',()=>this.redraw(),{signal:this.listeners.signal});
  }
  async load(game,mapName=game.map) {
    const token=this.token=Symbol();
    const [w,h]=game.tiles;
    const relief=await terrainFor(mapName,w,h).catch(error=>{
      console.warn('Field Micro: terrain unavailable',error);
      return null;
    });
    if (token!==this.token) return;
    this.game=game;
    this.mw=w*32; this.mh=h*32;
    this.relief=relief;
    this.cam=this.last=null;
    this.pointers.clear();
  }
  destroy() {
    this.listeners.abort();
    this.resize.disconnect();
    this.pointers.clear();
    this.cam=this.last=this.game=this.token=null;
  }
  redraw() {
    if (this.last) this.draw(this.last.f,this.last.opts);
  }
  setView(view) {
    if (!this.last) return;
    const changed=this.last.opts.view!==view;
    this.last.opts={...this.last.opts,view};
    if (changed) this.onViewChange?.(view);
    this.redraw();
  }
  resetView() {
    this.cam=null;
    this.setView('follow');
  }
  zoomBy(factor,from={x:this.w/2,y:this.h/2},to=from) {
    if (!this.cam || !Number.isFinite(factor)) return;
    const {x,y,z}=this.cam, zoom=clamp(z*factor,this.fit,6);
    this.cam={
      x:x+(from.x-this.w/2)/z-(to.x-this.w/2)/zoom,
      y:y+(from.y-this.h/2)/z-(to.y-this.h/2)/zoom,
      z:zoom
    };
    this.setView('free');
  }
  track(f,focus,units) {
    const {game,w,h}=this;
    const subjects=[];
    if (focus?.actor && Math.abs(f-focus.frame)<=132) {
      for (const ref of [focus.actor,focus.old,focus.new]) {
        if (!ref) continue;
        const live=units.get(ref.uid);
        if (live) subjects.push(live);
        if (Number.isFinite(ref.x) && Number.isFinite(ref.y)) subjects.push(ref);
      }
    }
    if (subjects.length) {
      const xs=subjects.map(p=>p.x), ys=subjects.map(p=>p.y);
      const x0=Math.min(...xs), x1=Math.max(...xs), y0=Math.min(...ys), y1=Math.max(...ys);
      return {x:(x0+x1)/2,y:(y0+y1)/2,
        z:Math.min(w/465,h/305,Math.max(80,w-104)/Math.max(1,x1-x0),Math.max(80,h-112)/Math.max(1,y1-y0))};
    }
    if (Number.isFinite(focus?.x) && Number.isFinite(focus?.y)) return {x:focus.x,y:focus.y,z:Math.min(w/580,h/370)};
    const fight=focus?.x0!=null && f>=focus.start-120 && f<=focus.end+120 ? focus :
      game.fights.find(a=>a.category==='army' && a.start<=f && a.end>=f);
    // Use nearby observed events, weighted by distance in time. The two fight
    // anchors are the first and last contacts, NOT the bounds of the army.
    let x=0, y=0, sum=0;
    const add=(px,py,k)=>{ x+=px*k; y+=py*k; sum+=k; };
    let ref=null;
    if (fight) {
      const t=clamp((f-fight.start)/Math.max(1,fight.end-fight.start),0,1);
      ref={x:mix(fight.x0,fight.x1,t),y:mix(fight.y0,fight.y1,t)};
    }
    between(game.shots,f-60,f+60,([time,,,sx,sy,tx,ty])=>{
      if (ref && Math.hypot(ref.x-tx,ref.y-ty)>720) return;
      if (!ref) ref={x:tx,y:ty};
      const k=(1-Math.abs(f-time)/61)**2;
      add(tx,ty,k); if (sx>=0 && sy>=0) add(sx,sy,k*.7);
    });
    if (!sum && ref) add(ref.x,ref.y,1);
    if (!sum) {
      const own=[...units.values()].filter(p=>p.side===0);
      for (const p of own) if (p.type<106 && p.type!==64 && p.type!==84 && p.type!==85) add(p.x,p.y,1);
      if (!sum) for (const p of own) if (p.type===154) add(p.x,p.y,1);
    }
    if (!sum) return {x:this.mw/2,y:this.mh/2,z:this.fit};
    return {x:x/sum,y:y/sum,z:Math.min(w/660,h/460)};
  }
  position(f,focus,units,view) {
    const {mw,mh,w,h}=this;
    this.fit=Math.max(.015,Math.min((w-16)/mw,(h-16)/mh));
    if (view==='map') this.cam={x:mw/2,y:mh/2,z:this.fit};
    else if (view!=='free' || !this.cam) {
      const target=this.track(f,focus,units);
      const delta=this.last ? f-this.last.f : -1;
      const smooth=this.cam && this.last?.opts.view===view && delta>0 && delta<=12 &&
        this.last.opts.focus===this.opts.focus && f!==focus?.frame && distance(this.cam,target)*target.z<Math.min(w,h)*.72;
      const t=smooth ? 1-Math.exp(-delta/6) : 1;
      if (smooth) for (const k of ['x','y','z']) target[k]=mix(this.cam[k],target[k],t);
      this.cam=target;
    }
    this.cam.z=clamp(this.cam.z,this.fit,6);
    if (view==='free') {
      this.cam.x=clamp(this.cam.x,0,mw);
      this.cam.y=clamp(this.cam.y,0,mh);
    }
    this.z=this.cam.z;
    this.ox=w/2-this.cam.x*this.z;
    this.oy=h/2-this.cam.y*this.z;
  }
  point(x,y) { return {x:x*this.z+this.ox,y:y*this.z+this.oy}; }
  visible(p,pad=0) { return p.x>=-pad && p.x<=this.w+pad && p.y>=-pad && p.y<=this.h+pad; }
  background() {
    const {c,w,h,z,ox,oy,mw,mh,relief}=this;
    c.fillStyle=INK;
    c.fillRect(0,0,w,h);
    c.save();
    c.beginPath(); c.rect(ox,oy,mw*z,mh*z); c.clip();
    if (relief) c.drawImage(relief,ox,oy,mw*z,mh*z);
    else { c.fillStyle='#1b2928'; c.fillRect(0,0,w,h); }
    let step=128*z;
    while (step<46) step*=2;
    while (step>155) step/=2;
    const sx=ox%step, sy=oy%step;
    c.beginPath();
    for (let x=sx;x<w;x+=step) { c.moveTo(x,0); c.lineTo(x,h); }
    for (let y=sy;y<h;y+=step) { c.moveTo(0,y); c.lineTo(w,y); }
    c.strokeStyle='#a3bdba10'; c.lineWidth=1; c.stroke();
    c.beginPath();
    for (let x=sx;x<w;x+=step) for (let y=sy;y<h;y+=step) {
      c.moveTo(x-2,y); c.lineTo(x+2,y); c.moveTo(x,y-2); c.lineTo(x,y+2);
    }
    c.strokeStyle='#b7d5cd2a'; c.stroke();
    c.restore();
    c.strokeStyle='#90a7a345'; c.lineWidth=1; c.strokeRect(ox,oy,mw*z,mh*z);
    const grad=c.createRadialGradient(w/2,h/2,0,w/2,h/2,Math.hypot(w,h)/2);
    grad.addColorStop(.35,'#0a101000'); grad.addColorStop(1,'#060e0f65');
    c.fillStyle=grad; c.fillRect(0,0,w,h);
  }
  draw(frame,{focus=null,mode='both',zh=true,view='follow',orders=true,labels=true}={}) {
    if (!this.game) return;
    const {canvas,c,game}=this;
    const w=this.w=canvas.clientWidth, h=this.h=canvas.clientHeight;
    const f=this.f=clamp(Math.floor(frame),0,game.end);
    this.opts={focus,mode,zh,view,orders,labels};
    if (!w || !h) { this.last={f,opts:this.opts}; return; }
    const scale=Math.min(window.devicePixelRatio||1,3,Math.sqrt(12000000/(w*h)));
    const W=Math.round(w*scale), H=Math.round(h*scale);
    if (canvas.width!==W || canvas.height!==H) { canvas.width=W; canvas.height=H; }
    c.setTransform(W/w,0,0,H/h,0,0);
    c.lineJoin='round'; c.lineCap='round';
    const item=normalizeFocus(focus);
    const pick=item?.actor && f>=item.frame && f<=item.frame+Math.max(45,Math.min(120,(item.hit||item.shot||item.frame)-item.frame+22)) ? item : null;
    const roles=pick ? [
      ['actor',pick.actor,OWN],['old',pick.old,OLD],['new',pick.new,NEW]
    ].filter(([key,p])=>p && !(key==='new' && mode==='old') && !(key==='old' && mode==='actual')) : [];
    const units=new Map();
    for (const [uid,side,type,start,end,hpMax,shMax,points] of game.units) {
      if (start>f || end<f || !points.length) continue;
      const p=sample(points,f);
      if (p.x<0 || p.y<0) continue;
      units.set(uid,{uid,side,type,hpMax,shMax,points,start,...p});
    }
    // At the actual decision frame the audit contains finer measurements than
    // the six-frame tracks. Apply the same snapshot in every comparison mode.
    if (pick?.frame===f) for (const ref of [pick.actor,pick.old,pick.new]) {
      const p=units.get(ref?.uid);
      if (p && Number.isFinite(ref.x)) Object.assign(p,{x:ref.x,y:ref.y,hp:ref.hp??p.hp,sh:ref.shield??p.sh});
    }
    this.position(f,item,units,view);
    this.last={f,opts:this.opts};
    this.background();
    const live=this.live=new Map(), visible=[];
    for (const p of units.values()) {
      const size=p.type>=106 ? 21 : p.type===66 ? 12 : p.type===64 || p.type===85 ? 6 : 9;
      const r=clamp(size*this.z,1.9,25);
      const s={...p,...this.point(p.x,p.y),r};
      live.set(p.uid,s);
      if (this.visible(s,40)) visible.push(s);
    }
    const important=[];
    for (const [role,ref,ink] of roles) {
      const p=live.get(ref.uid);
      if (!p) continue;
      p.role=role; p.ref=ref; p.ink=ink;
      p.r=Math.max(p.r,this.z<.24 ? 3.5 : 7);
      important.push(p);
    }
    this.trails(visible);
    if (orders) this.commands(pick);
    this.shots();
    for (const p of visible) {
      if (p.role) continue;
      c.globalAlpha=important.length ? (p.type>=106 ? .43 : .70) : p.type>=106 ? .75 : 1;
      glyph(c,p,this.z>=.55 && p.r>=5 && p.type!==85);
    }
    c.globalAlpha=1;
    this.events(important);
    if (pick) this.decision(pick,important);
    this.overview(important);
  }
  trails(visible) {
    const {c,f,z}=this;
    if (z<.26) return;
    for (const p of visible) {
      if (p.type>=106 || p.type===64 || p.type===85) continue;
      let last=p, len=0;
      const duration=p.role ? 48 : 30;
      c.beginPath(); c.moveTo(p.x,p.y);
      for (let i=6;i<=duration && f-i>=p.start;i+=6) {
        const pt=sample(p.points,f-i);
        const q=this.point(pt.x,pt.y);
        if (distance(last,q)>64*z) break; // do not draw a teleport as a path
        c.lineTo(q.x,q.y);
        len+=distance(last,q);
        last=q;
      }
      if (len<4) continue;
      const gradient=c.createLinearGradient(p.x,p.y,last.x,last.y);
      gradient.addColorStop(0,color(p.side)+(p.role ? 'bc' : '62'));
      gradient.addColorStop(1,color(p.side)+'08');
      c.strokeStyle=gradient; c.lineWidth=p.role ? 2.5 : 1.4; c.stroke();
    }
  }
  commands(pick) {
    const {c,f,z,live}=this;
    if (z<.23) return;
    const orders=new Map();
    between(this.game.orders,f-18,f,row=>orders.set(row[1],row));
    for (const [when,uid,kind,target,x,y,net] of orders.values()) {
      const actor=live.get(uid);
      if (!actor || !this.visible(actor,0) || actor.uid===pick?.actor.uid) continue;
      const end=kind===1 ? live.get(target) : (x>=0 && y>=0 ? this.point(x,y) : null);
      if (!end || distance(actor,end)<actor.r+5) continue;
      const ink=net===1 ? NEW : kind===10 ? OWN : PAPER;
      c.globalAlpha=(1-(f-when)/22)*(pick ? .23 : net===1 ? .8 : .47);
      const d=distance(actor,end), t=Math.min(1,Math.min(175*z,138)/d);
      const to=t<1 ? {x:mix(actor.x,end.x,t),y:mix(actor.y,end.y,t)} : end;
      arrow(c,actor,to,ink,net===1 ? 1.7 : 1,0,kind===10,5);
      if (t===1 && kind!==1) circle(c,end.x,end.y,3,null,ink);
    }
    c.globalAlpha=1;
  }
  shots() {
    const {c,f,z,live}=this;
    between(this.game.shots,f-7,f,([time,source,,sx,sy,tx,ty])=>{
      if (sx<0 || sy<0 || tx<0 || ty<0) return;
      const a=this.point(sx,sy), b=this.point(tx,ty);
      if (!this.visible(a,100) && !this.visible(b,100)) return;
      const shooter=live.get(source);
      const ink=shooter ? color(shooter.side) : PAPER;
      c.globalAlpha=(1-(f-time)/8)*.64;
      line(c,a.x,a.y,b.x,b.y,ink,z>.28 ? 1.35 : .8);
      circle(c,a.x,a.y,(shooter?.r||3)+(f-time)*.8,null,ink,1.5);
    });
    c.globalAlpha=1;
  }
  events(important) {
    const {c,f,z,live}=this;
    between(this.game.hits,f-11,f,([time,,uid,x,y,damage])=>{
      const p=this.point(x,y);
      if (!this.visible(p,40)) return;
      const t=(f-time)/12, unit=live.get(uid);
      c.globalAlpha=1-t;
      const r=(unit?.r||3)+3+t*clamp(z*16,3,16);
      circle(c,p.x,p.y,r,null,'#ffe1af',1.5);
      if (!important.length && z>.78 && damage>0 && this.opts.labels) {
        c.font='600 11px '+mono; c.textAlign='center'; c.textBaseline='bottom';
        c.fillStyle='#ffe1af';
        c.fillText('−'+Number(damage.toFixed(1)),p.x,p.y-r-4-t*10);
      }
    });
    between(this.game.deaths,f-31,f,([time,uid,x,y,,,side])=>{
      const p=this.point(x,y);
      if (!this.visible(p,35)) return;
      const t=(f-time)/32, r=clamp(z*9,3,12);
      const ink=color(side);
      c.globalAlpha=Math.min(1,1.5-t*1.5);
      circle(c,p.x,p.y,r,INK,ink,1);
      line(c,p.x-r*.45,p.y-r*.45,p.x+r*.45,p.y+r*.45,ink,1.8);
      line(c,p.x+r*.45,p.y-r*.45,p.x-r*.45,p.y+r*.45,ink,1.8);
      if (time===f && live.has(uid)) live.get(uid).dead=true;
    });
    c.globalAlpha=1;
  }
  decision(pick,important) {
    const {c,f,z,opts:{zh,labels,mode}}=this;
    const shooter=important.find(p=>p.role==='actor');
    const old=important.find(p=>p.role==='old'), next=important.find(p=>p.role==='new');
    const delta=f-pick.frame;
    const bump=delta<10 ? (1-delta/10)*5 : 0;
    for (const p of important) {
      const {x,y,r,ink,role}=p;
      if (!this.visible(p,70)) continue;
      const glow=c.createRadialGradient(x,y,0,x,y,r*2.6);
      glow.addColorStop(0,ink+'58'); glow.addColorStop(1,ink+'00');
      circle(c,x,y,r*2.6,glow);
      if (role==='old') c.setLineDash([4,4]);
      circle(c,x,y,r+4+bump,null,ink,1.8);
      c.setLineDash([]);
      if (r>5 && !p.dead) glyph(c,p,true);
      else if (!p.dead) circle(c,x,y,r,color(p.side),INK,1);
    }
    const arrowPoints=[];
    if (shooter && !shooter.dead) {
      const bend=clamp(z*23,10,36);
      if (old && !old.dead) arrow(c,shooter,old,OLD,2.2,-bend,true,10);
      if (next && !next.dead) arrow(c,shooter,next,NEW,2.8,bend,false,11);
      // Also reserve the bends, not just the three end points. A label can
      // otherwise cover a second arrow when the targets are close together.
      if (labels) for (const p of [old,next]) {
        if (!p || p.dead) continue;
        const d=distance(shooter,p);
        if (d<6) continue;
        const amount=Math.min(bend,d*.38)*(p===old ? -1 : 1);
        for (let i=1;i<16;i++) {
          const t=i/16, s=2*t*(1-t)*amount/d;
          arrowPoints.push({
            x:mix(shooter.x,p.x,t)-(p.y-shooter.y)*s,
            y:mix(shooter.y,p.y,t)+(p.x-shooter.x)*s
          });
        }
      }
    }
    // Positions and active flags come from the snapshot only; a shot line does
    // not claim to reconstruct a projectile's unobserved flight in other frames.
    if (delta===0 && z>.31) for (const b of pick.bullets||[]) {
      if (b.x<0 || b.y<0) continue;
      const p=this.point(b.x,b.y);
      if (b.active) {
        if (b.tx>=0 && b.ty>=0) {
          const to=this.point(b.tx,b.ty);
          c.setLineDash([2,5]); line(c,p.x,p.y,to.x,to.y,NEW+'ba',1); c.setLineDash([]);
        }
        circle(c,p.x,p.y,3.5,NEW,INK,1.3);
      } else {
        circle(c,p.x,p.y,4,INK,OLD,1.2);
        line(c,p.x-2.8,p.y+2.8,p.x+2.8,p.y-2.8,OLD,1.2);
      }
    }
    if (!labels) return;
    const moments=[
      [pick.frame,zh?'决策':'Decision'],
      [pick.packet,zh?'下令':'Order'],
      [pick.shot,zh?'开火':'Shot'],
      [pick.hit,zh?'命中':'Hit'],
      [pick.death,zh?'目标阵亡':'Target lost']
    ].filter(([time])=>time!=null && time>=pick.frame && time<=f && time>=f-12);
    const taken=[];
    if (moments.length && mode!=='old') {
      const time=moments.at(-1)[0];
      const title=moments.filter(m=>m[0]===time).map(m=>m[1]).join(' · ');
      const text=title+'   F'+time;
      c.font='600 11px '+ui;
      const w=c.measureText(text).width+20;
      box(c,10,10,w,24,5); c.fillStyle='#101817ed'; c.fill();
      c.strokeStyle=NEW+'51'; c.lineWidth=1; c.stroke();
      c.textBaseline='middle'; c.textAlign='left'; c.fillStyle=NEW; c.fillText(text,20,22);
      taken.push({x:10,y:10,w,h:24});
    }
    if (z<.20 && mode==='both') return;
    const change=pick.kind==='change';
    const words={
      actor:zh?'射手':'Shooter',
      new:pick.action==='keep' ? (zh?'保持':'Kept') : (zh?'实际':'Actual'),
      old:change ? (zh?'原规则':'Rule') : (zh?'旧规则':'Old rule')
    };
    for (const p of [next,old,shooter]) {
      if (!p || !this.visible(p,0)) continue;
      const id=p.ref.id!=null ? '#'+p.ref.id : (names[p.type]?.[zh?0:1]||'');
      this.caption(p,words[p.role]+' '+id,important,taken,arrowPoints);
    }
  }
  caption(p,title,important,taken,arrowPoints) {
    const {c,w,h,opts:{zh}}=this;
    const small=w<450 || h<320;
    const info=p.dead ? (zh?'阵亡':'Lost') : (zh?'血 ':'HP ')+p.hp+(zh?'  盾 ':'  SH ')+p.sh;
    c.font='600 '+(small ? 11 : 12)+'px '+ui;
    const titleWidth=c.measureText(title).width;
    c.font='500 '+(small ? 10 : 11)+'px '+mono;
    const width=Math.ceil(Math.max(titleWidth,c.measureText(info).width))+16;
    const height=small ? 35 : 39;
    // Pack labels around the selected units, allowing edge flips on small screens.
    let best=null;
    const others=important.filter(q=>q!==p);
    const dx=others.reduce((sum,q)=>sum+p.x-q.x,0);
    const dy=others.reduce((sum,q)=>sum+p.y-q.y,0);
    for (const gap of [p.r+18,p.r+52,p.r+95]) for (let a=0;a<16;a++) {
      const ux=Math.cos(a*TAU/16), uy=Math.sin(a*TAU/16);
      const px=p.x+ux*(gap+width/2)-width/2, py=p.y+uy*(gap+height/2)-height/2;
      const x=clamp(px,6,Math.max(6,w-width-6)), y=clamp(py,6,Math.max(6,h-height-6));
      let cost=Math.hypot(px-x,py-y)+gap*.7-(ux*dx+uy*dy)/Math.max(1,Math.hypot(dx,dy))*18;
      for (const b of taken) if (x+width+4>b.x && y+height+4>b.y && x<b.x+b.w+4 && y<b.y+b.h+4) cost+=5000;
      for (const point of arrowPoints) if (point.x>x-6 && point.x<x+width+6 && point.y>y-6 && point.y<y+height+6) cost+=180;
      for (const q of important) {
        const d=Math.hypot(q.x-clamp(q.x,x,x+width),q.y-clamp(q.y,y,y+height));
        if (d<q.r+12) cost+=1000+(q.r+12-d)*8;
      }
      if (!best || cost<best.cost) best={x,y,cost};
    }
    const x=Math.round(best.x), y=Math.round(best.y);
    const tx=clamp(p.x,x+6,x+width-6), ty=clamp(p.y,y+5,y+height-5);
    const t=Math.min(1,(p.r+6)/Math.max(1,Math.hypot(tx-p.x,ty-p.y)));
    line(c,mix(p.x,tx,t),mix(p.y,ty,t),tx,ty,p.ink+'ca',1);
    box(c,x,y,width,height,5); c.fillStyle='#0d1616f5'; c.fill();
    c.strokeStyle=p.ink+'a1'; c.lineWidth=1; c.stroke();
    c.textAlign='left'; c.textBaseline='middle';
    c.font='600 '+(small ? 11 : 12)+'px '+ui; c.fillStyle=p.ink;
    c.fillText(title,x+8,y+height*.31);
    c.font='500 '+(small ? 10 : 11)+'px '+mono; c.fillStyle=PAPER;
    c.fillText(info,x+8,y+height*.72);
    taken.push({x,y,w:width,h:height});
  }
  overview(important) {
    const {c,z,mw,mh,w,h,ox,oy,relief,opts:{view,labels}}=this;
    if (!labels || view==='map' || w<530 || h<285 || z<this.fit*1.5 || !relief) return;
    const k=clamp(Math.min(w*.14,h*.235),70,135)/Math.max(mw,mh);
    const rw=mw*k,rh=mh*k,x=w-rw-13,y=h-rh-13;
    if (important.some(p=>p.x>x-136 && p.y>y-65)) return;
    c.save();
    c.translate(x,y);
    c.fillStyle='#0a1110dc'; c.fillRect(-4,-4,rw+8,rh+8);
    c.drawImage(relief,0,0,rw,rh);
    c.beginPath(); c.rect(0,0,rw,rh); c.clip();
    for (const p of this.live.values()) {
      if (p.type===64 || p.type===85) continue;
      c.fillStyle=color(p.side);
      c.fillRect((p.x-ox)/z*k-1,(p.y-oy)/z*k-1,2,2);
    }
    const x0=-ox/z*k,y0=-oy/z*k;
    c.strokeStyle=PAPER; c.lineWidth=1;
    c.strokeRect(x0,y0,w/z*k,h/z*k);
    c.restore();
  }
}
