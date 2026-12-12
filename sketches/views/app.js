(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const state = {
    view: 'graph',
    graph: { zoom: 1, selected: 'grid', scope: 'global', types: { explicit: true, semantic: true, tag: true, ghost: true }, archived: false },
    canvas: { zoom: 1 },
  };

  const toastEl = $('#toast');
  let toastTimer;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  $$('[data-toast]').forEach((el) => {
    el.addEventListener('click', (event) => {
      if (el.dataset.view) return;
      event.preventDefault();
      toast(el.dataset.toast);
    });
  });

  /* ---------- shell ---------- */
  const titles = {
    graph: { crumb: 'Graph', title: 'Graph' },
    tasks: { crumb: 'Tasks', title: 'Tasks' },
    base: { crumb: 'Projects', title: 'Projects' },
    canvas: { crumb: 'Grid stability.canvas', title: 'Grid stability' },
  };

  function setView(view) {
    if (!titles[view]) return;
    state.view = view;
    $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
    $$('[data-view]').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
    $$('.ctx').forEach((el) => el.classList.toggle('hidden', el.id !== `ctx-${view}`));
    $('#right').classList.remove('hidden');
    $('#ctx-reopen').style.display = 'none';
    $('#main').classList.toggle('editor-open', view === 'graph');
    if (view === 'graph') {
      $('#geditor').style.display = '';
      $('#gfilters').classList.remove('active');
    }
    $('#crumb').textContent = titles[view].crumb;
    if (view === 'graph') requestAnimationFrame(() => { renderGraphEdges(); fitGraph(); });
    if (view === 'canvas') requestAnimationFrame(() => { renderCanvasEdges(); fitCanvas(); });
  }

  $$('[data-view]').forEach((el) => el.addEventListener('click', () => setView(el.dataset.view)));

  $('#toggle-side').addEventListener('click', () => $('#side').classList.toggle('rail'));
  $('#open-cmd').addEventListener('click', () => toast('Command palette lives in the note shell.'));

  $$('#theme button').forEach((button) => {
    button.addEventListener('click', () => {
      const theme = button.dataset.theme;
      document.body.dataset.theme = theme;
      $$('#theme button').forEach((item) => item.classList.toggle('active', item === button));
    });
  });

  $$('[data-close-ctx]').forEach((button) => {
    button.addEventListener('click', () => {
      $('#right').classList.add('hidden');
      $('#ctx-reopen').style.display = '';
    });
  });
  $('#ctx-reopen').addEventListener('click', () => {
    $('#right').classList.remove('hidden');
    $('#ctx-reopen').style.display = 'none';
    if (state.view === 'graph') {
      $('#main').classList.add('editor-open');
      $('#geditor').style.display = '';
      $('#gfilters').classList.remove('active');
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $('#right').classList.add('hidden');
      $('#ctx-reopen').style.display = '';
    }
  });

  /* ---------- graph ---------- */
  const graphStage = $('#graph-stage');
  const graphSvg = $('#graph-edges');
  const graphViewport = $('#graph-viewport');
  const graphTip = $('#graph-tip');
  const graphEdges = [
    { from: 'grid', to: 'switch', type: 'explicit' },
    { from: 'grid', to: 'cafe', type: 'explicit' },
    { from: 'grid', to: 'reserve', type: 'semantic' },
    { from: 'grid', to: 'daily', type: 'explicit' },
    { from: 'grid', to: 'old', type: 'semantic' },
    { from: 'grid', to: 'ghost', type: 'ghost' },
    { from: 'grid', to: 'tag-energy', type: 'tag' },
    { from: 'grid', to: 'tag-grid', type: 'tag' },
    { from: 'switch', to: 'fault', type: 'explicit' },
    { from: 'reserve', to: 'old', type: 'semantic' },
    { from: 'cafe', to: 'tag-energy', type: 'tag' },
  ];

  const noteData = {
    grid: {
      tags: [['energy', 'sand'], ['grid', 'slate'], ['research', 'teal']],
      peek: '<p>Solar covers most of the midday load now, but the evening ramp is getting steeper every year.</p><p>Inertia is no longer a by-product of generation; it has to be bought.</p>',
      body: '<p class="lede">Solar covers most of the midday load now, but the evening ramp is getting steeper every year. The question is not whether the grid stays stable — it is what it costs to keep it stable when inverters replace spinning mass.</p><p>Notes from the Café sources conversation, extended with the 2025 fault-ride-through data. <mark>Inertia is no longer a by-product of generation; it has to be bought.</mark> That changes who pays for frequency control.</p><h2>Open questions</h2><ul class="tasks"><li><span class="box done"></span><span>Pull the 2025 fault-ride-through table into the vault</span></li><li><span class="box"></span><span>Compare reserve prices with the 2019 baseline</span></li></ul>',
      editor: '# Grid stability under a high PV share\n\nSolar covers most of the midday load now, but the evening ramp is getting steeper every year.\n\nInertia is no longer a by-product of generation; it has to be bought. That changes who pays for frequency control.\n\n## Open questions\n\n- [x] Pull the 2025 fault-ride-through table into the vault\n- [ ] Compare reserve prices with the 2019 baseline',
      meta: 'Research · 412 words',
    },
    switch: {
      tags: [['panels', 'slate'], ['hardware', 'moss']],
      peek: '<p>The working handbook for panel layout, feeders, labelling and handover.</p><p>Eight links point here, mostly from project notes.</p>',
      body: '<p class="lede">The working handbook for panel layout, feeders, labelling and handover.</p><p>Each section ends with the drawing revision it was checked against, so a field change can be traced back to the panel schedule.</p><h2>Handover</h2><p>Photograph the labels before the panel leaves the workshop.</p>',
      editor: '# Switchboard handbook\n\nThe working handbook for panel layout, feeders, labelling and handover.\n\n## Handover\n\nPhotograph the labels before the panel leaves the workshop.',
      meta: 'Project · 286 words',
    },
    cafe: {
      tags: [['sources', 'slate'], ['energy', 'sand']],
      peek: '<p>Paper, report and article links collected for the grid stability chapter.</p><p>Four links, with the ENTSO-E methodology still unresolved.</p>',
      body: '<p class="lede">Paper, report and article links collected for the grid stability chapter.</p><p>The folder is intentionally flat: the source type lives in frontmatter, not in another level of folders.</p>',
      editor: '# Café sources\n\nPaper, report and article links collected for the grid stability chapter.\n\n- Kundur 1994\n- ENTSO-E 2024',
      meta: 'Source · 96 words',
    },
    reserve: {
      tags: [['market', 'sand'], ['research', 'teal']],
      peek: '<p>The 10-minute reserve market is the real constraint on the evening ramp.</p><p>Prices are compared with the 2019 baseline.</p>',
      body: '<p class="lede">The 10-minute reserve market is the real constraint on the evening ramp.</p><p>The note collects price bands, procurement windows and the difference between capacity and reserve payments.</p>',
      editor: '# Reserve market notes\n\nThe 10-minute reserve market is the real constraint on the evening ramp.\n\nCompare prices with the 2019 baseline.',
      meta: 'Research · 208 words',
    },
    daily: {
      tags: [['daily', 'sand']],
      peek: '<p>Morning pages, three open tasks and a link back to the grid stability draft.</p>',
      body: '<p class="lede">Morning pages, three open tasks and a link back to the grid stability draft.</p><p>The daily note is the place where tasks are allowed to stay checkboxes; they are not project rows.</p>',
      editor: '# Daily · Dec 6\n\n- [ ] Compare reserve prices\n- [ ] Ask Hermes for ENTSO-E methodology',
      meta: 'Daily · 74 words',
    },
    old: {
      tags: [['archive', 'slate'], ['survey', 'sand']],
      peek: '<p>An earlier survey kept for provenance. It is archived, not deleted.</p>',
      body: '<p class="lede">An earlier survey kept for provenance. It is archived, not deleted.</p><p>Semantic edges still point here; the archived state is visible on the node and in the hover card.</p>',
      editor: '# Old survey\n\nArchived source. Kept for provenance.',
      meta: 'Archived · 61 words',
    },
    fault: {
      tags: [['tests', 'moss'], ['research', 'teal']],
      peek: '<p>Fault ride-through measurements from the 2025 inverter campaign.</p>',
      body: '<p class="lede">Fault ride-through measurements from the 2025 inverter campaign.</p><p>The table is the evidence behind the inertia claim in the central note.</p>',
      editor: '# Fault ride-through\n\nMeasurements from the 2025 inverter campaign.',
      meta: 'Research · 133 words',
    },
    ghost: {
      tags: [],
      peek: '<p>An unresolved wikilink. No note exists yet; the graph keeps the target as a ghost node.</p>',
      body: '<p class="lede">An unresolved wikilink. No note exists yet; the graph keeps the target as a ghost node.</p><p>Create the note, or point the link somewhere else.</p>',
      editor: 'Unresolved link: [[ENTSO-E methodology]]',
      meta: 'Unresolved · 0 words',
    },
    'tag-energy': {
      tags: [],
      peek: '<p>A tag node, not a note. It groups the notes that carry <code>#energy</code>.</p>',
      body: '<p class="lede">A tag node, not a note. It groups the notes that carry <code>#energy</code>.</p>',
      editor: '#energy',
      meta: 'Tag · 34 notes',
    },
    'tag-grid': {
      tags: [],
      peek: '<p>A tag node, not a note. It groups the notes that carry <code>#grid</code>.</p>',
      body: '<p class="lede">A tag node, not a note. It groups the notes that carry <code>#grid</code>.</p>',
      editor: '#grid',
      meta: 'Tag · 18 notes',
    },
  };

  const graphNode = (id) => graphStage.querySelector(`.gdot[data-id="${id}"]`);

  function graphNodeVisible(node) {
    if (!node || node.classList.contains('is-hidden')) return false;
    if (node.dataset.far === '1' && state.graph.scope === 'local') return false;
    if (node.classList.contains('archived') && !state.graph.archived) return false;
    if (node.dataset.type === 'Tag' && !state.graph.types.tag) return false;
    return true;
  }

  function applyGraphVisibility() {
    $$('.gdot', graphStage).forEach((node) => {
      let hide = false;
      if (node.dataset.far === '1' && state.graph.scope === 'local') hide = true;
      if (node.classList.contains('archived') && !state.graph.archived) hide = true;
      if (node.dataset.type === 'Tag' && !state.graph.types.tag) hide = true;
      node.classList.toggle('is-hidden', hide);
    });
  }

  function renderGraphEdges() {
    if (!graphSvg) return;
    graphSvg.innerHTML = '';
    graphEdges.forEach((edge) => {
      if (!state.graph.types[edge.type]) return;
      const a = graphNode(edge.from);
      const b = graphNode(edge.to);
      if (!graphNodeVisible(a) || !graphNodeVisible(b)) return;
      const x1 = a.offsetLeft;
      const y1 = a.offsetTop;
      const x2 = b.offsetLeft;
      const y2 = b.offsetTop;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${x1} ${y1} C${x1 + dx * 0.35} ${y1 + dy * 0.12}, ${x2 - dx * 0.35} ${y2 - dy * 0.12}, ${x2} ${y2}`);
      path.setAttribute('class', `eg-${edge.type}`);
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      graphSvg.appendChild(path);
    });
    highlightGraph(state.graph.selected, false);
  }

  function highlightGraph(id, dim) {
    if (!id) return;
    const connected = new Set([id]);
    graphEdges.forEach((edge) => {
      if (edge.from === id) connected.add(edge.to);
      if (edge.to === id) connected.add(edge.from);
    });
    $$('.gdot', graphStage).forEach((node) => {
      const active = connected.has(node.dataset.id);
      node.classList.toggle('is-dim', dim && !active);
    });
    $$('#graph-edges path').forEach((path) => {
      const active = path.dataset.from === id || path.dataset.to === id;
      path.classList.toggle('eg-active', active);
      path.classList.toggle('eg-dim', dim && !active);
    });
  }

  function clearGraphHighlight() {
    $$('.gdot', graphStage).forEach((node) => node.classList.remove('is-dim'));
    $$('#graph-edges path').forEach((path) => path.classList.remove('eg-active', 'eg-dim'));
  }

  function showGraphTip(node) {
    if (!graphTip) return;
    const body = $('.graph-body');
    if (!body) return;
    const rect = node.getBoundingClientRect();
    const area = body.getBoundingClientRect();
    graphTip.innerHTML = `<b>${node.dataset.title}</b><span class="p">${node.dataset.path}</span><div class="m"><span>${node.dataset.type}</span><span>${node.dataset.links} links</span><span>${node.dataset.similar} similar</span></div><div class="hint">Click to edit</div>`;
    graphTip.hidden = false;
    const width = 215;
    let left = rect.left - area.left - 10;
    let top = rect.top - area.top - 108;
    if (top < 8) top = rect.bottom - area.top + 10;
    if (left + width > area.width - 8) left = area.width - width - 8;
    if (left < 8) left = 8;
    graphTip.style.left = `${left}px`;
    graphTip.style.top = `${top}px`;
  }

  function hideGraphTip() {
    if (graphTip) graphTip.hidden = true;
  }

  function selectGraphNode(node) {
    if (!node) return;
    state.graph.selected = node.dataset.id;
    $$('.gdot', graphStage).forEach((item) => item.classList.toggle('selected', item === node));
    const d = noteData[node.dataset.id] || {};
    $('#se-title').textContent = node.dataset.title || '';
    $('#se-path').textContent = node.dataset.path || '';
    $('#se-h1').textContent = node.dataset.title || '';
    $('#se-meta').textContent = d.meta || node.dataset.type || 'Note';
    $('#se-rev').textContent = `rev ${node.dataset.rev || '—'}`;
    $('#se-tags').innerHTML = (d.tags || []).map(([label, tone]) => `<span class="tag ${tone}">${label}</span>`).join('');
    $('#se-prose').innerHTML = d.body || '<p>No preview yet.</p>';
    $('#geditor').style.display = '';
    $('#gfilters').classList.remove('active');
    $('#right').classList.remove('hidden');
    $('#main').classList.add('editor-open');
    $('#ctx-reopen').style.display = 'none';
    setSideMode('edit');
    highlightGraph(node.dataset.id, false);
  }

  function setSideMode(mode) {
    const editing = mode === 'edit';
    $('#geditor').classList.toggle('editing', editing);
    $('#se-toolbar').hidden = !editing;
    $$('#se-mode button').forEach((button) => button.classList.toggle('active', button.dataset.smode === mode));
  }

  function setNoteMode(mode) {
    const editing = mode === 'edit';
    $('#view-note').classList.toggle('editing', editing);
    $('#note-toolbar').hidden = !editing;
    $$('#note-mode button').forEach((button) => button.classList.toggle('active', button.dataset.nmode === mode));
  }

  function openNote(edit = false) {
    const id = state.graph.selected || 'grid';
    const node = graphNode(id);
    if (!node) return;
    const d = noteData[id] || {};
    $('#note-title').textContent = node.dataset.title || '';
    $('#note-path').textContent = node.dataset.path || '';
    $('#note-h1').textContent = node.dataset.title || '';
    $('#note-meta').textContent = d.meta || node.dataset.type || 'Note';
    $('#note-rev').textContent = `rev ${node.dataset.rev || '—'}`;
    $('#note-tags').innerHTML = (d.tags || []).map(([label, tone]) => `<span class="tag ${tone}">${label}</span>`).join('');
    $('#note-prose').innerHTML = d.body || '<p>No preview yet.</p>';
    $$('.view').forEach((view) => view.classList.toggle('active', view.id === 'view-note'));
    $$('[data-view]').forEach((el) => el.classList.toggle('active', el.dataset.view === 'graph'));
    $$('.ctx').forEach((el) => el.classList.toggle('hidden', el.id !== 'ctx-graph'));
    $('#right').classList.add('hidden');
    $('#ctx-reopen').style.display = 'none';
    $('#crumb').textContent = node.dataset.title;
    hideGraphTip();
    setNoteMode(edit ? 'edit' : 'read');
  }

  function applyGraphZoom() {
    if (!graphStage) return;
    graphStage.style.setProperty('--gs', state.graph.zoom);
    $('#graph-zoom').textContent = `${Math.round(state.graph.zoom * 100)}%`;
  }

  function fitGraph() {
    if (!graphViewport || state.view !== 'graph') return;
    const width = graphViewport.clientWidth - 48;
    const height = graphViewport.clientHeight - 48;
    const scale = Math.min(width / 760, height / 620);
    state.graph.zoom = Math.max(0.55, Math.min(1.12, scale));
    applyGraphZoom();
  }

  $('#graph-in').addEventListener('click', () => {
    state.graph.zoom = Math.min(1.35, state.graph.zoom + 0.08);
    applyGraphZoom();
  });
  $('#graph-out').addEventListener('click', () => {
    state.graph.zoom = Math.max(0.5, state.graph.zoom - 0.08);
    applyGraphZoom();
  });
  $('#graph-fit').addEventListener('click', fitGraph);
  $('#graph-fit2').addEventListener('click', fitGraph);

  $$('#graph-scope button').forEach((button) => {
    button.addEventListener('click', () => {
      state.graph.scope = button.dataset.scope;
      $$('#graph-scope button').forEach((item) => item.classList.toggle('active', item === button));
      applyGraphVisibility();
      renderGraphEdges();
    });
  });

  $$('[data-etype]').forEach((button) => {
    button.addEventListener('click', () => {
      button.classList.toggle('on');
      state.graph.types[button.dataset.etype] = button.classList.contains('on');
      applyGraphVisibility();
      renderGraphEdges();
    });
  });

  $('#show-archived').addEventListener('click', () => {
    state.graph.archived = !state.graph.archived;
    $('#show-archived').classList.toggle('on', state.graph.archived);
    applyGraphVisibility();
    renderGraphEdges();
  });

  $('#sim-floor').addEventListener('input', (event) => {
    $('#sim-val').textContent = (Number(event.target.value) / 100).toFixed(2);
  });

  $('#graph-filters').addEventListener('click', () => {
    $$('.ctx').forEach((el) => el.classList.toggle('hidden', el.id !== 'ctx-graph'));
    $('#right').classList.remove('hidden');
    $('#ctx-reopen').style.display = 'none';
    $('#main').classList.remove('editor-open');
    $('#geditor').style.display = 'none';
    $('#gfilters').classList.add('active');
  });

  function renderGraphEdges() {
    if (!graphSvg) return;
    graphSvg.innerHTML = '';
    graphEdges.forEach((edge) => {
      if (!state.graph.types[edge.type]) return;
      const a = graphNode(edge.from);
      const b = graphNode(edge.to);
      if (!graphNodeVisible(a) || !graphNodeVisible(b)) return;
      const x1 = a.offsetLeft;
      const y1 = a.offsetTop;
      const x2 = b.offsetLeft;
      const y2 = b.offsetTop;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${x1} ${y1} C${x1 + dx * 0.35} ${y1 + dy * 0.12}, ${x2 - dx * 0.35} ${y2 - dy * 0.12}, ${x2} ${y2}`);
      path.setAttribute('class', `eg-${edge.type}`);
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      graphSvg.appendChild(path);
    });
    highlightGraph(state.graph.selected, false);
  }

  function highlightGraph(id, dim) {
    if (!id) return;
    const connected = new Set([id]);
    graphEdges.forEach((edge) => {
      if (edge.from === id) connected.add(edge.to);
      if (edge.to === id) connected.add(edge.from);
    });
    $$('.gdot', graphStage).forEach((node) => {
      const active = connected.has(node.dataset.id);
      node.classList.toggle('is-dim', dim && !active);
    });
    $$('#graph-edges path').forEach((path) => {
      const active = path.dataset.from === id || path.dataset.to === id;
      path.classList.toggle('eg-active', active);
      path.classList.toggle('eg-dim', dim && !active);
    });
  }

  function clearGraphHighlight() {
    $$('.gdot', graphStage).forEach((node) => node.classList.remove('is-dim'));
    $$('#graph-edges path').forEach((path) => path.classList.remove('eg-active', 'eg-dim'));
  }

  function showGraphTip(node) {
    if (!graphTip) return;
    const body = $('.graph-body');
    if (!body) return;
    const rect = node.getBoundingClientRect();
    const area = body.getBoundingClientRect();
    graphTip.innerHTML = `<b>${node.dataset.title}</b><span class="p">${node.dataset.path}</span><div class="m"><span>${node.dataset.type}</span><span>${node.dataset.links} links</span><span>${node.dataset.similar} similar</span></div><div class="hint">Click to edit</div>`;
    graphTip.hidden = false;
    const width = 215;
    let left = rect.left - area.left - 10;
    let top = rect.top - area.top - 108;
    if (top < 8) top = rect.bottom - area.top + 10;
    if (left + width > area.width - 8) left = area.width - width - 8;
    if (left < 8) left = 8;
    graphTip.style.left = `${left}px`;
    graphTip.style.top = `${top}px`;
  }

  function hideGraphTip() {
    if (graphTip) graphTip.hidden = true;
  }

  function selectGraphNode(node) {
    if (!node) return;
    state.graph.selected = node.dataset.id;
    $$('.gdot', graphStage).forEach((item) => item.classList.toggle('selected', item === node));
    const d = noteData[node.dataset.id] || {};
    $('#se-title').textContent = node.dataset.title || '';
    $('#se-path').textContent = node.dataset.path || '';
    $('#se-h1').textContent = node.dataset.title || '';
    $('#se-meta').textContent = d.meta || node.dataset.type || 'Note';
    $('#se-rev').textContent = `rev ${node.dataset.rev || '—'}`;
    $('#se-tags').innerHTML = (d.tags || []).map(([label, tone]) => `<span class="tag ${tone}">${label}</span>`).join('');
    $('#se-prose').innerHTML = d.body || '<p>No preview yet.</p>';
    $('#geditor').style.display = '';
    $('#gfilters').classList.remove('active');
    $('#right').classList.remove('hidden');
    $('#main').classList.add('editor-open');
    $('#ctx-reopen').style.display = 'none';
    setSideMode('edit');
    highlightGraph(node.dataset.id, false);
  }

  function setSideMode(mode) {
    const editing = mode === 'edit';
    $('#geditor').classList.toggle('editing', editing);
    $('#se-toolbar').hidden = !editing;
    $$('#se-mode button').forEach((button) => button.classList.toggle('active', button.dataset.smode === mode));
  }

  function setNoteMode(mode) {
    const editing = mode === 'edit';
    $('#view-note').classList.toggle('editing', editing);
    $('#note-toolbar').hidden = !editing;
    $$('#note-mode button').forEach((button) => button.classList.toggle('active', button.dataset.nmode === mode));
  }

  function openNote(edit = false) {
    const id = state.graph.selected || 'grid';
    const node = graphNode(id);
    if (!node) return;
    const d = noteData[id] || {};
    $('#note-title').textContent = node.dataset.title || '';
    $('#note-path').textContent = node.dataset.path || '';
    $('#note-h1').textContent = node.dataset.title || '';
    $('#note-meta').textContent = d.meta || node.dataset.type || 'Note';
    $('#note-rev').textContent = `rev ${node.dataset.rev || '—'}`;
    $('#note-tags').innerHTML = (d.tags || []).map(([label, tone]) => `<span class="tag ${tone}">${label}</span>`).join('');
    $('#note-prose').innerHTML = d.body || '<p>No preview yet.</p>';
    $$('.view').forEach((view) => view.classList.toggle('active', view.id === 'view-note'));
    $$('[data-view]').forEach((el) => el.classList.toggle('active', el.dataset.view === 'graph'));
    $$('.ctx').forEach((el) => el.classList.toggle('hidden', el.id !== 'ctx-graph'));
    $('#right').classList.add('hidden');
    $('#ctx-reopen').style.display = 'none';
    $('#crumb').textContent = node.dataset.title;
    hideGraphTip();
    setNoteMode(edit ? 'edit' : 'read');
  }

  function applyGraphZoom() {
    if (!graphStage) return;
    graphStage.style.setProperty('--gs', state.graph.zoom);
    $('#graph-zoom').textContent = `${Math.round(state.graph.zoom * 100)}%`;
  }

  function fitGraph() {
    if (!graphViewport || state.view !== 'graph') return;
    const width = graphViewport.clientWidth - 48;
    const height = graphViewport.clientHeight - 48;
    const scale = Math.min(width / 760, height / 620);
    state.graph.zoom = Math.max(0.55, Math.min(1.12, scale));
    applyGraphZoom();
  }

  $('#graph-in').addEventListener('click', () => {
    state.graph.zoom = Math.min(1.35, state.graph.zoom + 0.08);
    applyGraphZoom();
  });
  $('#graph-out').addEventListener('click', () => {
    state.graph.zoom = Math.max(0.5, state.graph.zoom - 0.08);
    applyGraphZoom();
  });
  $('#graph-fit').addEventListener('click', fitGraph);
  $('#graph-fit2').addEventListener('click', fitGraph);

  $$('#graph-scope button').forEach((button) => {
    button.addEventListener('click', () => {
      state.graph.scope = button.dataset.scope;
      $$('#graph-scope button').forEach((item) => item.classList.toggle('active', item === button));
      applyGraphVisibility();
      renderGraphEdges();
    });
  });

  $$('[data-etype]').forEach((button) => {
    button.addEventListener('click', () => {
      button.classList.toggle('on');
      state.graph.types[button.dataset.etype] = button.classList.contains('on');
      applyGraphVisibility();
      renderGraphEdges();
    });
  });

  $('#show-archived').addEventListener('click', () => {
    state.graph.archived = !state.graph.archived;
    $('#show-archived').classList.toggle('on', state.graph.archived);
    applyGraphVisibility();
    renderGraphEdges();
  });

  $('#sim-floor').addEventListener('input', (event) => {
    $('#sim-val').textContent = (Number(event.target.value) / 100).toFixed(2);
  });

  $$('.gdot', graphStage).forEach((node) => {
    node.addEventListener('mouseenter', () => {
      highlightGraph(node.dataset.id, true);
      showGraphTip(node);
    });
    node.addEventListener('mouseleave', () => {
      hideGraphTip();
      clearGraphHighlight();
      highlightGraph(state.graph.selected, false);
    });
    node.addEventListener('click', () => {
      hideGraphTip();
      selectGraphNode(node);
    });
  });

  $('#se-expand').addEventListener('click', () => openNote(true));
  $('#se-close').addEventListener('click', () => { $('#right').classList.add('hidden'); $('#ctx-reopen').style.display = ''; });
  $$('#se-mode button').forEach((button) => {
    button.addEventListener('click', () => setSideMode(button.dataset.smode));
  });
  $('#note-back').addEventListener('click', () => setView('graph'));
  $$('#note-mode button').forEach((button) => {
    button.addEventListener('click', () => setNoteMode(button.dataset.nmode));
  });

