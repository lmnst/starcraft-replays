'use strict';

const $ = id => document.getElementById(id);
const SEC_PER_FRAME = 0.042;
const DIR_DX = [1, 0.7071, 0, -0.7071, -1, -0.7071, 0, 0.7071];
const DIR_DY = [0, 0.7071, 1, 0.7071, 0, -0.7071, -1, -0.7071];
const DIR_ZH_8 = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'];

function compassDir(dx, dy) {
  if (Math.hypot(dx, dy) < 8) return '原地';
  const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  return DIR_ZH_8[(oct + 8) % 8];
}

function clampArrowToBox(x1, y1, x2, y2, left, top, right, bottom) {
  const pad = 14;
  const l = left + pad, t = top + pad, r = right - pad, b = bottom - pad;
  if (x1 < l || x1 > r || y1 < t || y1 > b) return [x2, y2, false];
  const dx = x2 - x1, dy = y2 - y1;
  let k = 1;
  if (dx > 0) k = Math.min(k, (r - x1) / dx);
  else if (dx < 0) k = Math.min(k, (l - x1) / dx);
  if (dy > 0) k = Math.min(k, (b - y1) / dy);
  else if (dy < 0) k = Math.min(k, (t - y1) / dy);
  k = Math.max(0, Math.min(1, k));
  return [x1 + dx * k, y1 + dy * k, k < 0.999];
}

const UNIT_ZH = {
  60: '海盗船', 61: '隐刀', 63: '红球', 64: '探机', 65: '狂热者',
  66: '龙骑士', 67: '电兵', 68: '白球', 69: '运输机', 70: '侦察机',
  71: '仲裁者', 72: '航母', 83: '金甲虫', 84: 'OB',
  154: '基地', 155: 'VR', 156: '水晶', 157: '气矿', 159: 'VO',
  160: '兵营', 162: '炮台', 163: 'VC', 164: 'BY', 165: 'VT',
  166: 'BF', 167: 'VS', 171: 'VB', 172: '电池',
};
const BLDG_SHORT = {
  154: 'NX', 155: 'VR', 156: 'P', 157: 'GAS', 159: 'VO',
  160: 'BG', 162: 'CN', 163: 'VC', 164: 'BY', 165: 'VT',
  166: 'BF', 167: 'VS', 171: 'VB', 172: 'SB',
};
const KIND_LABEL = {
  0: '待机', 1: '走位/跟进', 2: '攻击单位', 3: 'A地板',
  4: 'Hold', 5: 'Stop', 6: '巡逻', 7: '技能/其他',
};
const CTRL_LABEL = {
  0: 'C++ 代码', 1: 'NN / Pluto 主力', 2: 'Pluto 辅助', 3: '敌方 / 其他',
};

const app = {
  health: { has_openbw: false },
  manifest: null,
  bundle: null,
  mode: 'openbw',       // 'openbw' | 'tactical'
  ownerFilter: 'both',  // 'both' | '0' | '1'
  fowMode: 'all',       // 'all' | '0' | '1'
  frame: 0,
  playing: false,
  speed: 1,
  lastTs: 0,
  pendingSeek: null,
  pendingCam: null,
  fowApplied: null,
  selectedUid: null,
  hoverUid: null,
  // 2D Tactical camera (world px -> screen px: sx = (wx - cx)*zoom + w/2)
  cam: { cx: 1500, cy: 1500, zoom: 0.25, dragging: false, lastX: 0, lastY: 0, moved: false },
  terrainCanvas: null,
  // Cached options
  opts: {
    ctrl: true, trails: true, move: true, attack: true,
    group: true, flag: true, radius: true, deaths: true,
    probes: false, hp: true, trailLen: 48, flagHorizon: 2,
  },
  // Precomputed building index for attack-target coordinate lookup
  bldgByUid: new Map(),
  // Scrubbing timeline
  tlDragging: false,
  lastHudFrameIdx: -1,
};

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtClock(frame) {
  const sec = Math.max(0, Math.floor(frame * SEC_PER_FRAME));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function showError(msg) {
  const b = $('error-banner');
  b.textContent = msg;
  b.hidden = !msg;
}

function lowerBound(arr, target, getter) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (getter(arr[mid]) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nearestFrameIdx(frame) {
  const fs = app.bundle.frames;
  if (!fs.length) return 0;
  let i = lowerBound(fs, frame, x => x);
  if (i >= fs.length) return fs.length - 1;
  if (i > 0 && Math.abs(fs[i - 1] - frame) <= Math.abs(fs[i] - frame)) return i - 1;
  return i;
}

function ownerAllowed(ow) {
  return app.ownerFilter === 'both' || Number(app.ownerFilter) === ow;
}

function playerColor(ow) {
  const p = app.bundle?.meta?.players?.find(x => x.owner === ow);
  return p ? p.color : (ow === 0 ? '#38bdf8' : '#fb7185');
}

function unitName(tid) {
  return UNIT_ZH[tid] || app.bundle?.unit_names?.[String(tid)] || `Unit#${tid}`;
}

function parseFrameUnits(fIdx) {
  const arr = app.bundle.units_by_frame[fIdx] || [];
  const stride = app.bundle.meta.unit_stride || 18;
  const list = [];
  const byUid = new Map();
  for (let i = 0; i + stride <= arr.length; i += stride) {
    const u = {
      uid: arr[i],
      owner: arr[i + 1],
      tid: arr[i + 2],
      x: arr[i + 3],
      y: arr[i + 4],
      hp: arr[i + 5],
      maxHp: arr[i + 6],
      sh: arr[i + 7],
      maxSh: arr[i + 8],
      cd: arr[i + 9],
      gh: arr[i + 10],
      ctrl: arr[i + 11],
      kind: arr[i + 12],
      tx: arr[i + 13],
      ty: arr[i + 14],
      tuid: arr[i + 15],
      isExp: arr[i + 16],
      pmask: arr[i + 17],
    };
    list.push(u);
    byUid.set(u.uid, u);
  }
  return { list, byUid };
}

// ---------- OpenBW iframe bridge ----------
function getBwWin() {
  try {
    const w = $('bw-frame').contentWindow;
    if (w && w.main_has_been_called && typeof w._replay_get_value === 'function' && w._replay_get_value(4) > 0) {
      return w;
    }
  } catch {}
  return null;
}

function applyBwFow(w) {
  if (!w || typeof w._fog_of_war_set_value !== 'function' || !Array.isArray(w.players)) return false;
  if (app.fowMode === 'all') {
    w._fog_of_war_set_value(0);
    for (const p of w.players) w._fog_of_war_player_set_value(p, 1);
  } else {
    const targetOwner = Number(app.fowMode);
    const targetPlayer = app.bundle.meta.players.find(x => x.owner === targetOwner);
    const targetNick = targetPlayer ? targetPlayer.name : '';
    w._fog_of_war_set_value(1);
    for (const p of w.players) {
      const nick = typeof w.UTF8ToString === 'function' ? w.UTF8ToString(w._player_get_value(p, w.C_NICK)) : '';
      w._fog_of_war_player_set_value(p, nick === targetNick ? 1 : 0);
    }
  }
  if (typeof w.update_fow_button === 'function') w.update_fow_button();
  if (typeof w.update_player_vision_buttons === 'function') w.update_player_vision_buttons();
  if (typeof w.request_static_repaint_if_needed === 'function') w.request_static_repaint_if_needed();
  return true;
}

function setBwSpeed(w, spd) {
  if (!w) return;
  // OpenBW accepts integer speed >= 1 (use 1 for 0.5x fallback)
  const s = Math.max(1, Math.round(spd));
  w._replay_set_value(0, s);
  if (typeof w.update_speed === 'function') w.update_speed(s);
}

function setBwPlaying(w, on) {
  if (!w) return;
  w._replay_set_value(1, on ? 0 : 1);
  if (typeof w.sync_viewer_runtime_state === 'function') w.sync_viewer_runtime_state();
  if (on && typeof w.hold_viewer_main_loop_awake === 'function') w.hold_viewer_main_loop_awake(2000);
  if (on && typeof w.resume_viewer_main_loop === 'function') w.resume_viewer_main_loop();
}

function panBwCamera(wx, wy) {
  const w = getBwWin();
  if (!w) {
    app.pendingCam = { wx, wy };
    return;
  }
  if (typeof w._ui_set_screen_center_manual === 'function') {
    w._ui_set_screen_center_manual(Math.round(wx), Math.round(wy));
  } else if (typeof w._ui_set_screen_center === 'function') {
    w._ui_set_screen_center(Math.round(wx), Math.round(wy));
  }
  if (typeof w.request_static_repaint_if_needed === 'function') {
    w.request_static_repaint_if_needed();
  }
}

function seekTo(frame, camTarget = null) {
  if (!app.bundle) return;
  const maxF = app.bundle.meta.end_frame;
  const f = Math.max(0, Math.min(maxF, Math.round(frame)));
  app.frame = f;
  $('frame-slider').value = f;
  if (app.mode === 'openbw') {
    app.pendingSeek = f;
    if (camTarget) app.pendingCam = camTarget;
  } else if (camTarget) {
    app.cam.cx = camTarget.wx;
    app.cam.cy = camTarget.wy;
    if (app.cam.zoom < 0.45) app.cam.zoom = 0.6;
  }
  updateHud(true);
}

// ---------- Offscreen 2D Terrain Builder ----------
function buildTerrainCanvas(bundle) {
  const tw = bundle.meta.map_tile_w;
  const th = bundle.meta.map_tile_h;
  const grid = bundle.terrain;
  const c = document.createElement('canvas');
  c.width = tw * 4;
  c.height = th * 4;
  const ctx = c.getContext('2d');
  const heightColors = [
    [22, 31, 45],   // 0: low ground
    [35, 51, 72],   // 1: mid / ramp
    [51, 74, 102],  // 2: high ground
    [68, 97, 130],  // 3: very high
  ];
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const v = grid[y * tw + x] || 0;
      const wb = v & 7;         // 0..4 walkability
      const gh = (v >> 3) & 3;  // 0..3 height
      if (wb === 0) {
        ctx.fillStyle = '#090d14';
      } else {
        const [r, g, b] = heightColors[gh];
        const shade = 0.62 + 0.38 * (wb / 4);
        ctx.fillStyle = `rgb(${Math.round(r * shade)},${Math.round(g * shade)},${Math.round(b * shade)})`;
      }
      ctx.fillRect(x * 4, y * 4, 4, 4);
      // Subtle contour edge where height rises
      if (wb > 0 && y > 0 && x > 0) {
        const ghUp = ((grid[(y - 1) * tw + x] || 0) >> 3) & 3;
        const ghLeft = ((grid[y * tw + (x - 1)] || 0) >> 3) & 3;
        if (gh !== ghUp || gh !== ghLeft) {
          ctx.fillStyle = 'rgba(148, 185, 224, 0.22)';
          ctx.fillRect(x * 4, y * 4, 4, 1);
        }
      }
    }
  }
  return c;
}

