'use strict';

// The sidecar belongs to the exact replay bytes referenced in the match catalog.
const plutoHighlight = (() => {
  let item = null;
  let enabled = false;
  let request = null;
  let samples = null;
  let orders = [];
  let frameOffset = 0;
  let current = null;
  let error = false;
  let previousRender = '';

  function clear() {
    current = null;
    previousRender = '';
    const overlay = $('pluto-overlay');
    overlay.hidden = true;
    delete overlay.dataset.frame;
    overlay.replaceChildren();
    $('pluto-focus').disabled = true;
  }

  function load() {
    if (!item || !item.decisions || request) return;
    const selected = item;
    request = new AbortController();
    const url = new URL(selected.decisions, location.href);
    url.searchParams.set('v', selected.sha256);
    fetch(url, {signal:request.signal}).then(response => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(data => {
      if (item !== selected) return;
      if (data.schema !== 1 || data.replay_sha256 !== selected.sha256 || data.frames !== selected.frame ||
          data.frame_offset !== -1 || !Array.isArray(data.decisions)) throw new Error('Decision log does not match the replay');
      frameOffset = data.frame_offset;
      samples = data.decisions;
      orders = samples.filter(sample => sample.action !== 0);
      if (enabled) setOrderControls();
    }).catch(reason => {
      if (item !== selected || reason.name === 'AbortError') return;
      error = true;
      console.error('Pluto decision log:', reason);
    });
  }

  function select(replay) {
    request?.abort();
    request = null;
    item = replay;
    samples = null;
    orders = [];
    error = false;
    clear();
    if (enabled) setEnabled(true);
  }

  function setOrderControls() {
    for (const id of ['pluto-prev-order','pluto-next-order']) $(id).disabled = !orders.length;
  }

  function orderFrame(replayFrame, direction) {
    if (!orders.length) return null;
    const frame = replayFrame - frameOffset;
    const current = direction < 0
      ? orders.findLast(sample => sample.frame < frame) ?? orders.at(-1)
      : orders.find(sample => sample.frame > frame) ?? orders[0];
    return current.frame + frameOffset;
  }

  function setEnabled(value) {
    enabled = value;
    $('pluto-decision').hidden = !enabled;
    setOrderControls();
    if (enabled) {
      $('pluto-decision-status').textContent = error || !item?.decisions
        ? t().plutoDecisionUnavailable : t().plutoDecisionLoading;
      load();
    } else {
      clear();
    }
  }

  function center(units) {
    const total = units.reduce(([x,y], unit) => [x+unit[2],y+unit[3]], [0,0]);
    return total.map(value => value/units.length);
  }

  function arrowStyle(action) {
    if (action === 2) return 'is-attack';
    if (action === 3) return 'is-attack-move';
    return 'is-move';
  }

  // Keep the direction visible when the recorded target is off screen.
  function arrowEndpoint(x,y,tx,ty,width,height) {
    if (x < 12 || x > width-12 || y < 12 || y > height-12) return [tx,ty];
    const dx = tx-x, dy = ty-y;
    const xRatio = dx > 0 ? (width-12-x)/dx : dx < 0 ? (12-x)/dx : Infinity;
    const yRatio = dy > 0 ? (height-12-y)/dy : dy < 0 ? (12-y)/dy : Infinity;
    const scale = Math.min(1,xRatio,yRatio);
    return [x+scale*dx,y+scale*dy];
  }

  function targetLabel(sample) {
    if (!sample.target) return '';
    const [id,x,y] = sample.target;
    if (sample.action === 2 && id >= 0) return t().plutoAttackTarget(id,x,y);
    const selected = new Map(sample.group);
    const origins = sample.controlled.filter(([unit]) => selected.has(unit));
    if (!origins.length) return '';
    const [fromX,fromY] = center(origins);
    const octant = Math.round(Math.atan2(y-fromY,x-fromX) / (Math.PI/4));
    return t().plutoDestination(t().plutoDirection[(octant+8)%8],x,y);
  }

  function focus(viewer) {
    if (!viewer || !current) return;
    const selected = new Set(current.group.map(([id]) => id));
    const units = selected.size ? current.controlled.filter(([id]) => selected.has(id)) : current.controlled;
    if (!units.length) return;
    const [x,y] = center(units).map(Math.round);
    viewer._ui_set_screen_center_manual(x,y);
    viewer.request_static_repaint_if_needed?.();
  }

  function draw(viewer, sample) {
    const canvas = viewer.Module?.canvas;
    const area = viewer.document.getElementById('canvas-area');
    const inner = viewer.document.getElementById('canvas-zoom-inner');
    if (!canvas || !area || !inner?.clientWidth || !inner.clientHeight) return;
    const rect = canvas.getBoundingClientRect();
    const viewport = area.getBoundingClientRect();
    const left = Math.max(viewport.left, rect.left);
    const top = Math.max(viewport.top, rect.top);
    const width = Math.min(viewport.right, rect.right) - left;
    const height = Math.min(viewport.bottom, rect.bottom) - top;
    if (width <= 0 || height <= 0) return;
    const shiftX = viewer._ui_get_screen_pos(0);
    const shiftY = viewer._ui_get_screen_pos(1);
    const scaleX = rect.width / inner.clientWidth;
    const scaleY = rect.height / inner.clientHeight;
    const iframe = $('pluto-viewer');
    const screen = $('pluto-screen');
    const screenRect = screen.getBoundingClientRect();
    const iframeRect = iframe.getBoundingClientRect();
    const offsetX = iframeRect.left - screenRect.left - screen.clientLeft + left;
    const offsetY = iframeRect.top - screenRect.top - screen.clientTop + top;
    const key = [sample.frame,shiftX,shiftY,scaleX,scaleY,rect.left-left,rect.top-top,
      offsetX,offsetY,width,height].join(':');
    if (previousRender === key) return;
    previousRender = key;

    const overlay = $('pluto-overlay');
    overlay.hidden = false;
    overlay.dataset.frame = sample.frame;
    Object.assign(overlay.style,{left:offsetX+'px',top:offsetY+'px',width:width+'px',height:height+'px'});
    const project = (x,y) => [
      (x-shiftX)*scaleX + rect.left-left, (y-shiftY)*scaleY + rect.top-top,
    ];
    const place = (node,[x,y]) => Object.assign(node.style,{left:x+'px',top:y+'px'});
    const selected = new Map(sample.group);
    const tiles = document.createDocumentFragment();
    const size = Math.max(15, 28*Math.min(scaleX,scaleY));
    if (sample.target && selected.size) {
      const origins = sample.controlled.filter(([id]) => selected.has(id));
      const [x,y] = project(...center(origins));
      const [tx,ty] = project(sample.target[1],sample.target[2]);
      const [tipX,tipY] = arrowEndpoint(x,y,tx,ty,width,height);
      const style = arrowStyle(sample.action);
      const arrow = el('span','pluto-arrow '+style);
      place(arrow,[x,y]);
      arrow.style.width = Math.hypot(tipX-x,tipY-y)+'px';
      arrow.style.transform = 'rotate('+Math.atan2(tipY-y,tipX-x)+'rad)';
      const target = el('span','pluto-target '+style);
      place(target,[tx,ty]);
      tiles.append(arrow,target);
    }
    for (const [id,,x,y] of sample.controlled) {
      const ring = el('span','pluto-unit');
      ring.dataset.unit = id;
      ring.classList.toggle('is-selected',selected.has(id));
      ring.classList.toggle('is-rejected',selected.get(id) === 0);
      place(ring,project(x,y));
      ring.style.width = ring.style.height = size+'px';
      tiles.append(ring);
    }
    overlay.replaceChildren(tiles);
  }

  function render(viewer, frame, isHighlighted) {
    if (!isHighlighted) return;
    const status = $('pluto-decision-status');
    if (!samples) {
      status.textContent = error || !item?.decisions ? t().plutoDecisionUnavailable : t().plutoDecisionLoading;
      return;
    }
    const matchNote = orders.length ? '' : ' · ' + t().plutoNoOrders;
    const loggedFrame = frame - frameOffset;
    const index = lastAt(samples,loggedFrame,row => row.frame);
    const sample = index >= 0 ? samples[index] : null;
    // Never carry a decision across the next six-frame tick if Pluto stopped running.
    if (!sample || loggedFrame - sample.frame >= 6) {
      if (current) clear();
      status.textContent = t().plutoNoDecision + matchNote;
      return;
    }
    current = sample;
    const accepted = sample.group.reduce((count,[,ok]) => count+ok,0);
    const target = targetLabel(sample);
    status.textContent = t().plutoDecisionLabel(sample.frame,sample.controlled.length,
      sample.group.length,accepted,t().plutoDecisionActions[sample.action]) +
      (target ? ' · ' + target : '') + matchNote;
    $('pluto-focus').disabled = !sample.controlled.length;
    draw(viewer,sample);
  }

  return {select, setEnabled, render, focus, orderFrame};
})();