/* ---------- tasks ---------- */
  function selectTask(row) {
    if (!row) return;
    $$('.trow').forEach((item) => item.classList.toggle('selected', item === row));
    const done = row.dataset.state === 'done';
    $('#task-kind').textContent = done ? 'Done task' : 'Open task';
    $('#task-title').textContent = row.dataset.title || '';
    $('#task-source').textContent = row.dataset.source || '';
    $('#task-due').textContent = row.dataset.due || 'No date';
    $('#task-folder').textContent = row.dataset.folder || '—';
    $('#task-tags').textContent = row.dataset.tags || '—';
    $('#task-line').textContent = row.dataset.line || '—';
    $('#task-done').textContent = done ? 'Reopen task' : 'Mark done';
    $('#task-agent-card').hidden = row.dataset.agent !== 'hermes';
    $$('#task-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.tpane === 'ttask'));
    $$('#ttask, #tfilters').forEach((pane) => pane.classList.toggle('active', pane.id === 'ttask'));
    $('#right').classList.remove('hidden');
    $('#ctx-reopen').style.display = 'none';
  }

  function toggleTask(row) {
    if (!row) return;
    const done = row.dataset.state !== 'done';
    row.dataset.state = done ? 'done' : 'open';
    row.classList.toggle('done', done);
    row.querySelector('.tcheck')?.classList.toggle('on', done);
    if (row.classList.contains('selected')) selectTask(row);
    toast(done ? 'Task completed.' : 'Task reopened.');
  }

  $('#task-list').addEventListener('click', (event) => {
    const row = event.target.closest('.trow');
    if (!row) return;
    if (event.target.closest('.tcheck')) {
      event.stopPropagation();
      toggleTask(row);
      return;
    }
    selectTask(row);
  });

  $('#task-done').addEventListener('click', () => {
    const row = $('.trow.selected');
    if (row) {
      toggleTask(row);
      selectTask(row);
    }
  });

  $$('#task-tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      $$('#task-tabs button').forEach((item) => item.classList.toggle('active', item === button));
      $$('#ttask, #tfilters').forEach((pane) => pane.classList.toggle('active', pane.id === button.dataset.tpane));
    });
  });

  $('#task-filters').addEventListener('click', () => {
    $('#right').classList.remove('hidden');
    $('#ctx-reopen').style.display = 'none';
    $('#ctx-tasks').classList.remove('hidden');
    $('#ctx-graph').classList.add('hidden');
    $('#ctx-base').classList.add('hidden');
    $('#ctx-canvas').classList.add('hidden');
    $$('#task-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.tpane === 'tfilters'));
    $$('#ttask, #tfilters').forEach((pane) => pane.classList.toggle('active', pane.id === 'tfilters'));
  });

  $('#task-show-done').addEventListener('click', () => {
    const on = !$('#task-show-done').classList.contains('on');
    $('#task-show-done').classList.toggle('on', on);
    $('.done-group').hidden = !on;
  });

  $('#task-new').addEventListener('click', () => $('#task-input').focus());
  function addTask() {
    const input = $('#task-input');
    const title = input.value.trim();
    if (!title) return;
    const group = $('.tgroup[data-group="none"]');
    if (!group) return;
    const row = document.createElement('button');
    row.className = 'trow';
    row.dataset.title = title;
    row.dataset.source = 'Inbox';
    row.dataset.folder = 'Inbox';
    row.dataset.due = 'No date';
    row.dataset.tags = 'inbox';
    row.dataset.state = 'open';
    row.dataset.line = '—';
    row.dataset.agent = '';
    const check = document.createElement('span');
    check.className = 'tcheck';
    const body = document.createElement('span');
    body.className = 'tbody';
    const b = document.createElement('b');
    b.textContent = title;
    const meta = document.createElement('span');
    meta.className = 'tmeta';
    meta.innerHTML = '<svg><use href="#i-inbox"/></svg>Inbox<i>·</i>Inbox<i>·</i><span class="tdue none">No date</span><span class="ttag">inbox</span>';
    body.append(b, meta);
    const right = document.createElement('span');
    right.className = 'tright';
    right.innerHTML = '<span class="tact"><svg><use href="#i-dots"/></svg></span>';
    row.append(check, body, right);
    group.appendChild(row);
    input.value = '';
    selectTask(row);
    toast('Task added to Inbox.');
  }
  $('#task-add-btn').addEventListener('click', addTask);
  $('#task-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addTask();
  });

  /* ---------- bases ---------- */
  $$('#base-mode button').forEach((button) => {
    button.addEventListener('click', () => {
      const isTable = button.dataset.bmode === 'table';
      $$('#base-mode button').forEach((item) => item.classList.toggle('active', item === button));
      $('#base-table-wrap').hidden = !isTable;
      $('#base-board').hidden = isTable;
    });
  });

  $$('#base-tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      $$('#base-tabs button').forEach((item) => item.classList.toggle('active', item === button));
      $$('#bview, #brow').forEach((pane) => pane.classList.toggle('active', pane.id === button.dataset.bpane));
    });
  });

  $$('.brow').forEach((row) => {
    row.addEventListener('click', () => {
      $$('.brow').forEach((item) => item.classList.remove('selected'));
      row.classList.add('selected');
      $('#row-title').textContent = row.dataset.title || '';
      $('#row-path').textContent = row.dataset.path || '';
      $('#row-status').textContent = row.dataset.status || '';
      $('#row-owner').textContent = row.dataset.owner || '';
      $('#row-due').textContent = row.dataset.due || '';
      $('#row-progress').textContent = row.dataset.progress || '';
      $('#row-tags').textContent = row.dataset.tags || '';
      $$('#base-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.bpane === 'brow'));
      $$('#bview, #brow').forEach((pane) => pane.classList.toggle('active', pane.id === 'brow'));
      $('#right').classList.remove('hidden');
      $('#ctx-reopen').style.display = 'none';
    });
  });

  /* ---------- canvas ---------- */
  const canvasStage = $('#canvas-stage');
  const canvasSvg = $('#canvas-edges');
  const canvasViewport = $('#canvas-viewport');
  const canvasEdges = [
    { from: 'cafe', to: 'grid', label: 'source' },
    { from: 'grid', to: 'switch', label: 'supports' },
    { from: 'switch', to: 'entso', label: 'cites' },
    { from: 'questions', to: 'grid', label: 'asks' },
    { from: 'entso', to: 'grid', label: 'source' },
    { from: 'reserve', to: 'grid', label: 'related' },
  ];

  const canvasCard = (id) => canvasStage.querySelector(`.ccard[data-card="${id}"]`);

  function renderCanvasEdges() {
    if (!canvasSvg) return;
    canvasSvg.innerHTML = '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 8 4 0 8Z" fill="var(--ink-2)" opacity=".45"/></marker></defs>';
    canvasEdges.forEach((edge) => {
      const a = canvasCard(edge.from);
      const b = canvasCard(edge.to);
      if (!a || !b) return;
      const x1 = a.offsetLeft + a.offsetWidth / 2;
      const y1 = a.offsetTop + a.offsetHeight / 2;
      const x2 = b.offsetLeft + b.offsetWidth / 2;
      const y2 = b.offsetTop + b.offsetHeight / 2;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${x1} ${y1} C${x1 + dx * 0.35} ${y1 + dy * 0.15}, ${x2 - dx * 0.35} ${y2 - dy * 0.15}, ${x2} ${y2}`);
      path.setAttribute('marker-end', 'url(#arrow)');
      canvasSvg.appendChild(path);
      if (edge.label) {
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', midX);
        text.setAttribute('y', midY - 4);
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('class', 'clabel');
        text.textContent = edge.label;
        canvasSvg.appendChild(text);
      }
    });
  }

  function applyCanvasZoom() {
    if (!canvasStage) return;
    canvasStage.style.setProperty('--cs', state.canvas.zoom);
    $('#canvas-zoom').textContent = `${Math.round(state.canvas.zoom * 100)}%`;
  }

  function fitCanvas() {
    if (!canvasViewport || state.view !== 'canvas') return;
    const width = canvasViewport.clientWidth - 70;
    const height = canvasViewport.clientHeight - 48;
    const scale = Math.min(width / 760, height / 620);
    state.canvas.zoom = Math.max(0.55, Math.min(1.12, scale));
    applyCanvasZoom();
  }

  $('#canvas-in').addEventListener('click', () => {
    state.canvas.zoom = Math.min(1.35, state.canvas.zoom + 0.08);
    applyCanvasZoom();
  });
  $('#canvas-out').addEventListener('click', () => {
    state.canvas.zoom = Math.max(0.5, state.canvas.zoom - 0.08);
    applyCanvasZoom();
  });
  $('#canvas-fit').addEventListener('click', fitCanvas);
  $('#canvas-fit2').addEventListener('click', fitCanvas);
  $('#canvas-fit3').addEventListener('click', fitCanvas);

  $$('#canvas-tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      $$('#canvas-tabs button').forEach((item) => item.classList.toggle('active', item === button));
      $$('#ccard, #ccanvas').forEach((pane) => pane.classList.toggle('active', pane.id === button.dataset.cpane));
    });
  });

  $$('.ccard').forEach((card) => {
    card.addEventListener('click', () => {
      $$('.ccard').forEach((item) => item.classList.remove('selected'));
      card.classList.add('selected');
      $('#card-type').textContent = card.dataset.type || 'Text';
      $('#card-type2').textContent = (card.dataset.type || 'Text').toLowerCase();
      $('#card-title').textContent = card.dataset.title || '';
      $('#card-path').textContent = card.dataset.path || '';
      $('#card-x').textContent = parseInt(card.style.left, 10);
      $('#card-y').textContent = parseInt(card.style.top, 10);
      $('#card-w').textContent = parseInt(card.style.width, 10);
      $('#card-h').textContent = parseInt(card.style.height, 10);
      $$('#canvas-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.cpane === 'ccard'));
      $$('#ccard, #ccanvas').forEach((pane) => pane.classList.toggle('active', pane.id === 'ccard'));
      $('#right').classList.remove('hidden');
      $('#ctx-reopen').style.display = 'none';
    });
  });

  $$('.csw').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      $$('.csw').forEach((item) => item.classList.remove('on'));
      swatch.classList.add('on');
      const selected = $('.ccard.selected');
      if (selected) selected.dataset.color = swatch.dataset.color;
    });
  });

  $$('#canvas-tool button').forEach((button) => {
    button.addEventListener('click', () => {
      $$('#canvas-tool button').forEach((item) => item.classList.toggle('active', item === button));
      toast(`Tool: ${button.dataset.tool}`);
    });
  });

  /* ---------- resize + boot ---------- */
  const resizeGraph = () => { if (state.view === 'graph') fitGraph(); };
  const resizeCanvas = () => { if (state.view === 'canvas') fitCanvas(); };
  if (window.ResizeObserver) {
    new ResizeObserver(resizeGraph).observe(graphViewport);
    new ResizeObserver(resizeCanvas).observe(canvasViewport);
  } else {
    window.addEventListener('resize', resizeGraph);
    window.addEventListener('resize', resizeCanvas);
  }

  document.fonts?.ready.then(() => {
    applyGraphVisibility();
    renderGraphEdges();
    renderCanvasEdges();
    fitGraph();
    if (document.fonts.check('16px Inter')) requestAnimationFrame(fitGraph);
  });

  applyGraphVisibility();
  renderGraphEdges();
  renderCanvasEdges();
  const startGraphNode = graphNode('grid');
  if (startGraphNode) selectGraphNode(startGraphNode);
  applyGraphZoom();
  applyCanvasZoom();
  requestAnimationFrame(() => { fitGraph(); fitCanvas(); });
})();