function resetTacticalCamera() {
  if (!app.bundle) return;
  const canvas = $('tac-canvas');
  const rect = canvas.getBoundingClientRect();
  const mw = app.bundle.meta.map_px_w;
  const mh = app.bundle.meta.map_px_h;
  const z = Math.min((rect.width - 40) / mw, (rect.height - 40) / mh);
  app.cam.cx = mw / 2;
  app.cam.cy = mh / 2;
  app.cam.zoom = Math.max(0.08, Math.min(2.0, z || 0.2));
}

// ---------- Shared Tactical Overlay Drawing ----------
function drawArrow(ctx, x1, y1, x2, y2, headLen) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 3) return;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  const ang = Math.atan2(dy, dx);
  const hl = Math.min(headLen, len * 0.45);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - hl * Math.cos(ang - 0.48), y2 - hl * Math.sin(ang - 0.48));
  ctx.lineTo(x2 - hl * Math.cos(ang + 0.48), y2 - hl * Math.sin(ang + 0.48));
  ctx.closePath();
  ctx.fill();
}

function drawFlagIcon(ctx, sx, sy, color, label, faded) {
  ctx.save();
  ctx.globalAlpha = faded ? 0.35 : 0.95;
  // Ground ring
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(sx, sy, 9, 0, Math.PI * 2);
  ctx.stroke();
  // Pole + pennant
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(sx, sy - 22);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(sx, sy - 22);
  ctx.lineTo(sx + 15, sy - 16);
  ctx.lineTo(sx, sy - 10);
  ctx.closePath();
  ctx.fill();
  if (label) {
    ctx.font = 'bold 10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#07111a';
    const w = ctx.measureText(label).width + 6;
    ctx.fillRect(sx - w / 2, sy + 11, w, 13);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(label, sx, sy + 21);
  }
  ctx.restore();
}

