(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const app = $('#app');
  const body = document.body;
  const params = new URLSearchParams(window.location.search);
  const state = {
    view: 'note',
    previousView: 'note',
    theme: params.get('theme') === 'dark' ? 'dark' : 'light',
    explorer: 'files',
    baseView: 'table',
    graphScope: 'all',
    graphZoom: 1,
    canvasZoom: 1,
    selectedNode: 'grid',
    selectedDevice: 'phone',
    sideOpen: false,
  };

  const notes = {
    grid: {
      title: 'Grid stability under a high PV share',
      path: 'Research/Grid stability.md',
      kicker: 'Research / Note',
      meta: 'Research · 412 words',
      rev: 'rev r7f3a2c',
      tags: [['energy', 'blue'], ['grid', 'blue'], ['research', '']],
      body: `<p class="lede">Solar covers most of the midday load now, but the evening ramp is getting steeper every year. The question is not whether the grid stays stable — it is what it costs to keep it stable when inverters replace spinning mass.</p><p>Notes from the Café sources conversation, extended with the 2025 fault-ride-through data. <mark>Inertia is no longer a by-product of generation; it has to be bought.</mark> That changes who pays for frequency control.</p><h2>Open questions</h2><ul class="tasks"><li class="done"><span class="box done"></span><span>Pull the 2025 table into the vault</span></li><li><span class="box"></span><span>Compare reserve prices with the 2019 baseline</span></li></ul>`
    },
    reserve: {
      title: 'Reserve market notes',
      path: 'Research/Reserve market notes.md',
      kicker: 'Research / Note',
      meta: 'Research · 208 words',
      rev: 'rev r1c94e8',
      tags: [['reserve', 'blue'], ['grid', '']],
      body: `<p class="lede">The 10-minute reserve market is where the stability question turns into a price. A shallow dip keeps the plant connected, but the reserve window moves against us.</p><p>Compare the 2025 floor with the 2019 baseline before the next review. The gap is not driven by the inverter alone; it is the cost of holding synchronous headroom that no longer comes for free.</p><h2>Open questions</h2><ul class="tasks"><li><span class="box"></span><span>Compare with the 2019 baseline</span></li><li><span class="box"></span><span>Check the relay fallback window</span></li></ul>`
    },
    fault: {
      title: 'Fault ride-through',
      path: 'Research/Fault ride-through.md',
      kicker: 'Research / Note',
      meta: 'Research · 184 words',
      rev: 'rev r4b21a0',
      tags: [['fault', 'blue'], ['grid', '']],
      body: `<p class="lede">The 2025 measurements are tighter than the 2019 baseline at every site. The limiting case is the shallow voltage dip, not the deep fault.</p><p>The plant stays connected, but the recovery window leaves less room for the reserve market. Keep the raw table close; the summary hides the site-specific spread.</p><h2>Data</h2><ul class="tasks"><li class="done"><span class="box done"></span><span>Pull the 2025 table into the vault</span></li><li><span class="box"></span><span>Add the missing 2024 row</span></li></ul>`
    },
    switchboard: {
      title: 'Switchboard handbook',
      path: 'Projects/Switchboard handbook.md',
      kicker: 'Project / Handbook',
      meta: 'Project · 326 words',
      rev: 'rev r8a10d3',
      tags: [['lv', 'blue'], ['handbook', '']],
      body: `<p class="lede">The switchboard handbook is the reference for the LV side of the project. It follows the IEC sheet grammar used on the Retia and Ecorobotix jobs.</p><p>Keep the protection table and the busbar schedule in this note; do not duplicate them in the grid note. The relay fallback belongs to the project, not to the research source.</p>`
    },
    cafe: {
      title: 'Café sources',
      path: 'Research/Café sources.md',
      kicker: 'Research / Source',
      meta: 'Research · 156 words',
      rev: 'rev r2f77b1',
      tags: [['sources', 'blue'], ['research', '']],
      body: `<p class="lede">A conversation with the Café team about the source trail behind the grid note. The useful part is not the summary; it is the disagreement about where the reserve cost belongs.</p><p>Link the primary sources here and keep the interpretation in the grid note. This is a source note, not a second summary.</p>`
    },
    daily: {
      title: 'Daily note · Dec 6',
      path: 'Daily/2026-12-06.md',
      kicker: 'Daily / Note',
      meta: 'Daily · 92 words',
      rev: 'rev r9e02c4',
      tags: [['daily', 'blue']],
      body: `<p class="lede">Today: finish the fault-ride-through table, move the reserve note into the vault, and leave the relay fallback open for tomorrow.</p><ul class="tasks"><li class="done"><span class="box done"></span><span>Pull the 2025 table into the vault</span></li><li><span class="box"></span><span>Compare reserve prices</span></li></ul>`
    },
    energy: {
      title: '#energy',
      path: 'Tag · energy',
      kicker: 'Tag',
      meta: 'Tag · 6 notes',
      rev: '—',
      tags: [['tag', 'ghost']],
      body: `<p class="lede">Six notes share the #energy tag. The grid note is the hub; the source notes hold the measurements.</p>`
    },
    relay: {
      title: 'Relay fallback',
      path: 'Projects/Relay fallback.md',
      kicker: 'Project / Note',
      meta: 'Project · 174 words',
      rev: 'rev r6b3f19',
      tags: [['relay', 'blue'], ['projects', '']],
      body: `<p class="lede">What happens when the mesh is unavailable? The relay path is not a sync feature; it is the local fallback that keeps the vault writable.</p><p>Check the islanding case and the last relay exchange. The connection should be visible in the sync view, but the note should not depend on the relay being online.</p>`
    },
    inverter: {
      title: 'Inverter sizing',
      path: 'Projects/Inverter sizing.md',
      kicker: 'Project / Note',
      meta: 'Project · 143 words',
      rev: 'rev r3d81e7',
      tags: [['energy', 'blue'], ['grid', '']],
      body: `<p class="lede">Headroom assumptions for a high PV share. The inverter is not the limiting component; the reserve window is.</p><p>Keep the sizing table and the 2025 measurements separate. The project note should link to the research note, not repeat it.</p>`
    },
    sources: {
      title: 'Sources overview',
      path: 'Sources/Overview.md',
      kicker: 'Sources / Index',
      meta: 'Sources · 388 words',
      rev: 'rev r5a02f8',
      tags: [['sources', 'blue'], ['index', '']],
      body: `<p class="lede">The source index for the grid work. Primary measurements, conversations, and the vendor documentation are grouped here.</p><p>Prefer a link to the source note over a summary in this index. The index should stay short enough to scan.</p>`
    },
    rag: {
      title: '#rag',
      path: 'Tag · rag',
      kicker: 'Tag',
      meta: 'Tag · 18 notes',
      rev: '—',
      tags: [['tag', 'ghost']],
      body: `<p class="lede">Eighteen notes are connected by the local embedding index. Similar notes are suggestions, not wikilinks; keep the distinction visible in the graph.</p>`
    },
    people: {
      title: 'People index',
      path: 'People/Index.md',
      kicker: 'People / Index',
      meta: 'People · 12 notes',
      rev: 'rev r0c82d5',
      tags: [['people', 'blue']],
      body: `<p class="lede">People connected to the project. Owners and reviewers belong here; meeting notes link back to this index.</p>`
    },
    pkm: {
      title: 'PKM sync design',
      path: 'Projects/PKM sync design.md',
      kicker: 'Project / Note',
      meta: 'Project · 264 words',
      rev: 'rev r7c31f2',
      tags: [['sync', 'blue'], ['projects', '']],
      body: `<p class="lede">The local-first mesh uses one writer per vault and a relay for devices that cannot see each other directly. The device graph in Settings is the visual map of that mesh.</p><p>The relay is a fallback, not a second source of truth. Connections fade with age; after seven days they settle to gray.</p>`
    },
    weather: {
      title: 'Weather notes',
      path: 'Daily/Weather.md',
      kicker: 'Daily / Note',
      meta: 'Daily · 64 words',
      rev: 'rev r1a20be',
      tags: [['daily', 'blue']],
      body: `<p class="lede">A cold, clear week. Good for the roof array, less good for the evening ramp.</p>`
    }
  };

  const graphEdges = [
    ['grid', 'reserve', 'link'],
    ['grid', 'fault', 'link'],
    ['grid', 'switchboard', 'link'],
    ['grid', 'daily', 'rag'],
    ['grid', 'energy', 'tag'],
    ['reserve', 'cafe', 'link'],
    ['reserve', 'energy', 'tag'],
    ['fault', 'switchboard', 'link'],
    ['fault', 'sources', 'rag'],
    ['switchboard', 'inverter', 'rag'],
    ['inverter', 'grid', 'link'],
    ['cafe', 'grid', 'rag'],
    ['energy', 'reserve', 'tag'],
    ['relay', 'grid', 'link'],
    ['relay', 'reserve', 'rag'],
    ['sources', 'people', 'link'],
    ['people', 'grid', 'rag'],
    ['pkm', 'grid', 'link'],
    ['pkm', 'relay', 'link'],
    ['weather', 'daily', 'rag'],
    ['rag', 'sources', 'tag']
  ];

  const canvasEdges = [
    ['grid', 'fault', 'supports', 'link'],
    ['grid', 'reserve', 'price', 'link'],
    ['reserve', 'relay', 'fallback', 'rag'],
    ['fault', 'pkm', 'data', 'link'],
    ['inverter', 'relay', 'headroom', 'rag'],
    ['pkm', 'relay', 'sync', 'link']
  ];

  const deviceEdges = [
    ['phone', 'laptop', 'old', '5 days'],
    ['laptop', 'server', 'mid', '2 hours'],
    ['server', 'desktop', 'recent', 'now'],
    ['desktop', 'relay', 'mid', '1 hour'],
    ['desktop', 'phone', 'recent', '12 minutes']
  ];

  const deviceData = {
    phone: { name: 'Phone', role: 'Reader & writer · Android', last: '12 minutes ago', transport: 'Relay', status: 'Connected', key: 'fd3a…9c21', change: 'Grid stability.md' },
    laptop: { name: 'Laptop', role: 'Reader & writer · Linux', last: '2 hours ago', transport: 'Direct', status: 'Connected', key: 'a11c…08bd', change: 'Reserve market notes.md' },
    server: { name: 'Sync server', role: 'Hub · always on', last: 'a few seconds ago', transport: 'Direct', status: 'Connected', key: '7f02…bb40', change: 'Fault ride-through.md' },
    desktop: { name: 'Desktop', role: 'Reader & writer · Linux', last: '4 minutes ago', transport: 'Direct', status: 'Connected', key: 'c8de…177a', change: 'Daily/2026-12-06.md' },
    relay: { name: 'Relay', role: 'Fallback · store & forward', last: '1 hour ago', transport: 'Relay', status: 'Standby', key: '0e91…4c77', change: 'Mesh heartbeat' }
  };

  const initialGrid = {
    title: $('#note-title').textContent,
    path: $('#note-path').textContent,
    words: $('#note-words').textContent,
    tags: $('.tags', $('#view-note')).innerHTML,
    prose: $('#note-prose').innerHTML
  };

  function setTheme(theme) {
    state.theme = theme;
    body.dataset.theme = theme;
    const use = $('#theme-btn use');
    if (use) use.setAttribute('href', theme === 'light' ? '#i-moon' : '#i-sun');
    $('#theme-btn')?.setAttribute('title', theme === 'light' ? 'Switch to dark' : 'Switch to light');
  }

  function toast(message) {
    const node = $('#toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'), 2300);
  }

  function setCtx(view, side = false) {
    $$('.ctxpane').forEach(p => p.classList.toggle('active', p.dataset.ctx === (side ? 'side' : view)));
    $('#ctx-title').textContent = side ? 'Note' : 'Context';
  }

  function closeSideEditor() {
    state.sideOpen = false;
    app.classList.remove('side-editor-open');
    $$('.gnode').forEach(n => n.classList.remove('selected'));
    $$('.cvcard').forEach(c => c.classList.remove('selected'));
    $('#graph-stage')?.classList.remove('dimmed');
    $$('#graph-edges path').forEach(p => p.classList.remove('eg-on'));
    setCtx(state.view === 'graph' || state.view === 'canvas' ? state.view : state.view);
  }

  function openSideNote(id) {
    const note = notes[id] || notes.grid;
    app.classList.remove('ctx-collapsed');
    state.sideOpen = true;
    state.selectedNode = id;
    $('#side-title').textContent = note.title;
    $('#side-path').textContent = note.path;
    $('#side-rev').textContent = note.rev;
    $('#side-kicker').textContent = note.kicker;
    $('#side-meta').textContent = note.meta;
    $('#side-tags').innerHTML = (note.tags || []).map(([label, tone]) => `<span class="tag ${tone || ''}"><span class="tagdot"></span>${label}</span>`).join('');
    $('#side-prose').innerHTML = note.body || '<p>No content yet.</p>';
    $$('.gnode').forEach(n => n.classList.toggle('selected', n.dataset.node === id));
    $$('.cvcard').forEach(c => c.classList.toggle('selected', c.dataset.note === id));
    app.classList.add('side-editor-open');
    setCtx(state.view, true);
    $('#context').classList.remove('hidden');
  }

  function setView(view) {
    if (!view) return;
    if (view !== 'settings' && state.view === 'settings') {
      app.classList.remove('settings-open');
    }
    state.previousView = state.view;
    state.view = view;
    $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
    if (view === 'note') {
      if (!$('.tab.active[data-view="note"]')) $('.tab[data-view="note"]')?.classList.add('active');
      $$('.tab[data-view="base"], .tab[data-view="canvas"]').forEach(t => t.classList.remove('active'));
    } else if (view === 'base' || view === 'canvas') {
      $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
    } else {
      $$('.tab').forEach(t => t.classList.remove('active'));
    }
    $$('.navrow, .side-graph').forEach(n => n.classList.toggle('active', n.dataset.view === view));
    $$('.side-tool[data-view]').forEach(n => n.classList.toggle('active', n.dataset.view === view));
    app.classList.toggle('settings-open', view === 'settings');
    $('#tabs').classList.toggle('hidden', view === 'settings');
    $('#context').classList.toggle('hidden', view === 'settings');
    if (state.sideOpen && view !== 'graph' && view !== 'canvas') closeSideEditor();
    setCtx(view);
    if (view === 'graph') {
      requestAnimationFrame(() => { drawGraphEdges(); });
      setCtx('graph');
    } else if (view === 'canvas') {
      requestAnimationFrame(() => { drawCanvasEdges(); });
      setCtx('canvas');
    } else if (view === 'base') setCtx('base');
    else if (view === 'tasks') setCtx('tasks');
    else if (view === 'note') setCtx('note');
    if (view === 'graph' || view === 'canvas') updateBackCtx();
  }

  function updateBackCtx() {
    if (state.sideOpen) return;
    $$('.gnode').forEach(n => n.classList.toggle('selected', n.dataset.node === state.selectedNode));
    $$('.cvcard').forEach(c => c.classList.toggle('selected', c.dataset.note === state.selectedNode));
  }

  function setExplorer(mode) {
    state.explorer = mode;
    $$('[data-explorer]').forEach(b => b.classList.toggle('active', b.dataset.explorer === mode));
    $$('[data-epane]').forEach(p => p.classList.toggle('active', p.dataset.epane === mode));
  }

  function setBaseView(mode) {
    state.baseView = mode;
    $$('[data-base-view]').forEach(b => b.classList.toggle('active', b.dataset.baseView === mode));
    $$('[data-bpane]').forEach(p => p.classList.toggle('active', p.dataset.bpane === mode));
  }

  function setCenterNote(id) {
    if (id === 'grid') {
      $('#note-title').textContent = initialGrid.title;
      $('#note-path').textContent = initialGrid.path;
      $('#note-words').textContent = initialGrid.words;
      $('#note-prose').innerHTML = initialGrid.prose;
      $('.tags', $('#view-note')).innerHTML = initialGrid.tags;
      return;
    }
    const note = notes[id] || notes.grid;
    $('#note-title').textContent = note.title;
    $('#note-path').textContent = note.path;
    $('#note-words').textContent = note.meta.replace(/^Research · /, '');
    $('#note-prose').innerHTML = note.body;
    $('.tags', $('#view-note')).innerHTML = (note.tags || []).map(([label, tone]) => `<span class="tag ${tone || ''}"><span class="tagdot"></span>${label}</span>`).join('');
  }

  /* ---------- graph force simulation (Obsidian-style) ---------- */
  const graphSim = {
    nodes: [], byId: {}, edges: [], w: 0, h: 0, alpha: 0,
    ready: false, dragging: null, moved: 0, suppressClick: false, edgeEls: []
  };

  function initGraph() {
    const inner = $('#graph-inner');
    if (!inner) return false;
    const w = inner.clientWidth, h = inner.clientHeight;
    if (!w || !h) return false;
    graphSim.w = w; graphSim.h = h;
    graphSim.nodes = $$('.gnode', inner).map(el => {
      const pctX = parseFloat(el.style.left);
      const pctY = parseFloat(el.style.top);
      return {
        id: el.dataset.node,
        el,
        x: (isNaN(pctX) ? 50 : pctX) / 100 * w,
        y: (isNaN(pctY) ? 50 : pctY) / 100 * h,
        vx: 0, vy: 0,
        r: el.classList.contains('gtag') ? 7 : 11,
        hidden: el.classList.contains('is-hidden'),
        grabX: 0, grabY: 0, dragging: false
      };
    });
    graphSim.byId = {};
    graphSim.nodes.forEach(n => { graphSim.byId[n.id] = n; });
    graphSim.edges = graphEdges.filter(([a, b]) => graphSim.byId[a] && graphSim.byId[b]);
    graphSim.ready = true;
    graphSim.alpha = 1;
    bindGraphDrag();
    buildGraphEdges();
    renderGraph();
    return true;
  }

  function resizeGraph() {
    const inner = $('#graph-inner');
    if (!inner || !graphSim.ready) return;
    const w = inner.clientWidth, h = inner.clientHeight;
    if (!w || !h) return;
    if (graphSim.w && graphSim.h) {
      const rx = w / graphSim.w, ry = h / graphSim.h;
      graphSim.nodes.forEach(n => { n.x *= rx; n.y *= ry; });
    }
    graphSim.w = w; graphSim.h = h;
  }

  function buildGraphEdges() {
    const svg = $('#graph-edges');
    if (!svg) return;
    svg.innerHTML = '';
    graphSim.edgeEls = [];
    graphSim.edges.forEach(([from, to, type]) => {
      const a = graphSim.byId[from], b = graphSim.byId[to];
      if (!a || !b) return;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', `eg-${type}`);
      path.dataset.from = from;
      path.dataset.to = to;
      svg.appendChild(path);
      graphSim.edgeEls.push({ el: path, a, b });
    });
  }

  function stepGraph() {
    const nodes = graphSim.nodes.filter(n => !n.hidden);
    const alpha = graphSim.alpha;
    const REP = 4600, SPRING = 0.018, REST = 126, GRAV = 0.0013, DAMP = 0.82;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
        const d = Math.sqrt(d2);
        const f = Math.min(REP / d2, 3.2) * alpha;
        const fx = (dx / d) * f, fy = (dy / d) * f;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
        const min = a.r + b.r + 14;
        if (d < min) {
          const push = (min - d) * 0.14 * alpha;
          a.vx -= (dx / d) * push; a.vy -= (dy / d) * push;
          b.vx += (dx / d) * push; b.vy += (dy / d) * push;
        }
      }
    }
    graphSim.edges.forEach(([from, to]) => {
      const a = graphSim.byId[from], b = graphSim.byId[to];
      if (!a || !b || a.hidden || b.hidden) return;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const f = (d - REST) * SPRING * alpha;
      a.vx += (dx / d) * f; a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    });
    const cx = graphSim.w / 2, cy = graphSim.h / 2;
    nodes.forEach(n => {
      if (n === graphSim.dragging) { n.vx = n.vy = 0; return; }
      n.vx += (cx - n.x) * GRAV * alpha;
      n.vy += (cy - n.y) * GRAV * alpha;
      n.vx *= DAMP; n.vy *= DAMP;
      const sp = Math.hypot(n.vx, n.vy);
      if (sp > 7) { n.vx = n.vx / sp * 7; n.vy = n.vy / sp * 7; }
      n.x += n.vx; n.y += n.vy;
      const m = 14;
      n.x = Math.min(graphSim.w - m, Math.max(m, n.x));
      n.y = Math.min(graphSim.h - m, Math.max(m, n.y));
    });
    graphSim.alpha *= 0.987;
    if (graphSim.alpha < 0.004 && !graphSim.dragging) graphSim.alpha = 0;
  }

  function renderGraph() {
    if (!graphSim.ready) return;
    graphSim.nodes.forEach(n => {
      n.el.style.left = `${n.x}px`;
      n.el.style.top = `${n.y}px`;
    });
    graphSim.edgeEls.forEach(({ el, a, b }) => {
      if (a.hidden || b.hidden) { el.style.display = 'none'; return; }
      el.style.display = '';
      el.setAttribute('d', `M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
    });
  }

  function bindGraphDrag() {
    graphSim.nodes.forEach(n => {
      const el = n.el;
      el.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        hideGraphTip();
        const inner = $('#graph-inner');
        const rect = inner.getBoundingClientRect();
        const scale = state.graphZoom || 1;
        const px = (e.clientX - rect.left) / scale;
        const py = (e.clientY - rect.top) / scale;
        n.grabX = n.x - px;
        n.grabY = n.y - py;
        n.dragging = true;
        graphSim.dragging = n;
        graphSim.moved = 0;
        graphSim.alpha = Math.max(graphSim.alpha, .5);
        el.classList.add('dragging');
        try { el.setPointerCapture(e.pointerId); } catch (_) {}
      });
      el.addEventListener('pointermove', e => {
        if (!n.dragging || graphSim.dragging !== n) return;
        e.preventDefault();
        const inner = $('#graph-inner');
        const rect = inner.getBoundingClientRect();
        const scale = state.graphZoom || 1;
        const nx = (e.clientX - rect.left) / scale + n.grabX;
        const ny = (e.clientY - rect.top) / scale + n.grabY;
        graphSim.moved += Math.abs(nx - n.x) + Math.abs(ny - n.y);
        n.x = Math.min(graphSim.w - 14, Math.max(14, nx));
        n.y = Math.min(graphSim.h - 14, Math.max(14, ny));
        n.vx = n.vy = 0;
        graphSim.alpha = Math.max(graphSim.alpha, .5);
        renderGraph();
      });
      const end = e => {
        if (!n.dragging) return;
        n.dragging = false;
        graphSim.dragging = null;
        el.classList.remove('dragging');
        if (graphSim.moved > 6) {
          graphSim.suppressClick = true;
          setTimeout(() => { graphSim.suppressClick = false; }, 280);
        }
        try { if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch (_) {}
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    });
  }

  function drawGraphEdges() {
    if (!graphSim.ready) {
      if (!initGraph()) return;
    } else {
      const inner = $('#graph-inner');
      if (inner && (inner.clientWidth !== graphSim.w || inner.clientHeight !== graphSim.h)) resizeGraph();
    }
    renderGraph();
  }

  (function graphLoop() {
    if (graphSim.ready && graphSim.alpha > 0) {
      stepGraph();
      renderGraph();
    }
    requestAnimationFrame(graphLoop);
  })();

  function highlightGraph(id) {
    const stage = $('#graph-stage');
    const svg = $('#graph-edges');
    if (!stage || !svg) return;
    stage.classList.add('dimmed');
    $$('.gnode', stage).forEach(n => n.classList.toggle('selected', n.dataset.node === id));
    $$('path', svg).forEach(p => p.classList.toggle('eg-on', p.dataset.from === id || p.dataset.to === id));
  }

  function clearGraphHighlight() {
    const stage = $('#graph-stage');
    const svg = $('#graph-edges');
    if (!stage) return;
    stage.classList.remove('dimmed');
    $$('.gnode', stage).forEach(n => n.classList.toggle('selected', n.dataset.node === state.selectedNode && state.sideOpen));
    $$('path', svg).forEach(p => p.classList.remove('eg-on'));
  }

  function showGraphTip(node) {
    const tip = $('#graph-tip');
    const stage = $('#graph-stage');
    if (!tip || !node || !stage) return;
    tip.querySelector('b').textContent = node.dataset.title || '';
    tip.querySelector('.tp').textContent = node.dataset.path || '';
    const meta = tip.querySelector('.tm');
    meta.innerHTML = `<span><i></i>${node.dataset.type || 'Note'}</span><span><i></i>${node.dataset.links || '0'} links</span><span><i></i>${node.dataset.similar || '0'} similar</span>`;
    const n = node.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const left = Math.min(Math.max(n.left - s.left + n.width / 2, 116), s.width - 116);
    const top = Math.max(n.top - s.top - 8, 10);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.classList.add('show');
    highlightGraph(node.dataset.node);
  }

  function hideGraphTip() {
    $('#graph-tip')?.classList.remove('show');
    clearGraphHighlight();
  }

  function drawCanvasEdges() {
    const stage = $('#canvas-stage');
    const inner = $('#canvas-inner');
    const svg = $('#canvas-edges');
    if (!stage || !inner || !svg || stage.offsetParent === null) return;
    const width = inner.clientWidth || stage.clientWidth;
    const height = inner.clientHeight || stage.clientHeight;
    if (!width || !height) return;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const card = (id) => $(`.cvcard[data-note="${id}"]`, inner);
    let html = '';
    canvasEdges.forEach(([from, to, label, type]) => {
      const a = card(from), b = card(to);
      if (!a || !b) return;
      const x1 = a.offsetLeft + a.offsetWidth / 2, y1 = a.offsetTop + a.offsetHeight / 2;
      const x2 = b.offsetLeft + b.offsetWidth / 2, y2 = b.offsetTop + b.offsetHeight / 2;
      const dx = x2 - x1, dy = y2 - y1;
      const d = `M${x1} ${y1} C${x1 + dx * .45} ${y1 + dy * .08}, ${x2 - dx * .45} ${y2 - dy * .08}, ${x2} ${y2}`;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      html += `<path d="${d}" class="${type === 'rag' ? 'cv-rag' : ''}"/><text class="cv-label" x="${mx}" y="${my - 4}" text-anchor="middle">${label}</text>`;
    });
    svg.innerHTML = html;
  }

  function drawDeviceEdges() {
    const stage = $('#device-stage');
    const svg = $('#device-edges');
    if (!stage || !svg || stage.offsetParent === null) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height) return;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const node = (id) => $(`.device[data-device="${id}"]`, stage);
    let html = '';
    deviceEdges.forEach(([from, to, tone]) => {
      const a = node(from), b = node(to);
      if (!a || !b) return;
      const x1 = a.offsetLeft, y1 = a.offsetTop;
      const x2 = b.offsetLeft, y2 = b.offsetTop;
      const dx = x2 - x1, dy = y2 - y1;
      const d = `M${x1} ${y1} C${x1 + dx * .42} ${y1 + dy * .12}, ${x2 - dx * .42} ${y2 - dy * .12}, ${x2} ${y2}`;
      html += `<path class="de-${tone}" data-from="${from}" data-to="${to}" d="${d}"/>`;
    });
    svg.innerHTML = html;
  }

  function makeSky(starsEl, snowEl, count) {
    if (!starsEl) return;
    let seed = 17;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    let html = '';
    for (let i = 0; i < count; i++) {
      const size = (rnd() * 2.4 + 1).toFixed(1);
      html += `<i class="star" style="left:${(rnd() * 100).toFixed(2)}%;top:${(rnd() * 100).toFixed(2)}%;--s:${size}px;--o:${(rnd() * .58 + .2).toFixed(2)};--tw:${(rnd() * 5 + 4).toFixed(1)}s;animation-delay:-${(rnd() * 6).toFixed(1)}s"></i>`;
    }
    starsEl.innerHTML = html;
    if (snowEl) {
      let snow = '';
      for (let i = 0; i < 15; i++) {
        snow += `<span class="snow" style="left:${(rnd() * 100).toFixed(2)}%;top:${(rnd() * 100).toFixed(2)}%;--fs:${(rnd() * 12 + 9).toFixed(1)}px;--o:${(rnd() * .17 + .09).toFixed(2)};--rot:${(rnd() * 80 - 40).toFixed(0)}deg">❄</span>`;
      }
      snowEl.innerHTML = snow;
    }
  }

  function selectDevice(id) {
    const d = deviceData[id] || deviceData.phone;
    state.selectedDevice = id;
    $$('.device').forEach(n => n.classList.toggle('selected', n.dataset.device === id));
    $('#dev-name').textContent = d.name;
    $('#dev-role').textContent = d.role;
    $('#dev-last').textContent = d.last;
    $('#dev-transport').textContent = d.transport;
    $('#dev-status').textContent = d.status;
    $('#dev-key').textContent = d.key;
    $('#dev-change').textContent = d.change;
    $$('#device-edges path').forEach(p => p.classList.toggle('de-on', p.dataset.from === id || p.dataset.to === id));
  }

  function openGrid(title, file) {
    extendGrid();
    $('#grid-filename').textContent = file || 'fault_ride_through.csv';
    const overlay = $('#grid-overlay');
    overlay.classList.add('open');
    $$('.table-open').forEach(b => b.classList.remove('active'));
    toast(`Grid view: ${title || 'table'}`);
  }

  function closeGrid() {
    $('#grid-overlay').classList.remove('open');
  }

  // theme
  setTheme(state.theme);
  $('#theme-btn').addEventListener('click', () => {
    setTheme(state.theme === 'light' ? 'dark' : 'light');
    if (state.view === 'graph') requestAnimationFrame(drawGraphEdges);
    if (state.view === 'settings') requestAnimationFrame(drawDeviceEdges);
  });

  // view switching
  $$('[data-view]').forEach(el => el.addEventListener('click', (event) => {
    if (event.target.closest('[data-close-tab]')) return;
    const view = el.dataset.view;
    if (view === 'note') {
      const id = el.dataset.noteTitle === 'Café sources' ? 'cafe' : 'grid';
      setCenterNote(id);
      $$('.tab').forEach(t => t.classList.toggle('active', t === el));
    }
    if (state.sideOpen) closeSideEditor();
    setView(view);
  }));

  // tabs close
  $$('[data-close-tab]').forEach(btn => btn.addEventListener('click', (event) => {
    event.stopPropagation();
    const tab = btn.closest('.tab');
    if (!tab) return;
    const wasActive = tab.classList.contains('active');
    tab.remove();
    if (wasActive) {
      const next = $('.tab');
      if (next) next.click();
      else setView('note');
    }
    toast('Tab closed.');
  }));
  $('#tab-add').addEventListener('click', () => {
    toast('New note tabs are planned; the current draft keeps four tabs.');
  });

  // graph interactions
  $$('.gnode').forEach(node => {
    node.addEventListener('mouseenter', () => showGraphTip(node));
    node.addEventListener('mouseleave', () => hideGraphTip());
    node.addEventListener('focus', () => showGraphTip(node));
    node.addEventListener('blur', () => hideGraphTip());
    node.addEventListener('click', () => {
      if (graphSim.suppressClick) return;
      hideGraphTip();
      openSideNote(node.dataset.node);
      highlightGraph(node.dataset.node);
    });
  });
  $('#graph-scope').addEventListener('click', (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    $$('#graph-scope button').forEach(b => b.classList.toggle('active', b === btn));
    state.graphScope = btn.dataset.scope;
    const hide = state.graphScope === 'local' ? ['sources', 'people', 'weather', 'daily'] : [];
    $$('.gnode').forEach(n => n.classList.toggle('is-hidden', hide.includes(n.dataset.node)));
    graphSim.nodes.forEach(n => { n.hidden = n.el.classList.contains('is-hidden'); });
    graphSim.alpha = Math.max(graphSim.alpha, .4);
    requestAnimationFrame(drawGraphEdges);
  });
  function graphZoom(delta) {
    state.graphZoom = Math.max(.6, Math.min(1.35, state.graphZoom + delta));
    $('#graph-inner').style.setProperty('--gz', state.graphZoom);
    $('#graph-zoom-label').textContent = `${Math.round(state.graphZoom * 100)}%`;
    requestAnimationFrame(drawGraphEdges);
  }
  $('#graph-in2').addEventListener('click', () => graphZoom(.08));
  $('#graph-out2').addEventListener('click', () => graphZoom(-.08));
  $('#graph-fit').addEventListener('click', () => { state.graphZoom = 1; $('#graph-inner').style.setProperty('--gz', 1); $('#graph-zoom-label').textContent = '100%'; requestAnimationFrame(drawGraphEdges); });
  $('#graph-fit2').addEventListener('click', () => { state.graphZoom = 1; $('#graph-inner').style.setProperty('--gz', 1); $('#graph-zoom-label').textContent = '100%'; requestAnimationFrame(drawGraphEdges); });

  // canvas
  $$('.cvcard').forEach(card => card.addEventListener('click', () => {
    openSideNote(card.dataset.note);
    $$('.cvcard').forEach(c => c.classList.toggle('selected', c === card));
  }));
  function canvasZoom(delta) {
    state.canvasZoom = Math.max(.7, Math.min(1.3, state.canvasZoom + delta));
    $('#canvas-inner').style.setProperty('--cz', state.canvasZoom);
    $('#canvas-label').textContent = `${Math.round(state.canvasZoom * 100)}%`;
    requestAnimationFrame(drawCanvasEdges);
  }
  $('#canvas-in').addEventListener('click', () => canvasZoom(.08));
  $('#canvas-out').addEventListener('click', () => canvasZoom(-.08));
  $('#canvas-fit').addEventListener('click', () => { state.canvasZoom = 1; $('#canvas-inner').style.setProperty('--cz', 1); $('#canvas-label').textContent = '100%'; requestAnimationFrame(drawCanvasEdges); });

  // side editor
  $('#side-close').addEventListener('click', closeSideEditor);
  $$('.ctxpane.side .tbtn').forEach(btn => btn.addEventListener('click', () => toast('Formatting in the side editor is a WYSIWYG mock.')));

  // AI chat dock (thin bar when closed -> panel in the bottom-right when open)
  function openChat(open) {
    const ai = $('#ai');
    if (!ai) return;
    if (open && app.classList.contains('ctx-collapsed')) app.classList.remove('ctx-collapsed');
    ai.classList.toggle('open', open);
    $('#ai-bar')?.setAttribute('aria-expanded', String(open));
    if (open) setTimeout(() => $('#ai-field')?.focus(), 40);
  }
  $('#ai-bar').addEventListener('click', () => openChat(true));
  $('#ai-min').addEventListener('click', () => openChat(false));
  $('#ai-close').addEventListener('click', () => openChat(false));
  function aiAppend(kind, text) {
    const box = $('.ai-msgs');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `ai-msg ${kind}`;
    if (kind === 'agent') {
      el.innerHTML = '<b>Hermes</b><br>';
      el.appendChild(document.createTextNode(text));
    } else {
      el.textContent = text;
    }
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
  }
  function sendAi() {
    const field = $('#ai-field');
    if (!field) return;
    const text = field.value.trim();
    if (!text) { toast('Type a message for Hermes first.'); return; }
    aiAppend('user', text);
    field.value = '';
    setTimeout(() => aiAppend('agent', 'This is a mock reply — the chat dock is wired, the agent is not.'), 420);
  }
  $('#ai-send').addEventListener('click', sendAi);
  $('#ai-field').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendAi(); } });

  // right context panel collapse
  function setCtxCollapsed(collapsed) {
    app.classList.toggle('ctx-collapsed', collapsed);
    if (!collapsed) requestAnimationFrame(drawGraphEdges);
  }
  $('#ctx-collapse').addEventListener('click', () => setCtxCollapsed(true));
  $('#ctx-expand').addEventListener('click', () => setCtxCollapsed(false));
  $('#ctx-rail-ai').addEventListener('click', () => { setCtxCollapsed(false); openChat(true); });

  // explorer
  $$('[data-explorer]').forEach(btn => btn.addEventListener('click', () => setExplorer(btn.dataset.explorer)));
  // base
  $$('[data-base-view]').forEach(btn => btn.addEventListener('click', () => setBaseView(btn.dataset.baseView)));
  // tasks
  $$('.tcheck').forEach(check => check.addEventListener('click', () => {
    check.classList.toggle('done');
    const title = check.closest('.trow')?.querySelector('.ttl');
    if (title) title.classList.toggle('done', check.classList.contains('done'));
  }));
  // vault menu
  const vaultBtn = $('#vault-switch');
  const vaultMenu = $('#vault-menu');
  vaultBtn.addEventListener('click', () => {
    const open = vaultMenu.classList.toggle('open');
    vaultBtn.setAttribute('aria-expanded', String(open));
  });
  $$('.vmenu-item').forEach(item => item.addEventListener('click', () => {
    if (item.dataset.vault) {
      $('#vault-name').textContent = item.dataset.vault;
      $('#vault-sub').textContent = item.dataset.vault === 'Studio vault' ? 'Team vault' : 'Local vault';
      $$('.vmenu-item').forEach(i => i.classList.toggle('active', i === item));
      vaultMenu.classList.remove('open');
      vaultBtn.setAttribute('aria-expanded', 'false');
    }
  }));
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.vault-row') && !event.target.closest('#vault-menu')) {
      vaultMenu.classList.remove('open');
      vaultBtn.setAttribute('aria-expanded', 'false');
    }
  });
  // collapse
  $('#collapse-side').addEventListener('click', () => {
    app.classList.toggle('rail');
    $('#collapse-side').setAttribute('title', app.classList.contains('rail') ? 'Expand sidebar' : 'Collapse sidebar');
  });
  // settings
  $('#settings-close').addEventListener('click', () => setView(state.previousView === 'settings' ? 'note' : state.previousView));
  $('#sync-now').addEventListener('click', () => {
    toast('Sync queued for all five devices.');
    $$('#device-edges path').forEach(p => p.classList.add('de-on'));
    setTimeout(() => $$('#device-edges path').forEach(p => p.classList.remove('de-on')), 1400);
  });
  $$('.device').forEach(btn => btn.addEventListener('click', () => selectDevice(btn.dataset.device)));
  $('#dev-remove').addEventListener('click', () => {
    const name = deviceData[state.selectedDevice]?.name || 'Device';
    toast(`${name} would be removed from the mesh.`);
  });
  // grid overlay
  $('#grid-close').addEventListener('click', closeGrid);
  $('.grid-wrap').addEventListener('scroll', (event) => {
    const wrap = event.currentTarget;
    if (wrap.scrollTop + wrap.clientHeight > wrap.scrollHeight - 220) growGrid(0, 40);
    if (wrap.scrollLeft + wrap.clientWidth > wrap.scrollWidth - 260) growGrid(6, 0);
  });
  const GRID_COLS = 26, GRID_ROWS = 64, GRID_MAX_COLS = 52, GRID_MAX_ROWS = 512;
  function gridCol(i) {
    let n = i + 1, out = '';
    while (n > 0) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); }
    return out;
  }
  function growGrid(addCols = 0, addRows = 0) {
    const table = $('#data-grid');
    if (!table) return;
    const headRow = table.tHead.rows[0];
    const body = table.tBodies[0];
    const haveCols = headRow.children.length - 1;
    const cols = Math.min(haveCols + addCols, GRID_MAX_COLS);
    for (let c = haveCols; c < cols; c++) {
      const th = document.createElement('th');
      th.textContent = gridCol(c);
      headRow.appendChild(th);
    }
    if (cols > haveCols) {
      [...body.rows].forEach(tr => {
        for (let c = tr.children.length - 1; c < cols; c++) {
          const td = document.createElement('td');
          td.contentEditable = 'true';
          tr.appendChild(td);
        }
      });
    }
    const rows = Math.min(body.rows.length + addRows, GRID_MAX_ROWS);
    for (let r = body.rows.length + 1; r <= rows; r++) {
      const tr = document.createElement('tr');
      const rn = document.createElement('td');
      rn.className = 'rownum';
      rn.textContent = r;
      tr.appendChild(rn);
      for (let c = 0; c < cols; c++) {
        const td = document.createElement('td');
        td.contentEditable = 'true';
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
  }
  function extendGrid() {
    const table = $('#data-grid');
    if (!table || table.dataset.extended) return;
    growGrid(GRID_COLS - (table.tHead.rows[0].children.length - 1), GRID_ROWS - table.tBodies[0].rows.length);
    table.dataset.extended = '1';
  }
  $('#data-grid').addEventListener('focusin', (event) => {
    const cell = event.target.closest('td[contenteditable]');
    if (!cell) return;
    $$('#data-grid td.cell-selected').forEach(c => c.classList.remove('cell-selected'));
    cell.classList.add('cell-selected');
    const row = cell.parentElement;
    const col = [...row.children].indexOf(cell);
    const name = `${gridCol(col - 1)}${row.children[0]?.textContent || ''}`;
    $('#grid-namebox').textContent = name;
    $('#grid-formula').value = cell.textContent;
    $('#grid-cell-status').textContent = `${name} · ${cell.textContent.trim() === '' ? 'empty' : 'text'}`;
  });
  $('#data-grid').addEventListener('input', (event) => {
    const cell = event.target.closest('td[contenteditable]');
    if (cell) $('#grid-formula').value = cell.textContent;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if ($('#grid-overlay').classList.contains('open')) closeGrid();
      else if ($('#ai')?.classList.contains('open')) openChat(false);
      else if (state.sideOpen) closeSideEditor();
      else if (state.view === 'settings') setView(state.previousView === 'settings' ? 'note' : state.previousView);
      else if (vaultMenu.classList.contains('open')) vaultMenu.classList.remove('open');
    }
  });
  // generic mock actions
  document.addEventListener('click', (event) => {
    const gridBtn = event.target.closest('.table-open');
    if (gridBtn) {
      openGrid(gridBtn.dataset.gridTitle, gridBtn.dataset.gridFile);
      return;
    }
    const t = event.target.closest('[data-toast]');
    if (!t) return;
    toast(t.dataset.toast);
  });
  // toolbar mock
  $$('.editor-toolbar .tbtn').forEach(btn => {
    if (btn.id === 'width-toggle') return;
    btn.addEventListener('click', () => toast('Formatting is a WYSIWYG mock in this draft.'));
  });
  $('#width-toggle').addEventListener('click', () => {
    body.classList.toggle('full-width');
    $('#width-toggle').classList.toggle('active', body.classList.contains('full-width'));
    toast(body.classList.contains('full-width') ? 'Full-width reading mode.' : 'Comfortable reading width.');
  });

  // query state for review screenshots
  const qView = params.get('view');
  if (['note', 'graph', 'canvas', 'base', 'tasks', 'settings'].includes(qView)) setView(qView);
  else setView('note');
  const qBase = params.get('base');
  if (qBase) setBaseView(qBase);
  const qNote = params.get('note');
  if (qNote && ['graph', 'canvas'].includes(state.view)) openSideNote(qNote);
  if (params.get('grid') === '1') setTimeout(() => openGrid('fault_ride_through.csv', 'fault_ride_through.csv'), 60);
  if (params.get('ai') === '1') setTimeout(() => openChat(true), 120);
  if (params.get('ctx') === 'collapsed') setCtxCollapsed(true);
  if (params.get('scroll') === '1') setTimeout(() => { $('#editor-scroll').scrollTop = 520; }, 80);

  // sky + edges after layout/fonts
  makeSky($('#graph-stars'), $('#graph-snow'), 150);
  makeSky($('#device-stars'), $('#device-snow'), 58);
  window.addEventListener('resize', () => requestAnimationFrame(() => { drawGraphEdges(); drawCanvasEdges(); drawDeviceEdges(); }));
  document.fonts?.ready.then(() => {
    drawGraphEdges();
    drawCanvasEdges();
    drawDeviceEdges();
  });
  requestAnimationFrame(() => {
    drawGraphEdges();
    drawCanvasEdges();
    drawDeviceEdges();
    if (state.view === 'settings') selectDevice(state.selectedDevice);
  });
})();