function drawTacticalLayers(ctx, fIdx, projX, projY, scale, is2D, clipBox = null) {
  const b = app.bundle;
  const curFrame = b.frames[fIdx] || 0;
  const { list: curUnits, byUid } = parseFrameUnits(fIdx);
  const opts = app.opts;

  const targetPosOf = u => {
    if (u.tuid >= 0) {
      const tu = byUid.get(u.tuid);
      if (tu) return [tu.x, tu.y];
      const tb = app.bldgByUid.get(u.tuid);
      if (tb) return [tb[3], tb[4]];
    }
    if (u.tx >= 0 && u.ty >= 0) return [u.tx, u.ty];
    return null;
  };

  // 1. 448px Takeover radius ring (when replay has legacy radius_448 metadata)
  if (opts.radius && b.meta.takeover_radius_px) {
    const rad = b.meta.takeover_radius_px * scale;
    const infOwner = b.meta.infer_448_owner;
    if (ownerAllowed(infOwner)) {
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.18)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1.2;
      // Draw around active NN units (limit clutter if huge army by sampling centroid/clusters)
      let drawn = 0;
      for (const u of curUnits) {
        if (u.owner === infOwner && u.ctrl === 1 && drawn < 12) {
          ctx.beginPath();
          ctx.arc(projX(u.x), projY(u.y), rad, 0, Math.PI * 2);
          ctx.stroke();
          drawn++;
        }
      }
      ctx.restore();
    }
  }

  // 2. Movement trails (color tracks ctrl changes — immediately reveals NN <-> Code handoffs!)
  if (opts.trails && opts.trailLen > 0) {
    const stride = b.meta.stride || 6;
    const stepsBack = Math.max(1, Math.round(opts.trailLen / stride));
    const startIdx = Math.max(0, fIdx - stepsBack);
    const tracks = new Map(); // uid -> [{x,y,ctrl}]
    for (let k = startIdx; k <= fIdx; k++) {
      const arr = b.units_by_frame[k] || [];
      const us = b.meta.unit_stride || 18;
      for (let i = 0; i + us <= arr.length; i += us) {
        const ow = arr[i + 1];
        if (!ownerAllowed(ow)) continue;
        const tid = arr[i + 2];
        if (tid === 64) continue; // skip targeted Probes
        const uid = arr[i];
        let tr = tracks.get(uid);
        if (!tr) { tr = []; tracks.set(uid, tr); }
        tr.push([arr[i + 3], arr[i + 4], arr[i + 11], ow]);
      }
    }
    ctx.save();
    ctx.lineCap = 'round';
    for (const tr of tracks.values()) {
      if (tr.length < 2) continue;
      for (let i = 1; i < tr.length; i++) {
        const [x0, y0] = tr[i - 1];
        const [x1, y1, c1, ow1] = tr[i];
        if (x0 === x1 && y0 === y1) continue;
        const alpha = (i / tr.length) * (is2D ? 0.65 : 0.72);
        if (c1 === 1) ctx.strokeStyle = ow1 === 0 ? `rgba(34,211,238,${alpha})` : `rgba(52,211,153,${alpha})`;
        else if (c1 === 2) ctx.strokeStyle = `rgba(167,139,250,${alpha})`;
        else if (c1 === 0) ctx.strokeStyle = `rgba(245,158,11,${alpha})`;
        else ctx.strokeStyle = `rgba(251,113,133,${alpha * 0.65})`;
        ctx.lineWidth = Math.max(1.2, Math.min(3.0, 2.2 * Math.sqrt(scale)));
        ctx.beginPath();
        ctx.moveTo(projX(x0), projY(y0));
        ctx.lineTo(projX(x1), projY(y1));
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. Hindsight / Runtime Flag ("小旗子")
  if (opts.flag && b.flags_by_frame && b.flags_by_frame[fIdx]) {
    const fRow = b.flags_by_frame[fIdx];
    const hIdx = opts.flagHorizon;
    const hFrames = (b.meta.hindsight_horizons || [48, 144, 240, 480])[hIdx] || 240;
    const hSec = Math.round(hFrames * SEC_PER_FRAME);
    b.meta.players.forEach((pl, oi) => {
      if (!ownerAllowed(pl.owner)) return;
      const fd = fRow[oi];
      if (!fd) return;
      const [cx, cy, spread, coords, isRuntime] = fd;
      const fx = coords[hIdx * 2];
      const fy = coords[hIdx * 2 + 1];
      if (fx < 0 || fy < 0) return;
      const faded = !isRuntime && spread > 1500;
      const col = pl.owner === 0 ? '#34d399' : '#f472b6';
      const scx = projX(cx), scy = projY(cy);
      const sfx = projX(fx), sfy = projY(fy);
      ctx.save();
      ctx.globalAlpha = faded ? 0.25 : 0.72;
      ctx.strokeStyle = col;
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(scx, scy);
      ctx.lineTo(sfx, sfy);
      ctx.stroke();
      // Army centroid crosshair
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(scx, scy, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      const lbl = isRuntime
        ? `P${pl.owner} 实测旗`
        : `P${pl.owner} +${hSec}s${faded ? ' (分散)' : ''}`;
      drawFlagIcon(ctx, sfx, sfy, col, lbl, faded);
    });
  }

  // 4. Move / Attack-Move intent arrows
  if (opts.move) {
    ctx.save();
    for (const u of curUnits) {
      if (!ownerAllowed(u.owner) || u.tid === 64) continue;
      if (u.kind !== 1 && u.kind !== 3 && u.kind !== 6) continue;
      if (u.tx < 0 || u.ty < 0) continue;
      const dx = u.tx - u.x;
      const dy = u.ty - u.y;
      const d = Math.hypot(dx, dy);
      if (d < 10) continue;
      // Cap arrow length in world px so long cross-map moves stay clean & readable
      const maxLen = u.isExp ? 170 : 105;
      const k = d > maxLen ? (maxLen / d) : 1;
      const sx1 = projX(u.x), sy1 = projY(u.y);
      const sx2 = projX(u.x + dx * k), sy2 = projY(u.y + dy * k);
      if (u.kind === 1) {
        const col = u.isExp ? 'rgba(56, 189, 248, 0.92)' : 'rgba(56, 189, 248, 0.45)';
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.setLineDash([]);
      } else if (u.kind === 3) {
        const col = u.isExp ? 'rgba(245, 158, 11, 0.92)' : 'rgba(245, 158, 11, 0.48)';
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.setLineDash([4, 3]);
      } else {
        const col = 'rgba(167, 139, 250, 0.72)';
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.setLineDash([2, 3]);
      }
      ctx.lineWidth = u.isExp ? 2.0 : 1.25;
      drawArrow(ctx, sx1, sy1, sx2, sy2, u.isExp ? 7 : 5);
    }
    ctx.restore();
  }

  // 5. Focus-fire Attack lines + multi-attacker target badge (×N)
  if (opts.attack) {
    const focusCounts = new Map(); // key -> {wx, wy, count, owner}
    ctx.save();
    for (const u of curUnits) {
      if (!ownerAllowed(u.owner) || u.kind !== 2) continue;
      const tp = targetPosOf(u);
      if (!tp) continue;
      const [twx, twy] = tp;
      const sx1 = projX(u.x), sy1 = projY(u.y);
      const sx2 = projX(twx), sy2 = projY(twy);
      const isSelfAtk = u.tuid >= 0 && byUid.get(u.tuid)?.owner === u.owner;
      const col = isSelfAtk
        ? 'rgba(56, 189, 248, 0.75)'
        : (u.isExp ? 'rgba(244, 63, 94, 0.95)' : 'rgba(244, 63, 94, 0.48)');
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = u.isExp ? 2.1 : 1.2;
      ctx.setLineDash(u.isExp ? [] : [4, 3]);
      drawArrow(ctx, sx1, sy1, sx2, sy2, u.isExp ? 7 : 5);

      if (!isSelfAtk && u.tuid >= 0) {
        const key = `${u.owner}:${u.tuid}`;
        const fc = focusCounts.get(key) || { wx: twx, wy: twy, count: 0 };
        fc.count++;
        focusCounts.set(key, fc);
      }
    }
    ctx.setLineDash([]);
    for (const fc of focusCounts.values()) {
      if (fc.count < 2) continue;
      const sx = projX(fc.wx), sy = projY(fc.wy);
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.92)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(10, 18 * scale), 0, Math.PI * 2);
      ctx.stroke();
      const txt = `×${fc.count}`;
      ctx.font = 'bold 10px ui-monospace, Consolas, monospace';
      const w = ctx.measureText(txt).width + 6;
      ctx.fillStyle = '#e11d48';
      ctx.fillRect(sx - w / 2, sy - Math.max(18, 26 * scale) - 10, w, 13);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(txt, sx, sy - Math.max(18, 26 * scale));
    }
    ctx.restore();
  }

  // 6. Pluto v2 Group Command pulse (highlight all members of recent command in window [df, df+18])
  const hasRecordedNnOrders = Array.isArray(b.nn_orders);
  if (opts.group && b.group_cmds.length) {
    const gcs = b.group_cmds;
    const lo = lowerBound(gcs, curFrame - 18, g => g[0]);
    ctx.save();
    for (let i = lo; i < gcs.length; i++) {
      const g = gcs[i];
      const [df, , ow, kind, tx, ty, tuid, cx, cy, members, quirk] = g;
      if (df > curFrame + 2) break;
      if (!ownerAllowed(ow)) continue;
      // When exact recorded nn_orders exist (sidecar replays), suppress noisy 1-unit C++ bot command rings
      if (hasRecordedNnOrders && members.length < 2) continue;
      const age = Math.max(0, curFrame - df);
      const alpha = Math.max(0.12, 1 - age / 20);
      const rPulse = Math.max(11, 20 * scale) + age * 0.45;
      ctx.strokeStyle = quirk ? `rgba(56,189,248,${alpha})` : `rgba(253,224,71,${alpha})`;
      ctx.lineWidth = 2.2;
      for (const muid of members) {
        const mu = byUid.get(muid);
        if (!mu) continue;
        ctx.beginPath();
        ctx.arc(projX(mu.x), projY(mu.y), rPulse, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (members.length >= 2 && tx >= 0 && ty >= 0) {
        let gtx = tx, gty = ty;
        if (tuid >= 0 && byUid.has(tuid)) {
          gtx = byUid.get(tuid).x;
          gty = byUid.get(tuid).y;
        }
        ctx.fillStyle = ctx.strokeStyle;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 2.0;
        drawArrow(ctx, projX(cx), projY(cy), projX(gtx), projY(gty), 9);
        ctx.setLineDash([]);
        const tag = `GRP×${members.length} ${quirk ? 'self→mv' : (KIND_LABEL[kind] || '')}`;
        ctx.font = 'bold 10px ui-monospace, Consolas, monospace';
        const tw = ctx.measureText(tag).width + 6;
        const scx = projX(cx), scy = projY(cy);
        ctx.fillStyle = `rgba(11,16,23,${alpha * 0.9})`;
        ctx.fillRect(scx - tw / 2, scy - 24, tw, 14);
        ctx.fillStyle = quirk ? '#38bdf8' : '#fde047';
        ctx.textAlign = 'center';
        ctx.fillText(tag, scx, scy - 14);
      }
    }
    ctx.restore();
  }

  // 6b. Exact recorded sidecar NN group orders (42-frame bright gold directional callout)
  if (opts.group && hasRecordedNnOrders && b.nn_orders.length) {
    const ords = b.nn_orders;
    const lo = lowerBound(ords, curFrame - 42, o => o.frame);
    ctx.save();
    for (let i = lo; i < ords.length; i++) {
      const o = ords[i];
      if (o.frame > curFrame + 3) break;
      if (!ownerAllowed(o.owner)) continue;
      const age = Math.max(0, curFrame - o.frame);
      const alpha = Math.max(0.22, 1 - age / 46);
      const rejSet = new Set(o.rejected || []);
      const rPulse = Math.max(13, 22 * scale) + age * 0.35;
      for (const muid of (o.members || [])) {
        const mu = byUid.get(muid);
        if (!mu) continue;
        const isRej = rejSet.has(muid);
        ctx.strokeStyle = isRej ? `rgba(251,146,60,${alpha})` : `rgba(253,224,71,${alpha})`;
        ctx.lineWidth = 2.8;
        ctx.setLineDash(isRej ? [4, 3] : []);
        ctx.beginPath();
        ctx.arc(projX(mu.x), projY(mu.y), rPulse, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (o.tx >= 0 && o.ty >= 0) {
        let gtx = o.tx, gty = o.ty;
        if (o.tuid >= 0 && byUid.has(o.tuid)) {
          gtx = byUid.get(o.tuid).x;
          gty = byUid.get(o.tuid).y;
        }
        const sx1 = projX(o.cx), sy1 = projY(o.cy);
        let sx2 = projX(gtx), sy2 = projY(gty);
        let clipped = false;
        if (clipBox) {
          [sx2, sy2, clipped] = clampArrowToBox(sx1, sy1, sx2, sy2, clipBox[0], clipBox[1], clipBox[2], clipBox[3]);
        }
        const col = o.action === 2 ? `rgba(244,63,94,${alpha})` : (o.action === 3 ? `rgba(245,158,11,${alpha})` : `rgba(253,224,71,${alpha})`);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 3.0;
        drawArrow(ctx, sx1, sy1, sx2, sy2, 11);
        if (!clipped) {
          ctx.beginPath();
          ctx.arc(sx2, sy2, 7, 0, Math.PI * 2);
          ctx.stroke();
        }
        const dirTxt = compassDir(gtx - o.cx, gty - o.cy);
        const lbl = `NN ${KIND_LABEL[o.action] || '命令'} ${dirTxt} (${o.accepted}/${o.total}) · p=${o.prob.toFixed(2)}`;
        ctx.font = 'bold 11px ui-monospace, Consolas, monospace';
        const lw = ctx.measureText(lbl).width + 10;
        ctx.fillStyle = `rgba(7,11,16,${Math.min(0.95, alpha + 0.1)})`;
        ctx.fillRect(sx1 - lw / 2, sy1 - 30, lw, 16);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.strokeRect(sx1 - lw / 2, sy1 - 30, lw, 16);
        ctx.fillStyle = '#fde047';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, sx1, sy1 - 18);
      }
    }
    ctx.restore();
  }

  // 7. Per-unit body (2D mode) + Control Source Highlight Rings (Both modes!)
  const baseR = is2D ? Math.max(3.5, Math.min(14, 12 * scale)) : Math.max(9, Math.min(24, 16 * scale));
  for (const u of curUnits) {
    const sx = projX(u.x);
    const sy = projY(u.y);
    const r = u.tid === 64 ? baseR * 0.65 : (u.tid === 83 || u.tid === 68 ? baseR * 1.2 : baseR);
    const allowed = ownerAllowed(u.owner);

    // 8-dir terrain probe visualization (when toggled on, or on selected unit)
    if ((opts.probes && allowed && u.pmask) || u.uid === app.selectedUid) {
      const pr = Math.max(14, 48 * scale);
      ctx.save();
      for (let d = 0; d < 8; d++) {
        const px = sx + DIR_DX[d] * pr;
        const py = sy + DIR_DY[d] * pr;
        const blocked = (u.pmask & (1 << d)) !== 0;
        const higher = (u.pmask & (1 << (8 + d))) !== 0;
        if (blocked) {
          ctx.fillStyle = 'rgba(244, 63, 94, 0.85)';
          ctx.beginPath();
          ctx.arc(px, py, 2.8, 0, Math.PI * 2);
          ctx.fill();
        } else if (higher) {
          ctx.fillStyle = 'rgba(52, 211, 153, 0.9)';
          ctx.beginPath();
          ctx.arc(px, py, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    if (is2D) {
      // Solid team marker in Tactical 2D mode
      ctx.fillStyle = playerColor(u.owner);
      ctx.beginPath();
      if (u.tid === 66) {
        // Dragoon: rounded diamond/hexagon feel
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
      } else if (u.tid === 65) {
        // Zealot: circle slightly smaller
        ctx.arc(sx, sy, r * 0.82, 0, Math.PI * 2);
      } else if (u.tid === 84 || u.tid === 69) {
        // Flying OB / Shuttle: triangle
        ctx.moveTo(sx, sy - r);
        ctx.lineTo(sx + r * 0.9, sy + r * 0.8);
        ctx.lineTo(sx - r * 0.9, sy + r * 0.8);
        ctx.closePath();
      } else {
        ctx.rect(sx - r * 0.8, sy - r * 0.8, r * 1.6, r * 1.6);
      }
      ctx.fill();

      // Tiny letter when zoomed in
      if (r >= 7.5) {
        ctx.font = 'bold 9px ui-monospace, Consolas, monospace';
        ctx.fillStyle = '#07111a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const sym = u.tid === 66 ? 'D' : u.tid === 65 ? 'Z' : u.tid === 61 ? 'DT' : u.tid === 68 ? 'A' : u.tid === 83 ? 'R' : u.tid === 67 ? 'HT' : u.tid === 84 ? 'O' : u.tid === 69 ? 'S' : '';
        if (sym) ctx.fillText(sym, sx, sy + 0.5);
        ctx.textBaseline = 'alphabetic';
      }

      // HP + Shield bar
      if (opts.hp && r >= 4.5 && (u.maxHp + u.maxSh) > 0) {
        const bw = Math.max(12, r * 2.2);
        const bx = sx - bw / 2;
        const by = sy - r - 6;
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillRect(bx, by, bw, 4);
        if (u.maxSh > 0) {
          ctx.fillStyle = '#38bdf8';
          ctx.fillRect(bx, by, bw * Math.max(0, Math.min(1, u.sh / u.maxSh)), 2);
        }
        const hpFrac = Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp)));
        ctx.fillStyle = hpFrac > 0.5 ? '#22c55e' : (hpFrac > 0.25 ? '#eab308' : '#ef4444');
        ctx.fillRect(bx, by + 2, bw * hpFrac, 2);
      }
    }

    // Control source highlight ring
    if (opts.ctrl && allowed && u.tid !== 64) {
      ctx.save();
      if (u.ctrl === 1) {
        // NN / Pluto controlled core unit: bright cyan/emerald ring
        ctx.strokeStyle = u.owner === 0 ? '#22d3ee' : '#34d399';
        ctx.lineWidth = is2D ? 2.0 : 2.4;
        ctx.beginPath();
        ctx.arc(sx, sy, r + (is2D ? 2.5 : 1), 0, Math.PI * 2);
        ctx.stroke();
        if (!is2D) {
          ctx.fillStyle = u.owner === 0 ? 'rgba(34,211,238,0.12)' : 'rgba(52,211,153,0.12)';
          ctx.fill();
        }
      } else if (u.ctrl === 0) {
        // C++ Code controlled: amber square bracket frame
        const hs = r + (is2D ? 2.5 : 1);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = is2D ? 1.8 : 2.1;
        ctx.strokeRect(sx - hs, sy - hs, hs * 2, hs * 2);
      } else if (u.ctrl === 2) {
        // Pluto auxiliary combat unit: violet ring
        ctx.strokeStyle = '#a78bfa';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Hold / Stop marker
      if (u.kind === 4 || u.kind === 5) {
        ctx.setLineDash([]);
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
      }
      ctx.restore();
    }

    // Selected unit ring
    if (u.uid === app.selectedUid) {
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(sx, sy, r + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 8. Death resource-value popups
  if (opts.deaths && b.deaths.length) {
    const lo = lowerBound(b.deaths, curFrame - 36, d => d[0]);
    ctx.save();
    for (let i = lo; i < b.deaths.length; i++) {
      const [df, ow, , dx, dy, val] = b.deaths[i];
      if (df > curFrame) break;
      const age = curFrame - df;
      const alpha = Math.max(0, 1 - age / 36);
      const sx = projX(dx), sy = projY(dy) - age * 0.35;
      ctx.strokeStyle = `rgba(244,63,94,${alpha})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx - 5, sy - 5); ctx.lineTo(sx + 5, sy + 5);
      ctx.moveTo(sx + 5, sy - 5); ctx.lineTo(sx - 5, sy + 5);
      ctx.stroke();
      if (val >= 50) {
        ctx.font = 'bold 10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = ow === 0 ? `rgba(125,211,252,${alpha})` : `rgba(253,164,175,${alpha})`;
        ctx.textAlign = 'center';
        ctx.fillText(`-${val}`, sx, sy - 7);
      }
    }
    ctx.restore();
  }
}

// ---------- OpenBW Synchronized Overlay Render ----------
function renderOpenBwOverlay() {
  const canvas = $('overlay-canvas');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(rect.width * dpr));
  const ch = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!app.bundle || app.mode !== 'openbw') return;
  const w = getBwWin();
  if (!w || typeof w._ui_get_screen_pos !== 'function') return;
  const bwCanvas = w.Module?.canvas || w.document.getElementById('canvas');
  if (!bwCanvas || !bwCanvas.width || !bwCanvas.height) return;
  const bwArea = w.document.getElementById('canvas-area');
  const bwInner = w.document.getElementById('canvas-zoom-inner');

  const iframeRect = $('bw-frame').getBoundingClientRect();
  const bwRect = bwCanvas.getBoundingClientRect();
  const areaRect = bwArea ? bwArea.getBoundingClientRect() : bwRect;
  const clipL = (iframeRect.left + Math.max(areaRect.left, bwRect.left)) - rect.left;
  const clipT = (iframeRect.top + Math.max(areaRect.top, bwRect.top)) - rect.top;
  const clipR = (iframeRect.left + Math.min(areaRect.right, bwRect.right)) - rect.left;
  const clipB = (iframeRect.top + Math.min(areaRect.bottom, bwRect.bottom)) - rect.top;
  if (clipR <= clipL || clipB <= clipT) return;

  const ox = (iframeRect.left + bwRect.left) - rect.left;
  const oy = (iframeRect.top + bwRect.top) - rect.top;
  const baseW = (bwInner && bwInner.clientWidth) ? bwInner.clientWidth : bwCanvas.width;
  const baseH = (bwInner && bwInner.clientHeight) ? bwInner.clientHeight : bwCanvas.height;
  const sxScale = bwRect.width / baseW;
  const syScale = bwRect.height / baseH;
  const camX = w._ui_get_screen_pos(0);
  const camY = w._ui_get_screen_pos(1);

  const projX = wx => ox + (wx - camX) * sxScale;
  const projY = wy => oy + (wy - camY) * syScale;

  ctx.save();
  ctx.beginPath();
  ctx.rect(clipL, clipT, clipR - clipL, clipB - clipT);
  ctx.clip();
  const fIdx = nearestFrameIdx(app.frame);
  drawTacticalLayers(ctx, fIdx, projX, projY, (sxScale + syScale) * 0.5, false, [clipL, clipT, clipR, clipB]);
  ctx.restore();
}

// ---------- Pure 2D Tactical Canvas Render ----------
function renderTactical2D() {
  const canvas = $('tac-canvas');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(rect.width * dpr));
  const ch = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#060a10';
  ctx.fillRect(0, 0, rect.width, rect.height);

  if (!app.bundle) return;
  const { cx, cy, zoom } = app.cam;
  const projX = wx => (wx - cx) * zoom + rect.width / 2;
  const projY = wy => (wy - cy) * zoom + rect.height / 2;

  const mw = app.bundle.meta.map_px_w;
  const mh = app.bundle.meta.map_px_h;
  const x0 = projX(0), y0 = projY(0);

  if (app.terrainCanvas) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(app.terrainCanvas, x0, y0, mw * zoom, mh * zoom);
    ctx.imageSmoothingEnabled = true;
  }
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1;
  ctx.strokeRect(x0, y0, mw * zoom, mh * zoom);

  // Draw live buildings
  const curF = app.frame;
  for (const bl of app.bundle.buildings) {
    const [, ow, tid, bx, by, f0, f1, tw, th] = bl;
    if (curF < f0 || curF > f1 + 24) continue;
    const wPx = tw * 32 * zoom;
    const hPx = th * 32 * zoom;
    const sx = projX(bx) - wPx / 2;
    const sy = projY(by) - hPx / 2;
    ctx.fillStyle = ow === 0 ? 'rgba(56, 189, 248, 0.22)' : 'rgba(251, 113, 133, 0.22)';
    ctx.strokeStyle = ow === 0 ? 'rgba(56, 189, 248, 0.65)' : 'rgba(251, 113, 133, 0.65)';
    ctx.lineWidth = tid === 162 ? 1.8 : 1;
    ctx.fillRect(sx, sy, wPx, hPx);
    ctx.strokeRect(sx, sy, wPx, hPx);
    if (wPx >= 20) {
      const lbl = BLDG_SHORT[tid] || '';
      if (lbl) {
        ctx.font = '9px ui-monospace, Consolas, monospace';
        ctx.fillStyle = 'rgba(226,232,240,0.75)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, sx + wPx / 2, sy + hPx / 2);
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  const fIdx = nearestFrameIdx(curF);
  drawTacticalLayers(ctx, fIdx, projX, projY, zoom, true, [0, 0, rect.width, rect.height]);
}

// ---------- Dual Sparkline Timeline ----------
function renderTimeline() {
  const canvas = $('timeline-canvas');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(rect.width * dpr));
  const ch = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  if (!app.bundle) return;

  const endF = Math.max(1, app.bundle.meta.end_frame);
  const fx = f => (f / endF) * rect.width;

  // Skirmish engagement markers
  ctx.fillStyle = 'rgba(244, 63, 94, 0.16)';
  for (const sk of app.bundle.skirmishes) {
    const x = fx(sk.snapshot_frame);
    const w = Math.max(3, fx(sk.trigger_frame + 240) - x);
    ctx.fillRect(x, 0, w, rect.height);
  }

  // Army value curves
  const ac = app.bundle.army_val_curve || [];
  if (ac.length > 1) {
    let maxVal = 500;
    for (const row of ac) {
      if (row[1] > maxVal) maxVal = row[1];
      if (row[2] > maxVal) maxVal = row[2];
    }
    const drawCurve = (colIdx, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ac.forEach((row, i) => {
        const x = fx(row[0]);
        const y = rect.height - 4 - (row[colIdx] / maxVal) * (rect.height - 18);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };
    drawCurve(1, 'rgba(56, 189, 248, 0.85)');
    drawCurve(2, 'rgba(251, 113, 133, 0.85)');
  }

  // Optional Pluto win-prob curve (dashed gold line mapped [-1, 1] -> [bot, top])
  const p0Key = String(app.bundle.meta.players[0]?.owner ?? 0);
  const wc0 = app.bundle.win_curve?.[p0Key] || [];
  const pc = app.bundle.prob_curve || [];
  if (wc0.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.55)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    wc0.forEach(([fr, v], i) => {
      const x = fx(fr);
      const y = rect.height - 4 - ((v + 1) * 0.5) * (rect.height - 18);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  } else if (pc.length > 1) {
    // Recorded sidecar NN action probability curve mapped [0, 1] -> [bot, top]
    ctx.save();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.5)';
    ctx.setLineDash([2, 2]);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    pc.forEach(([fr, p], i) => {
      const x = fx(fr);
      const y = rect.height - 4 - Math.max(0, Math.min(1, p)) * (rect.height - 18);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Exact recorded NN order gold pin lines on timeline
  const nnOrds = app.bundle.nn_orders || [];
  if (nnOrds.length) {
    ctx.fillStyle = 'rgba(253, 224, 71, 0.9)';
    for (const o of nnOrds) {
      const x = fx(o.frame);
      ctx.fillRect(x - 1, 12, 2, rect.height - 12);
    }
  }

  // Playhead
  const px = fx(app.frame);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, rect.height);
  ctx.stroke();
}

// ---------- HUD & Sidebar Updates ----------
function updateHud(force = false) {
  if (!app.bundle) return;
  const maxF = app.bundle.meta.end_frame;
  const f = Math.round(app.frame);
  $('clock-text').textContent = `${fmtClock(f)} / ${fmtClock(maxF)} · F${f}`;
  $('frame-slider').value = f;
  $('btn-play').textContent = app.playing ? '⏸ 暂停' : '▶ 播放';

  const fIdx = nearestFrameIdx(f);
  if (!force && fIdx === app.lastHudFrameIdx) return;
  app.lastHudFrameIdx = fIdx;

  const { list: curUnits, byUid } = parseFrameUnits(fIdx);
  let nn = 0, code = 0, atk = 0, mv = 0, amv = 0, hld = 0;
  for (const u of curUnits) {
    if (!ownerAllowed(u.owner) || u.tid === 64) continue;
    if (u.ctrl === 1 || u.ctrl === 2) nn++;
    else if (u.ctrl === 0) code++;
    if (u.kind === 2) atk++;
    else if (u.kind === 1) mv++;
    else if (u.kind === 3) amv++;
    else if (u.kind === 4 || u.kind === 5) hld++;
  }
  $('kpi-nn').textContent = String(nn);
  $('kpi-code').textContent = String(code);
  $('kpi-mix').textContent = `${atk} / ${mv}`;
  $('kpi-amv').textContent = `${amv} / ${hld}`;

  // Show latest group command (prioritize exact recorded nn_orders when present)
  const nnOrds = app.bundle.nn_orders;
  const gcs = app.bundle.group_cmds;
  const gBox = $('live-cmd-box');
  let latestOrd = null;
  if (Array.isArray(nnOrds) && nnOrds.length) {
    let oi = lowerBound(nnOrds, f + 1, o => o.frame) - 1;
    while (oi >= 0 && f - nnOrds[oi].frame <= 180) {
      if (ownerAllowed(nnOrds[oi].owner)) { latestOrd = nnOrds[oi]; break; }
      oi--;
    }
  }
  let latest = null;
  if (!latestOrd && gcs.length) {
    let i = lowerBound(gcs, f + 1, g => g[0]) - 1;
    while (i >= 0 && f - gcs[i][0] <= 120) {
      if (ownerAllowed(gcs[i][2]) && (!Array.isArray(nnOrds) || gcs[i][9].length >= 2)) { latest = gcs[i]; break; }
      i--;
    }
  }
  if (latestOrd) {
    const dirTxt = latestOrd.tx >= 0 ? compassDir(latestOrd.tx - latestOrd.cx, latestOrd.ty - latestOrd.cy) : '';
    const kTxt = KIND_LABEL[latestOrd.action] || `A${latestOrd.action}`;
    const tgtTxt = latestOrd.tuid >= 0 ? `目标 #${latestOrd.tuid}` : `(${latestOrd.tx}, ${latestOrd.ty}) ${dirTxt}`;
    gBox.innerHTML = `<span class="tag-gold">NN实测 F${latestOrd.frame}</span> · <b>${escHtml(kTxt)}</b> (p=${latestOrd.prob.toFixed(2)})<br>选中 <b>${latestOrd.total}</b> (执行 ${latestOrd.accepted}) → ${escHtml(tgtTxt)}`;
  } else if (latest) {
    const [df, cf, ow, kind, tx, ty, tuid, , , members, quirk] = latest;
    const pName = app.bundle.meta.players.find(p => p.owner === ow)?.name || `P${ow}`;
    const kTxt = quirk ? '点己方→移动 (a=16)' : (KIND_LABEL[kind] || `K${kind}`);
    const tgtTxt = tuid >= 0 ? `目标 #${tuid}` : `(${tx}, ${ty})`;
    gBox.innerHTML = `<span class="tag-gold">F${df}→${cf}</span> · <b>${escHtml(pName)}</b> 组命令 <b>${escHtml(kTxt)}</b><br>组员 <b>${members.length}</b> 个单位 → ${escHtml(tgtTxt)}`;
  } else if (Array.isArray(nnOrds)) {
    gBox.textContent = nn > 0
      ? `Pluto v2_base 接管中（${nn} 个单位 · 无新组命令发出）`
      : '当前由 C++ 代码接管（未触发 NN 组命令）';
  } else {
    gBox.textContent = '近 5 秒无显式组命令（单位沿既有指令执行）';
  }

  // Timeline right caption (army value + win prob)
  const ac = app.bundle.army_val_curve || [];
  if (ac.length) {
    const ai = Math.max(0, lowerBound(ac, f, r => r[0]) - 1);
    const row = ac[Math.min(ac.length - 1, ai)];
    let txt = `P0 兵力 ${row[1]} · P1 兵力 ${row[2]}`;
    const p0Key = String(app.bundle.meta.players[0]?.owner ?? 0);
    const wc0 = app.bundle.win_curve?.[p0Key] || [];
    if (wc0.length) {
      const wi = Math.max(0, lowerBound(wc0, f, r => r[0]) - 1);
      const wv = wc0[Math.min(wc0.length - 1, wi)][1];
      txt += ` · P${p0Key}胜率估值 ${(wv >= 0 ? '+' : '')}${wv.toFixed(2)}`;
    }
    $('tl-right').textContent = txt;
  }

  // Highlight active NN order button
  const ordBtns = $('nn-ord-list').children;
  for (let i = 0; i < ordBtns.length; i++) {
    const ofr = +ordBtns[i].dataset.frame;
    if (ofr >= 0) ordBtns[i].classList.toggle('active', f >= ofr - 6 && f <= ofr + 48);
  }

  // Highlight active skirmish button
  const skBtns = $('sk-list').children;
  for (let i = 0; i < skBtns.length; i++) {
    const sf = +skBtns[i].dataset.sf;
    const tf = +skBtns[i].dataset.tf;
    skBtns[i].classList.toggle('active', f >= sf - 24 && f <= tf + 360);
  }

  // Selected unit inspector
  if (app.selectedUid != null) {
    const u = byUid.get(app.selectedUid);
    $('btn-clear-unit').hidden = false;
    if (u) {
      const blockedDirs = [];
      for (let d = 0; d < 8; d++) {
        if (u.pmask & (1 << d)) blockedDirs.push(['E','SE','S','SW','W','NW','N','NE'][d]);
      }
      $('unit-body').innerHTML = `<div class="unit-kv">
        <span>单位</span><span><b>${unitName(u.tid)}</b> (#${u.uid}) · P${u.owner}</span>
        <span>控制源</span><span><b>${CTRL_LABEL[u.ctrl] || u.ctrl}</b></span>
        <span>位置/高地</span><span>(${u.x}, ${u.y}) · 高度 ${u.gh}</span>
        <span>血 / 盾</span><span>${u.hp}/${u.maxHp} · 盾 ${u.sh}/${u.maxSh}</span>
        <span>武器冷却</span><span>${u.cd} 帧</span>
        <span>当前指令</span><span>${KIND_LABEL[u.kind] || u.kind}${u.isExp ? ' (显式)' : ' (持续)'}</span>
        <span>目标</span><span>${u.tuid >= 0 ? '#' + u.tuid + ' ' : ''}(${u.tx}, ${u.ty})</span>
        <span>64px 阻挡</span><span>${blockedDirs.length ? blockedDirs.join(',') : '全通'}</span>
      </div>`;
    } else {
      $('unit-body').textContent = `单位 #${app.selectedUid} 在当前帧 F${f} 未出生或已阵亡。`;
    }
  } else {
    $('btn-clear-unit').hidden = true;
  }
}

// ---------- Main Animation Loop ----------
function loop(ts) {
  requestAnimationFrame(loop);
  if (!app.bundle) return;
  const dt = app.lastTs ? Math.min(0.1, (ts - app.lastTs) / 1000) : 0;
  app.lastTs = ts;

  if (app.mode === 'openbw') {
    const w = getBwWin();
    $('openbw-hint').hidden = !!w;
    $('viewer-status').textContent = w ? 'OpenBW 已同步' : 'OpenBW 加载中…';
    if (w) {
      if (app.fowApplied !== app.fowMode) {
        if (applyBwFow(w)) {
          app.fowApplied = app.fowMode;
          setBwSpeed(w, app.speed);
        }
      }
      if (app.pendingSeek != null) {
        w.pendingRequestedReplayFrame = app.pendingSeek;
        if (typeof w.hold_viewer_main_loop_awake === 'function') w.hold_viewer_main_loop_awake(2000);
        if (typeof w.resume_viewer_main_loop === 'function') w.resume_viewer_main_loop();
        app.pendingSeek = null;
      } else if (w.pendingRequestedReplayFrame == null) {
        const bwF = w._replay_get_value(2);
        if (bwF >= 0) app.frame = Math.min(app.bundle.meta.end_frame, bwF);
      }
      if (app.pendingCam != null) {
        panBwCamera(app.pendingCam.wx, app.pendingCam.wy);
        app.pendingCam = null;
      }
      app.playing = !w._replay_get_value(1);
    }
    renderOpenBwOverlay();
  } else {
    $('viewer-status').textContent = `2D 缩放 ${(app.cam.zoom * 100).toFixed(0)}%`;
    if (app.playing) {
      app.frame += dt * (23.81 * app.speed);
      if (app.frame >= app.bundle.meta.end_frame) {
        app.frame = app.bundle.meta.end_frame;
        app.playing = false;
      }
    }
    renderTactical2D();
  }

  renderTimeline();
  updateHud(false);
}

// ---------- Mode & Match Loading ----------
function setRenderMode(mode) {
  const canOpenBw = !!(app.health.has_openbw && app.bundle?.meta?.replay_file);
  if (mode === 'openbw' && !canOpenBw) mode = 'tactical';
  app.mode = mode;

  for (const btn of $('render-mode').querySelectorAll('button')) {
    const m = btn.dataset.mode;
    btn.disabled = (m === 'openbw' && !canOpenBw);
    btn.setAttribute('aria-pressed', String(m === mode));
  }
  $('openbw-wrap').hidden = (mode !== 'openbw');
  $('tactical-wrap').hidden = (mode !== 'tactical');
  $('btn-fow').hidden = (mode !== 'openbw');
  $('btn-reset-cam').hidden = (mode !== 'tactical');

  if (mode === 'openbw' && canOpenBw) {
    const curSrc = $('bw-frame').dataset.loadedId;
    if (curSrc !== app.bundle.meta.id) {
      const v = new URL('../viewer/native.html', location.href);
      const rep = new URL('data/' + app.bundle.meta.replay_file, location.href);
      v.searchParams.set('rep', rep.href);
      const pageLang = new URLSearchParams(location.search).get('lang');
      v.searchParams.set('lang', pageLang === 'en' ? 'en' : 'zh');
      const p0 = app.bundle.meta.players[0];
      const p1 = app.bundle.meta.players[1];
      if (p0) {
        v.searchParams.set('nick1', p0.name);
        v.searchParams.set('name1', p0.bo ? `${p0.name} (${p0.bo})` : p0.name);
      }
      if (p1) {
        v.searchParams.set('nick2', p1.name);
        v.searchParams.set('name2', p1.bo ? `${p1.name} (${p1.bo})` : p1.name);
      }
      app.fowApplied = null;
      $('bw-frame').dataset.loadedId = app.bundle.meta.id;
      $('bw-frame').src = v.href;
    }
    if (app.frame > 0) app.pendingSeek = Math.round(app.frame);
  } else {
    const w = getBwWin();
    if (w) setBwPlaying(w, false);
    resetTacticalCamera();
  }
}

async function fetchVizBundle(entry) {
  const u = new URL('data/' + entry.viz_file, location.href);
  if (entry.viz_bytes) u.searchParams.set('v', String(entry.viz_bytes));
  const res = await fetch(u.href, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`无法加载 ${entry.viz_file}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // GitHub Pages / static file servers return raw gzip bytes for .viz.json.gz
  // without Content-Encoding: gzip. Auto-detect gzip magic (0x1f 0x8b).
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('当前浏览器不支持原生 Gzip 解压，请升级至 Chrome/Edge 80+、Firefox 113+ 或 Safari 16.4+。');
    }
    const ds = new DecompressionStream('gzip');
    const text = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).text();
    return JSON.parse(text);
  }
  return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

async function loadMatch(vizId, updateUrl = false) {
  const entry = app.manifest.items.find(x => x.id === vizId) || app.manifest.items[0];
  if (!entry) return;
  showError('');
  $('viewer-status').textContent = '载入轨迹数据…';

  if (updateUrl) {
    const url = new URL(location.href);
    url.searchParams.set('id', entry.id);
    history.replaceState(history.state, '', url);
  }

  const bundle = await fetchVizBundle(entry);
  app.bundle = bundle;
  app.frame = 0;
  app.playing = false;
  app.selectedUid = null;
  app.lastHudFrameIdx = -1;
  app.bldgByUid = new Map(bundle.buildings.map(bl => [bl[0], bl]));
  app.terrainCanvas = buildTerrainCanvas(bundle);

  $('match-select').value = entry.id;
  $('frame-slider').max = bundle.meta.end_frame;
  $('frame-slider').value = 0;

  // Provenance badge
  const pill = $('provenance-pill');
  const cs = bundle.meta.ctrl_source;
  if (cs === 'sidecar') {
    pill.className = 'provenance-pill exact';
    pill.textContent = '实测侧车日志 · 精确 NN vs Code';
  } else if (cs === 'all_pluto') {
    pill.className = 'provenance-pill pluto';
    pill.textContent = 'Pluto 全军接管 · v2 组命令 + 小旗子';
  } else if (cs === 'radius_448_inferred') {
    pill.className = 'provenance-pill inferred';
    pill.textContent = '448px 规则反推 · NN vs Code';
  } else {
    pill.className = 'provenance-pill';
    pill.textContent = '纯 .rep 指令流';
  }

  // Players header strip
  const ps = $('players-strip');
  ps.replaceChildren();
  bundle.meta.players.forEach((p, i) => {
    if (i > 0) {
      const vs = document.createElement('span');
      vs.className = 'muted';
      vs.textContent = 'vs';
      ps.append(vs);
    }
    const tag = document.createElement('span');
    tag.className = 'p-tag';
    tag.innerHTML = `<i class="p-dot" style="background:${escHtml(p.color)}"></i><b>${escHtml(p.name)}</b>`
      + (p.bo ? `<span class="p-bo">${escHtml(p.bo)}</span>` : '')
      + (p.result ? `<span class="p-res ${p.result}">${p.result === 'win' ? '胜' : '负'}</span>` : '');
    ps.append(tag);
  });
  const mapEl = document.createElement('span');
  mapEl.className = 'muted';
  mapEl.textContent = `· ${bundle.meta.map} · ${fmtClock(bundle.meta.end_frame)}`;
  ps.append(mapEl);

  const p0 = bundle.meta.players[0];
  const p1 = bundle.meta.players[1];
  $('btn-owner-0').dataset.owner = String(p0 ? p0.owner : 0);
  $('btn-owner-1').dataset.owner = String(p1 ? p1.owner : 1);
  $('btn-owner-0').textContent = p0 ? `P${p0.owner} ${p0.name}` : 'P0';
  $('btn-owner-1').textContent = p1 ? `P${p1.owner} ${p1.name}` : 'P1';

  // Match summary note + recorded NN orders list (sidecar replays)
  const noteBox = $('match-note-box');
  if (bundle.meta.note) {
    noteBox.textContent = bundle.meta.note;
    noteBox.hidden = false;
  } else {
    noteBox.hidden = true;
  }

  const ordPanel = $('nn-orders-panel');
  const ordList = $('nn-ord-list');
  ordList.replaceChildren();
  const hasOrdsField = Array.isArray(bundle.nn_orders);
  const nnOrders = bundle.nn_orders || [];
  $('btn-prev-ord').hidden = !nnOrders.length;
  $('btn-next-ord').hidden = !nnOrders.length;
  if (hasOrdsField) {
    ordPanel.hidden = false;
    $('nn-ord-count').textContent = `${nnOrders.length} 条`;
    if (!nnOrders.length) {
      const decs = bundle.meta.stats?.nn_decisions || 0;
      const firstTakeoverRow = (bundle.army_val_curve || []).find(r => (r[3] + r[4]) > 0);
      const msg = document.createElement('div');
      msg.className = 'muted';
      msg.style.fontSize = '11px';
      msg.textContent = `本局 NN 接管推理 ${decs.toLocaleString()} 次，未发出显式组命令（青环为接管单位）。`;
      ordList.append(msg);
      if (firstTakeoverRow) {
        const jBtn = document.createElement('button');
        jBtn.type = 'button';
        jBtn.className = 'sk-item ord-item';
        jBtn.dataset.frame = '-1';
        jBtn.innerHTML = `<span>跳至首次 NN 接管</span><span class="mono">${fmtClock(firstTakeoverRow[0])}</span>`;
        jBtn.onclick = () => {
          const fi = nearestFrameIdx(firstTakeoverRow[0]);
          const { list } = parseFrameUnits(fi);
          const nnU = list.filter(u => u.ctrl === 1);
          const cam = nnU.length ? {
            wx: nnU.reduce((s, u) => s + u.x, 0) / nnU.length,
            wy: nnU.reduce((s, u) => s + u.y, 0) / nnU.length,
          } : null;
          seekTo(firstTakeoverRow[0], cam);
        };
        ordList.append(jBtn);
      }
    } else {
      nnOrders.forEach((o, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sk-item ord-item';
        btn.dataset.frame = o.frame;
        const dirTxt = o.tx >= 0 ? compassDir(o.tx - o.cx, o.ty - o.cy) : '';
        const kTxt = KIND_LABEL[o.action] || `A${o.action}`;
        btn.innerHTML = `<div><b>#${idx + 1} · ${fmtClock(o.frame)}</b> <span class="sk-meta">F${o.frame}</span></div>`
          + `<div style="display:flex;gap:5px;align-items:center">`
          + `<span class="ord-tag">${escHtml(kTxt)} ${escHtml(dirTxt)}</span>`
          + `<span class="mono">${o.accepted}/${o.total}</span></div>`;
        btn.onclick = () => seekTo(o.frame, { wx: o.cx, wy: o.cy });
        ordList.append(btn);
      });
    }
  } else {
    ordPanel.hidden = true;
  }

  // Populate skirmishes
  const skList = $('sk-list');
  skList.replaceChildren();
  $('sk-count').textContent = `${bundle.skirmishes.length} 场`;
  if (!bundle.skirmishes.length) {
    skList.innerHTML = '<div class="muted" style="font-size:11px">未检测到大规模交火切片</div>';
  } else {
    for (const sk of bundle.skirmishes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sk-item';
      btn.dataset.sf = sk.snapshot_frame;
      btn.dataset.tf = sk.trigger_frame;
      btn.innerHTML = `<div><b>#${sk.idx} · ${fmtClock(sk.snapshot_frame)}</b> <span class="sk-meta">F${sk.snapshot_frame}</span></div>`
        + `<div style="display:flex;gap:5px;align-items:center">`
        + (sk.has_high_ground ? '<span class="sk-hg">高地</span>' : '')
        + `<span class="mono">${sk.p0_units}v${sk.p1_units}</span></div>`;
      btn.onclick = () => seekTo(sk.snapshot_frame, { wx: sk.cx, wy: sk.cy });
      skList.append(btn);
    }
  }

  // Reset iframe reload flag
  $('bw-frame').dataset.loadedId = '';
  const urlMode = new URLSearchParams(location.search).get('mode');
  const preferred = urlMode === 'tactical' ? 'tactical' : (app.health.has_openbw && bundle.meta.replay_file ? 'openbw' : 'tactical');
  setRenderMode(preferred);
  updateHud(true);
}

// ---------- Wiring Events ----------
function wireEvents() {
  $('match-select').onchange = e => loadMatch(e.target.value, true).catch(err => showError(String(err)));

  $('render-mode').onclick = e => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.disabled) return;
    setRenderMode(b.dataset.mode);
  };

  $('owner-filter').onclick = e => {
    const b = e.target.closest('[data-owner]');
    if (!b) return;
    app.ownerFilter = b.dataset.owner;
    for (const x of $('owner-filter').querySelectorAll('button')) {
      x.setAttribute('aria-pressed', String(x === b));
    }
    updateHud(true);
  };

  $('btn-fow').onclick = () => {
    const owners = (app.bundle?.meta?.players || []).map(p => String(p.owner));
    const order = ['all', ...(owners.length ? owners : ['0', '1'])];
    app.fowMode = order[(order.indexOf(app.fowMode) + 1) % order.length];
    app.fowApplied = null;
    $('btn-fow').textContent = app.fowMode === 'all' ? '迷雾: 全局' : `迷雾: P${app.fowMode} 视角`;
  };

  $('btn-follow-army').onclick = () => {
    if (!app.bundle) return;
    const fIdx = nearestFrameIdx(app.frame);
    const { list } = parseFrameUnits(fIdx);
    const filtered = list.filter(u => ownerAllowed(u.owner) && u.tid !== 64);
    if (!filtered.length) return;
    // Prefer units actively attacking, else NN-controlled units, else all filtered
    const fighting = filtered.filter(u => u.kind === 2 || u.cd > 0);
    const nnUnits = filtered.filter(u => u.ctrl === 1);
    const pool = fighting.length ? fighting : (nnUnits.length ? nnUnits : filtered);
    const cx = pool.reduce((s, u) => s + u.x, 0) / pool.length;
    const cy = pool.reduce((s, u) => s + u.y, 0) / pool.length;
    if (app.mode === 'openbw') panBwCamera(cx, cy);
    else { app.cam.cx = cx; app.cam.cy = cy; app.cam.zoom = Math.max(app.cam.zoom, 0.55); }
  };

  $('btn-reset-cam').onclick = resetTacticalCamera;

  $('btn-play').onclick = () => {
    if (!app.bundle) return;
    if (app.mode === 'openbw') {
      const w = getBwWin();
      if (w) setBwPlaying(w, !app.playing);
    } else {
      if (!app.playing && app.frame >= app.bundle.meta.end_frame) app.frame = 0;
      app.playing = !app.playing;
    }
    updateHud(true);
  };

  $('btn-prev-step').onclick = () => seekTo(app.frame - 6);
  $('btn-next-step').onclick = () => seekTo(app.frame + 6);

  const jumpSkirmish = dir => {
    const sks = app.bundle?.skirmishes || [];
    if (!sks.length) return;
    const f = app.frame;
    let tgt = null;
    if (dir > 0) tgt = sks.find(s => s.snapshot_frame > f + 30) || sks[0];
    else {
      for (let i = sks.length - 1; i >= 0; i--) {
        if (sks[i].snapshot_frame < f - 60) { tgt = sks[i]; break; }
      }
      if (!tgt) tgt = sks[sks.length - 1];
    }
    if (tgt) seekTo(tgt.snapshot_frame, { wx: tgt.cx, wy: tgt.cy });
  };
  $('btn-prev-sk').onclick = () => jumpSkirmish(-1);
  $('btn-next-sk').onclick = () => jumpSkirmish(1);

  const jumpNnOrder = dir => {
    const ords = app.bundle?.nn_orders || [];
    if (!ords.length) return;
    const f = app.frame;
    let tgt = null;
    if (dir > 0) tgt = ords.find(o => o.frame > f + 6) || ords[0];
    else {
      for (let i = ords.length - 1; i >= 0; i--) {
        if (ords[i].frame < f - 12) { tgt = ords[i]; break; }
      }
      if (!tgt) tgt = ords[ords.length - 1];
    }
    if (tgt) seekTo(tgt.frame, { wx: tgt.cx, wy: tgt.cy });
  };
  $('btn-prev-ord').onclick = () => jumpNnOrder(-1);
  $('btn-next-ord').onclick = () => jumpNnOrder(1);

  $('speed-select').onchange = e => {
    app.speed = Number(e.target.value);
    if (app.mode === 'openbw') setBwSpeed(getBwWin(), app.speed);
  };

  $('frame-slider').oninput = e => seekTo(Number(e.target.value));

  // Clickable/draggable timeline chart
  const tl = $('timeline-canvas');
  const tlSeek = ev => {
    if (!app.bundle) return;
    const r = tl.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
    seekTo(frac * app.bundle.meta.end_frame);
  };
  tl.onmousedown = ev => { app.tlDragging = true; tlSeek(ev); };
  window.addEventListener('mousemove', ev => { if (app.tlDragging) tlSeek(ev); });
  window.addEventListener('mouseup', () => { app.tlDragging = false; app.cam.dragging = false; });

  // Layer option bindings
  const chkMap = [
    ['opt-ctrl', 'ctrl'], ['opt-trails', 'trails'], ['opt-move', 'move'],
    ['opt-attack', 'attack'], ['opt-group', 'group'], ['opt-flag', 'flag'],
    ['opt-radius', 'radius'], ['opt-deaths', 'deaths'], ['opt-probes', 'probes'],
    ['opt-hp', 'hp'],
  ];
  for (const [id, key] of chkMap) {
    $(id).onchange = e => { app.opts[key] = e.target.checked; };
  }
  $('trail-len').oninput = e => {
    app.opts.trailLen = Number(e.target.value);
    $('trail-len-val').textContent = `${(app.opts.trailLen * SEC_PER_FRAME).toFixed(1)}s`;
  };
  $('flag-horizon').onchange = e => { app.opts.flagHorizon = Number(e.target.value); };
  $('btn-clear-unit').onclick = () => {
    app.selectedUid = null;
    $('unit-body').textContent = '切换到「纯战术地形图」点击任意单位，可查看 ID、血盾、CD、高地与地形探针。';
    updateHud(true);
  };

  // 2D Tactical canvas zoom / pan / pick unit
  const tc = $('tac-canvas');
  const screenToWorld = (clientX, clientY) => {
    const r = tc.getBoundingClientRect();
    const sx = clientX - r.left;
    const sy = clientY - r.top;
    return [
      (sx - r.width / 2) / app.cam.zoom + app.cam.cx,
      (sy - r.height / 2) / app.cam.zoom + app.cam.cy,
      sx, sy,
    ];
  };
  tc.addEventListener('wheel', ev => {
    ev.preventDefault();
    const [wx, wy, sx, sy] = screenToWorld(ev.clientX, ev.clientY);
    const r = tc.getBoundingClientRect();
    const factor = ev.deltaY < 0 ? 1.18 : (1 / 1.18);
    app.cam.zoom = Math.max(0.08, Math.min(3.0, app.cam.zoom * factor));
    app.cam.cx = wx - (sx - r.width / 2) / app.cam.zoom;
    app.cam.cy = wy - (sy - r.height / 2) / app.cam.zoom;
  }, { passive: false });

  tc.addEventListener('mousedown', ev => {
    app.cam.dragging = true;
    app.cam.moved = false;
    app.cam.lastX = ev.clientX;
    app.cam.lastY = ev.clientY;
  });
  tc.addEventListener('mousemove', ev => {
    if (!app.bundle) return;
    if (app.cam.dragging) {
      const dx = ev.clientX - app.cam.lastX;
      const dy = ev.clientY - app.cam.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 3) app.cam.moved = true;
      app.cam.cx -= dx / app.cam.zoom;
      app.cam.cy -= dy / app.cam.zoom;
      app.cam.lastX = ev.clientX;
      app.cam.lastY = ev.clientY;
      $('tac-tip').hidden = true;
      return;
    }
    const [wx, wy, sx, sy] = screenToWorld(ev.clientX, ev.clientY);
    const { list } = parseFrameUnits(nearestFrameIdx(app.frame));
    let best = null, bestD = 26 / Math.max(0.25, app.cam.zoom);
    for (const u of list) {
      const d = Math.hypot(u.x - wx, u.y - wy);
      if (d < bestD) { bestD = d; best = u; }
    }
    const tip = $('tac-tip');
    if (best) {
      tip.textContent = `${unitName(best.tid)} #${best.uid} (P${best.owner})\n${CTRL_LABEL[best.ctrl]} · ${KIND_LABEL[best.kind]}\nHP ${best.hp}/${best.maxHp} · 盾 ${best.sh}/${best.maxSh} · 高地 ${best.gh}`;
      tip.style.left = `${sx + 14}px`;
      tip.style.top = `${Math.max(8, sy - 10)}px`;
      tip.hidden = false;
    } else {
      tip.hidden = true;
    }
  });
  tc.addEventListener('mouseleave', () => { $('tac-tip').hidden = true; });
  tc.addEventListener('click', ev => {
    if (app.cam.moved || !app.bundle) return;
    const [wx, wy] = screenToWorld(ev.clientX, ev.clientY);
    const { list } = parseFrameUnits(nearestFrameIdx(app.frame));
    let best = null, bestD = 28 / Math.max(0.25, app.cam.zoom);
    for (const u of list) {
      const d = Math.hypot(u.x - wx, u.y - wy);
      if (d < bestD) { bestD = d; best = u; }
    }
    app.selectedUid = best ? best.uid : null;
    updateHud(true);
  });
  tc.addEventListener('dblclick', resetTacticalCamera);

  // Keyboard shortcuts
  window.addEventListener('keydown', ev => {
    if (ev.target && /^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) return;
    if (ev.code === 'Space') { ev.preventDefault(); $('btn-play').click(); }
    else if (ev.code === 'ArrowLeft') { ev.preventDefault(); seekTo(app.frame - (ev.shiftKey ? 48 : 6)); }
    else if (ev.code === 'ArrowRight') { ev.preventDefault(); seekTo(app.frame + (ev.shiftKey ? 48 : 6)); }
  });
}

async function boot() {
  wireEvents();
  try {
    const probe = await fetch(new URL('../viewer/native.html', location.href).href, {
      method: 'HEAD',
      cache: 'no-cache',
    });
    app.health = { has_openbw: probe.ok };
  } catch {
    app.health = { has_openbw: false };
  }
  try {
    const mRes = await fetch(new URL('data/manifest.json', location.href).href, { cache: 'no-cache' });
    if (!mRes.ok) throw new Error('尚未导出任何回放数据（请按 scripts/micro-viz/HANDOVER.md 运行 export_viz.py）');
    app.manifest = await mRes.json();
    const sel = $('match-select');
    sel.replaceChildren();
    for (const it of app.manifest.items) {
      const opt = document.createElement('option');
      opt.value = it.id;
      const badge = it.ctrl_source === 'sidecar'
        ? '[v2_base 实测]'
        : (it.mode === 'pluto_pvp' ? '[Pluto PvP]' : (it.ctrl_source === 'radius_448_inferred' ? '[NN 448px]' : '[Replay]'));
      opt.textContent = `${badge} ${it.title} (${fmtClock(it.end_frame)} · ${it.skirmishes}波)`;
      sel.append(opt);
    }
    if (!app.manifest.items.length) throw new Error('manifest.json 为空，请按 scripts/micro-viz/HANDOVER.md 导出回放');
    const reqId = new URLSearchParams(location.search).get('id');
    await loadMatch(reqId || app.manifest.items[0].id, false);
    requestAnimationFrame(loop);
  } catch (err) {
    showError(String(err.message || err));
  }
}

boot();
