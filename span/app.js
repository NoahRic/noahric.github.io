const STORAGE_KEY = 'spanels-ro-invite-v1';

const appState = {
  creds: null, // { api, token }
  data: null,
  activeTab: 'overview',
  historyHours: 1,
  historyPoints: [],
  scrubIndex: null,
  chartGeo: null,
  circuitFilter: 'all',
  circuitSort: 'power',
  circuitSearch: '',
  frozenCircuitOrder: [],
  openCircuit: null, // { panelId, circuitId, hours, data }
  trendsHours: 24,
  trendsData: null,
  ws: null,
  reconnectTimer: null,
};

// ---------------- Invite Parsing & Storage ----------------

function decodeBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return decodeURIComponent(escape(atob(padded)));
}

function parseInviteInput(raw) {
  if (!raw) return null;
  let candidate = String(raw).trim();
  const hashIdx = candidate.indexOf('#invite=');
  if (hashIdx >= 0) candidate = candidate.slice(hashIdx + 8);
  const qIdx = candidate.indexOf('invite=');
  if (qIdx >= 0) candidate = candidate.slice(qIdx + 7);
  candidate = candidate.split('&')[0].trim();
  if (!candidate) return null;
  try {
    const obj = JSON.parse(decodeBase64Url(candidate));
    if (obj && typeof obj.api === 'string' && typeof obj.token === 'string' && obj.api.startsWith('http') && obj.token.length >= 16) {
      return { api: obj.api.replace(/\/+$/, ''), token: obj.token.trim() };
    }
  } catch {}
  return null;
}

function loadSavedCreds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (obj?.api && obj?.token) return obj;
  } catch {}
  return null;
}

function saveCreds(creds) {
  appState.creds = creds;
  try {
    if (creds) localStorage.setItem(STORAGE_KEY, JSON.stringify(creds));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

// ---------------- Helpers ----------------

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtKw(w) {
  if (w == null || !Number.isFinite(w)) return '—';
  if (Math.abs(w) >= 1000) return `${(w / 1000).toFixed(2)} kW`;
  return `${Math.round(w)} W`;
}

function fmtCompactKw(w) {
  if (w == null || !Number.isFinite(w)) return '—';
  if (Math.abs(w) >= 1000) return `${(w / 1000).toFixed(1)} kW`;
  return `${Math.round(w)} W`;
}

function cleanName(name) {
  return String(name || '').replace(/\s*\r?\n\s*/g, ' · ').trim();
}

function fmtPriority(p) {
  if (p === 'NEVER') return 'Must Have';
  if (p === 'SOC_THRESHOLD') return 'Nice to Have';
  if (p === 'OFF_GRID') return 'Non-Essential';
  return 'Standard';
}

function panelBadge(panel, idx) {
  const s = panel?.shortLabel?.trim();
  return s || (idx === 1 ? 'P2' : 'P1');
}

function fmtRangeLabel(hours) {
  if (hours >= 8760) return '1y';
  if (hours >= 720) return '30d';
  if (hours >= 168) return '7d';
  return `${hours}h`;
}

function fmtShortTime(ts, isLast = false, hours = 24) {
  if (isLast && Math.abs(Date.now() - ts) < 180_000) return 'Now';
  const d = new Date(ts);
  if (hours > 24) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function fmtScrubTime(ts, hours = 24) {
  const d = new Date(ts);
  if (hours > 24) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function computeStats(pts) {
  if (!pts || pts.length === 0) return null;
  const vals = pts.map((p) => Math.max(0, Number(p.homeW) || 0));
  const sorted = [...vals].sort((a, b) => a - b);
  const meanW = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  let wh = 0;
  for (let i = 1; i < pts.length; i++) {
    const dtH = (pts[i].ts - pts[i - 1].ts) / 3_600_000;
    if (dtH > 0 && dtH < 12) wh += ((vals[i] + vals[i - 1]) / 2) * dtH;
  }
  const latestTs = pts[pts.length - 1].ts;
  const recent5 = pts.filter((p) => p.ts >= latestTs - 5 * 60_000).map((p) => Math.max(0, Number(p.homeW) || 0));
  const avg5W = recent5.length ? Math.round(recent5.reduce((a, b) => a + b, 0) / recent5.length) : meanW;
  return {
    count: pts.length,
    meanW,
    medianW: Math.round(percentile(sorted, 0.5)),
    p99W: Math.round(percentile(sorted, 0.99)),
    maxW: Math.round(sorted[sorted.length - 1]),
    minW: Math.round(sorted[0]),
    estKwh: wh / 1000,
    avg5W,
    deltaW: avg5W - meanW,
  };
}

// ---------------- Theme ----------------

function applyTheme(pref) {
  const next = pref === 'light' || pref === 'dark' ? pref : 'auto';
  try {
    if (next === 'auto') localStorage.removeItem('spanels-ro-theme');
    else localStorage.setItem('spanels-ro-theme', next);
  } catch {}
  if (next === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', next);
  const isLight = next === 'light' || (next === 'auto' && window.matchMedia?.('(prefers-color-scheme: light)').matches);
  document.getElementById('meta-theme-color')?.setAttribute('content', isLight ? '#f4f4f1' : '#0c0f13');
  if (appState.data) renderAll();
  if (appState.trendsData) renderTrends();
}

// ---------------- API & WebSocket ----------------

async function roFetch(path) {
  const creds = appState.creds;
  if (!creds) throw new Error('No invite configured');
  const res = await fetch(`${creds.api}${path}`, {
    headers: { Authorization: `Bearer ${creds.token}` },
  });
  if (res.status === 401 || res.status === 403) {
    handleRevoked('This invite link is invalid or has been revoked.');
    throw new Error('Unauthorized');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function handleRevoked(msg) {
  stopWs();
  saveCreds(null);
  appState.data = null;
  showGate(msg);
}

function showGate(errorMsg = '') {
  document.getElementById('app-shell').hidden = true;
  document.getElementById('gate-screen').hidden = false;
  const errEl = document.getElementById('gate-error');
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.hidden = false;
  } else {
    errEl.hidden = true;
  }
}

function showApp() {
  document.getElementById('gate-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;
}

function stopWs() {
  if (appState.reconnectTimer) {
    clearTimeout(appState.reconnectTimer);
    appState.reconnectTimer = null;
  }
  if (appState.ws) {
    try { appState.ws.close(); } catch {}
    appState.ws = null;
  }
}

function connectWs() {
  stopWs();
  const creds = appState.creds;
  if (!creds) return;
  const wsUrl = creds.api.replace(/^http/, 'ws') + `/ws/readonly?token=${encodeURIComponent(creds.token)}`;
  const ws = new WebSocket(wsUrl);
  appState.ws = ws;

  ws.addEventListener('open', () => {
    document.getElementById('ws-banner').hidden = true;
  });

  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state' && msg.data) {
        appState.data = msg.data;
        if (appState.historyHours === 1 && Array.isArray(msg.data.history)) {
          appState.historyPoints = msg.data.history;
        }
        renderAll();
      }
    } catch {}
  });

  ws.addEventListener('close', (ev) => {
    if (ev.code === 4401 || ev.code === 4403) {
      handleRevoked(ev.code === 4403 ? 'Your invite link was revoked by the host.' : 'Invalid or revoked invite link.');
      return;
    }
    if (!appState.creds) return;
    document.getElementById('ws-banner').hidden = false;
    appState.reconnectTimer = setTimeout(connectWs, 3000);
  });

  ws.addEventListener('error', () => {
    try { ws.close(); } catch {}
  });
}

async function startWithCreds(creds) {
  saveCreds(creds);
  showApp();
  try {
    const initial = await roFetch('/api/readonly/state');
    appState.data = initial;
    appState.historyPoints = initial.history || [];
    snapshotCircuitPowerOrder(initial);
    renderAll();
    connectWs();
  } catch (err) {
    if (appState.creds) {
      document.getElementById('ws-banner').hidden = false;
      connectWs();
    }
  }
}

async function loadHistory(hours) {
  appState.historyHours = hours;
  appState.scrubIndex = null;
  try {
    const res = await roFetch(`/api/readonly/history?hours=${hours}&maxPoints=240`);
    appState.historyPoints = res.points || [];
    renderHistoryChart();
  } catch {}
}

async function loadTrends(hours = 24) {
  appState.trendsHours = hours;
  try {
    const res = await roFetch(`/api/readonly/history?hours=${hours}&analytics=1&maxPoints=240`);
    appState.trendsData = res;
    renderTrends();
  } catch {}
}

// ---------------- Rendering ----------------

function renderAll() {
  const d = appState.data;
  if (!d) return;
  renderTopbar(d);
  renderOverview(d);
  renderCircuits(d);
  renderEvs(d);
}

function renderTopbar(d) {
  const online = (d.panels || []).filter((p) => p.connected).length;
  const sub = document.getElementById('connection-subtitle');
  sub.textContent = `Live · ${online}/${d.panels.length} Panels Online`;
  const pill = document.getElementById('viewer-pill');
  pill.textContent = d.viewerLabel ? `VIEW ONLY · ${d.viewerLabel.toUpperCase()}` : 'VIEW ONLY';

  const g = d.generator;
  const badge = document.getElementById('grid-status-badge');
  const txt = document.getElementById('grid-status-text');
  badge.classList.remove('gen-active', 'gen-over');
  if (g?.enabled) {
    badge.classList.add(g.status === 'over' ? 'gen-over' : 'gen-active');
    txt.textContent = g.status === 'over' ? `OVER ${Math.round(g.pct)}%` : `GEN ${Math.round(g.pct)}%`;
  } else {
    txt.textContent = 'UTILITY';
  }
}

function buildBreakdownSegments(d) {
  const nonFeeder = (d.circuits || []).filter((c) => !c.isSubpanelFeed).sort((a, b) => (b.powerW || 0) - (a.powerW || 0));
  const active = nonFeeder.filter((c) => (c.powerW || 0) >= 15);
  const top = active.slice(0, 5);
  const restW = active.slice(5).reduce((a, c) => a + Math.max(0, c.powerW || 0), 0);
  const restCount = Math.max(0, nonFeeder.length - top.length);
  const palette = ['#38bdf8', '#14b8a6', '#f59e0b', '#ef4444', '#a78bfa'];
  const used = new Set();

  const segs = top.map((c, idx) => {
    let pref;
    if (c.isEvCharger) pref = used.has('#38bdf8') ? '#14b8a6' : '#38bdf8';
    else if (/heat pump|hvac|air handler/i.test(c.name || '')) pref = used.has('#f59e0b') ? '#ef4444' : '#f59e0b';
    else pref = palette.find((col) => !used.has(col)) || palette[idx % palette.length];
    const color = used.has(pref) ? (palette.find((col) => !used.has(col)) || pref) : pref;
    used.add(color);
    return { name: cleanName(c.name), watts: Math.max(0, c.powerW || 0), color, isOther: false };
  });

  if (restCount > 0) {
    segs.push({ name: `Other (${restCount})`, watts: restW, color: 'rgba(148,163,184,0.45)', isOther: true });
  }
  return segs;
}

function renderOverview(d) {
  const s = d.summary;
  const g = d.generator;

  // Alerts
  const alertsSlot = document.getElementById('alerts-slot');
  const alerts = d.activeAlerts || [];
  alertsSlot.innerHTML = alerts
    .map((a) => {
      const cls = a.severity === 'critical' ? 'banner-crit' : a.severity === 'info' ? 'banner-info' : 'banner-warn';
      return `<div class="banner-card ${cls}" style="margin-bottom:8px;"><strong>${escapeHtml(a.title)}</strong><div style="font-size:12.5px;color:var(--text-2);margin-top:3px;">${escapeHtml(a.body)}</div></div>`;
    })
    .join('');

  // Generator Banner
  const genSlot = document.getElementById('generator-slot');
  if (g?.enabled) {
    const capKw = (g.capacityW / 1000).toFixed(0);
    const cls = g.status === 'over' ? 'banner-crit' : 'banner-warn';
    genSlot.innerHTML = `
      <div class="banner-card ${cls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>Running on ${capKw} kW Generator</strong>
          <strong class="tabular">${fmtKw(g.loadW)} / ${capKw} kW (${Math.round(g.pct)}%)</strong>
        </div>
        <div style="font-size:12.5px;color:var(--text-2);margin-top:4px;">
          ${g.headroomW >= 0 ? `${fmtKw(g.headroomW)} headroom remaining` : `Over limit by ${fmtKw(Math.abs(g.headroomW))}`}
        </div>
      </div>
    `;
  } else {
    genSlot.innerHTML = '';
  }

  // Hero Load
  document.getElementById('metric-home-load').innerHTML = `${(s.homeLoadW / 1000).toFixed(2)} <span class="unit">kW</span>`;
  const hStats = computeStats(d.history?.length ? d.history : appState.historyPoints);
  const trendEl = document.getElementById('hero-trend-row');
  if (hStats && hStats.count >= 4) {
    const absD = Math.abs(hStats.deltaW);
    const deltaHtml =
      absD < 200
        ? `<span>Steady vs 1h avg</span>`
        : `<span class="${hStats.deltaW > 0 ? 'trend-up' : 'trend-down'}">${hStats.deltaW > 0 ? '+' : '−'}${fmtCompactKw(absD)} vs 1h avg</span>`;
    trendEl.innerHTML = `<span class="tabular">5m avg ${fmtCompactKw(hStats.avg5W)}</span><span>·</span>${deltaHtml}`;
  } else {
    trendEl.innerHTML = '';
  }

  // Panel Pills
  document.getElementById('panel-status-pills').innerHTML = (d.panels || [])
    .map((p, i) => `<div class="panel-pill${p.connected ? '' : ' offline'}"><span class="dot"></span>${escapeHtml(panelBadge(p, i))}</div>`)
    .join('');

  // Flow Tiles
  const totalW = Math.max(1, s.homeLoadW || 0);
  const tiles = [];
  if (d.panels[0]) {
    tiles.push({ label: panelBadge(d.panels[0], 0), val: fmtKw(d.panels[0].directLoadW), pct: Math.min(100, Math.round(((d.panels[0].directLoadW || 0) / totalW) * 100)), color: 'var(--teal)' });
  }
  if (d.panels[1]) {
    tiles.push({ label: panelBadge(d.panels[1], 1), val: fmtKw(d.panels[1].directLoadW), pct: Math.min(100, Math.round(((d.panels[1].directLoadW || 0) / totalW) * 100)), color: 'var(--violet)' });
  }
  tiles.push({ label: 'EV Charging', val: fmtKw(s.evLoadW), pct: Math.min(100, Math.round(((s.evLoadW || 0) / totalW) * 100)), color: 'var(--sky)' });

  const fg = document.getElementById('flow-grid');
  fg.innerHTML = tiles
    .map(
      (t) => `
      <div class="flow-tile">
        <div class="flow-label">${escapeHtml(t.label)}</div>
        <div class="flow-val">${escapeHtml(t.val)}</div>
        <div class="flow-bar"><div class="flow-bar-fill" style="width:${Math.max(2, t.pct)}%;background:${t.color};"></div></div>
      </div>`
    )
    .join('');

  // Capacity Stacked Bar + 2-column top-to-bottom breakdown
  const segs = buildBreakdownSegments(d);
  const capW = g?.enabled ? g.capacityW : (s.serviceLimitW || 38400);
  const scaleW = Math.max(1000, capW, s.homeLoadW || 0);
  const fillPct = Math.min(100, Math.max(0, ((s.homeLoadW || 0) / scaleW) * 100));
  const segSum = Math.max(1, segs.reduce((a, x) => a + x.watts, 0));
  const avgW = s.stats24h?.meanW ?? hStats?.meanW ?? null;
  const p99W = s.stats24h?.p99W ?? hStats?.p99W ?? null;
  const capLabel = g?.enabled ? `${(capW / 1000).toFixed(0)} kW gen` : `${(capW / 1000).toFixed(1)} kW`;

  document.getElementById('capacity-bar-slot').innerHTML = `
    <div class="cap-bar-wrap">
      <div class="cap-track">
        <div class="cap-fill" style="width:${fillPct.toFixed(2)}%;">
          ${segs.filter((x) => x.watts > 1).map((x) => `<div class="cap-seg" style="width:${((x.watts / segSum) * 100).toFixed(2)}%;background:${x.color};"></div>`).join('')}
        </div>
      </div>
      ${avgW > 20 ? `<div class="cap-tick" style="left:${Math.min(99.5, (avgW / scaleW) * 100).toFixed(1)}%;background:var(--violet);" title="24h avg ${fmtCompactKw(avgW)}"></div>` : ''}
      ${p99W > 20 ? `<div class="cap-tick" style="left:${Math.min(99.5, (p99W / scaleW) * 100).toFixed(1)}%;background:var(--amber);" title="24h p99 ${fmtCompactKw(p99W)}"></div>` : ''}
    </div>
    <div class="cap-meta tabular">
      <span>${fmtCompactKw(s.homeLoadW)} / ${capLabel} (${Math.round(((s.homeLoadW || 0) / capW) * 100)}%)</span>
      <span>${avgW ? `<span style="color:var(--violet);">▎</span>avg ${fmtCompactKw(avgW)}` : ''} ${p99W ? `&nbsp;<span style="color:var(--amber);">▎</span>p99 ${fmtCompactKw(p99W)}` : ''}</span>
    </div>
  `;

  const split = Math.ceil(segs.length / 2);
  const left = segs.slice(0, split);
  const right = segs.slice(split);
  const rowHtml = (x) => `
    <div class="breakdown-row">
      <span class="breakdown-dot" style="background:${x.color};"></span>
      <span class="breakdown-name" style="color:${x.isOther ? 'var(--text-3)' : 'var(--text-1)'};">${escapeHtml(x.name)}</span>
      <span class="breakdown-val" style="color:${x.isOther ? 'var(--text-3)' : 'var(--text-1)'};">${fmtCompactKw(x.watts)}</span>
    </div>`;
  document.getElementById('breakdown-grid').innerHTML = `
    <div class="breakdown-col">${left.map(rowHtml).join('')}</div>
    <div class="breakdown-col">${right.map(rowHtml).join('')}</div>
  `;

  // History Chart
  renderHistoryChart();

  // Events
  const eventsCard = document.getElementById('events-card');
  const events = d.eventLog || [];
  if (events.length > 0) {
    eventsCard.hidden = false;
    document.getElementById('event-log').innerHTML = events
      .slice(0, 6)
      .map((e) => `<div class="event-row"><span>${escapeHtml(e.message)}</span><span class="event-time tabular">${new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></div>`)
      .join('');
  } else {
    eventsCard.hidden = true;
  }
}

function renderHistoryChart() {
  const pts = appState.historyPoints || [];
  const d = appState.data;
  const stats = computeStats(pts);
  const statsEl = document.getElementById('history-stats-bar');
  if (stats) {
    statsEl.innerHTML = `
      <div class="stat-chip"><span class="stat-k">Mean (${fmtRangeLabel(appState.historyHours)})</span><span class="stat-v">${fmtKw(stats.meanW)}</span></div>
      <div class="stat-chip"><span class="stat-k">Median</span><span class="stat-v">${fmtKw(stats.medianW)}</span></div>
      <div class="stat-chip"><span class="stat-k">p99</span><span class="stat-v">${fmtKw(stats.p99W)}</span></div>
      <div class="stat-chip"><span class="stat-k">Max</span><span class="stat-v">${fmtKw(stats.maxW)}</span></div>
      <div class="stat-chip"><span class="stat-k">Est. Energy</span><span class="stat-v">${stats.estKwh >= 10 ? stats.estKwh.toFixed(1) : stats.estKwh.toFixed(2)} kWh</span></div>
    `;
  }

  const svg = document.getElementById('history-chart');
  const W = Math.max(280, Math.round(svg.parentElement?.clientWidth || 360));
  const H = 195;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const cs = getComputedStyle(document.documentElement);
  const cText = cs.getPropertyValue('--text-1').trim() || '#f2f5f8';
  const cLabel = cs.getPropertyValue('--text-3').trim() || '#6e7c90';
  const cGrid = cs.getPropertyValue('--chart-grid').trim();
  const cSky = cs.getPropertyValue('--sky').trim();
  const cViolet = cs.getPropertyValue('--violet').trim();

  if (pts.length < 2) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12.5">Loading history…</text>`;
    return;
  }

  const padL = 44, padR = 12, padT = 16, padB = 24;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = Math.max(60, H - padT - padB);
  const minTs = pts[0].ts;
  const maxTs = pts[pts.length - 1].ts;
  const spanTs = Math.max(60_000, maxTs - minTs);
  const ceilingKw = (d?.generator?.enabled ? d.generator.capacityW : (d?.summary?.serviceLimitW || 38400)) / 1000;
  const peakKw = (stats?.maxW || 0) / 1000;
  const yMax = peakKw > ceilingKw ? Math.ceil(peakKw / 5) * 5 : ceilingKw;

  const xOf = (ts) => padL + ((ts - minTs) / spanTs) * plotW;
  const yOf = (kw) => padT + (1 - Math.max(0, kw) / yMax) * plotH;
  appState.chartGeo = { pts, padL, plotW, minTs, spanTs };

  const ticks = ceilingKw <= 20 ? [0, 6, 12, ceilingKw] : [0, 10, 20, 30, ceilingKw];
  let html = `<defs>
    <linearGradient id="roTotalGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${cText}" stop-opacity="0.14"/><stop offset="100%" stop-color="${cText}" stop-opacity="0.01"/></linearGradient>
    <linearGradient id="roEvGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${cSky}" stop-opacity="0.26"/><stop offset="100%" stop-color="${cSky}" stop-opacity="0.02"/></linearGradient>
  </defs>`;

  for (const t of ticks) {
    const y = yOf(t);
    html += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="${cGrid}" stroke-dasharray="2 3"/>`;
    html += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="${cLabel}" font-size="10.5">${t === 0 ? '0' : `${Number.isInteger(t) ? t : t.toFixed(1)}kW`}</text>`;
  }

  let totalD = '', evD = '';
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = xOf(p.ts).toFixed(1);
    const y = yOf((p.homeW || 0) / 1000).toFixed(1);
    totalD += `${i === 0 ? 'M' : 'L'}${x},${y} `;
    const ey = yOf((p.evW || 0) / 1000).toFixed(1);
    evD += `${i === 0 ? 'M' : 'L'}${x},${ey} `;
  }
  const baseY = yOf(0).toFixed(1);
  const firstX = xOf(pts[0].ts).toFixed(1);
  const lastX = xOf(pts[pts.length - 1].ts).toFixed(1);

  html += `<path d="${totalD} L${lastX},${baseY} L${firstX},${baseY} Z" fill="url(#roTotalGrad)"/>`;
  html += `<path d="${evD} L${lastX},${baseY} L${firstX},${baseY} Z" fill="url(#roEvGrad)"/>`;
  html += `<path d="${evD}" fill="none" stroke="${cSky}" stroke-width="1.6"/>`;
  if (stats?.meanW > 50) {
    const my = yOf(stats.meanW / 1000).toFixed(1);
    html += `<line x1="${padL}" y1="${my}" x2="${W - padR}" y2="${my}" stroke="${cViolet}" stroke-width="1.2" stroke-dasharray="4 4"/>`;
  }
  html += `<path d="${totalD}" fill="none" stroke="${cText}" stroke-width="2.1" stroke-linejoin="round"/>`;

  for (let i = 0; i < 4; i++) {
    const ts = minTs + (i / 3) * spanTs;
    html += `<text x="${xOf(ts).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${cLabel}" font-size="10.5">${fmtShortTime(ts, i === 3, appState.historyHours)}</text>`;
  }

  const pillEl = document.getElementById('chart-scrub-pill');
  const topBox = document.getElementById('history-scrub-top');
  if (appState.scrubIndex != null && pts[appState.scrubIndex]) {
    const sp = pts[appState.scrubIndex];
    const sx = xOf(sp.ts).toFixed(1);
    const sy = yOf((sp.homeW || 0) / 1000).toFixed(1);
    const scrubLbl = fmtScrubTime(sp.ts, appState.historyHours);
    html += `<line x1="${sx}" y1="${padT}" x2="${sx}" y2="${padT + plotH}" stroke="${cText}" stroke-opacity="0.45" stroke-width="1.2"/>`;
    html += `<circle cx="${sx}" cy="${sy}" r="4" fill="${cText}"/>`;
    pillEl.textContent = `${scrubLbl} · ${fmtKw(sp.homeW)} (EV ${fmtCompactKw(sp.evW || 0)})`;
    pillEl.hidden = false;
    if (Array.isArray(sp.top) && sp.top.length > 0) {
      topBox.innerHTML =
        `<div class="scrub-top-head"><span>Top loads at ${scrubLbl}</span><button type="button" class="scrub-clear-btn" data-scrub-clear aria-label="Clear selection">✕</button></div>` +
        `<div class="scrub-top-grid">` +
        sp.top.map((t) => `<div class="scrub-top-row"><span class="scrub-top-name">${escapeHtml(t[0])}</span><strong class="tabular">${fmtCompactKw(t[1])}</strong></div>`).join('') +
        `</div>`;
      topBox.hidden = false;
      topBox.querySelector('[data-scrub-clear]')?.addEventListener('click', () => {
        appState.scrubIndex = null;
        renderHistoryChart();
      });
    } else {
      topBox.hidden = true;
    }
  } else {
    pillEl.hidden = true;
    topBox.hidden = true;
  }

  svg.innerHTML = html;
}

// ---------------- Circuits (Read-Only + Frozen Power Sort) ----------------

function snapshotCircuitPowerOrder(d) {
  if (!d || !Array.isArray(d.circuits)) return;
  appState.frozenCircuitOrder = [...d.circuits]
    .sort((a, b) => (b.powerW || 0) - (a.powerW || 0) || (b.peak1hW || 0) - (a.peak1hW || 0) || a.name.localeCompare(b.name))
    .map((c) => `${c.panelId}:${c.id}`);
}

function hasCircuitOrderDrifted(displayed) {
  if (appState.circuitSort !== 'power' || displayed.length < 2 || !appState.frozenCircuitOrder.length) return false;
  let minSeen = displayed[0].powerW || 0;
  for (let i = 1; i < displayed.length; i++) {
    const w = displayed[i].powerW || 0;
    if (w > minSeen + 50) return true;
    if (w < minSeen) minSeen = w;
  }
  return false;
}

function renderCircuits(d) {
  if (appState.circuitSort === 'power' && !appState.frozenCircuitOrder.length && d.circuits.length) {
    snapshotCircuitPowerOrder(d);
  }
  const p1Id = d.panels[0]?.id;
  const p2Id = d.panels[1]?.id;
  const p1Chip = document.querySelector('#circuit-filters [data-filter="panel1"]');
  const p2Chip = document.querySelector('#circuit-filters [data-filter="panel2"]');
  if (p1Chip && d.panels[0]) p1Chip.textContent = panelBadge(d.panels[0], 0);
  if (p2Chip && d.panels[1]) p2Chip.textContent = panelBadge(d.panels[1], 1);

  const q = appState.circuitSearch.trim().toLowerCase();
  let list = (d.circuits || []).filter((c) => {
    if (q && !`${c.name} ${c.slotLabel}`.toLowerCase().includes(q)) return false;
    switch (appState.circuitFilter) {
      case 'panel1': return c.panelId === p1Id;
      case 'panel2': return c.panelId === p2Id;
      case 'active': return !c.isSubpanelFeed && (c.powerW || 0) > 10;
      case 'ev': return c.isEvCharger;
      case 'off': return c.relay === 'OPEN';
      default: return true;
    }
  });

  const prioRank = { NEVER: 1, SOC_THRESHOLD: 2, OFF_GRID: 3 };
  const frozenRank = appState.circuitSort === 'power' ? new Map(appState.frozenCircuitOrder.map((k, i) => [k, i])) : null;
  list.sort((a, b) => {
    if (appState.circuitSort === 'power') {
      const ra = frozenRank?.get(`${a.panelId}:${a.id}`);
      const rb = frozenRank?.get(`${b.panelId}:${b.id}`);
      if (ra != null && rb != null) return ra - rb;
      return (b.powerW || 0) - (a.powerW || 0);
    }
    if (appState.circuitSort === 'name') return a.name.localeCompare(b.name);
    if (appState.circuitSort === 'priority') return (prioRank[a.priority] || 9) - (prioRank[b.priority] || 9);
    if (a.panelId !== b.panelId) return a.panelId === p1Id ? -1 : 1;
    return (a.firstSlot || 999) - (b.firstSlot || 999);
  });

  const drifted = hasCircuitOrderDrifted(list);
  const netW = list.filter((c) => !c.isSubpanelFeed).reduce((a, c) => a + Math.max(0, c.powerW || 0), 0);
  const sumEl = document.getElementById('circuits-summary');
  sumEl.innerHTML = `
    <span style="display:inline-flex;align-items:center;gap:8px;">
      <span><strong>${list.length}</strong> circuits</span>
      ${drifted ? '<button type="button" class="btn-secondary" id="btn-ro-resort" style="padding:2px 8px;font-size:11px;">↕ Re-sort</button>' : ''}
    </span>
    <span class="tabular">Subtotal: <strong>${fmtKw(netW)}</strong></span>
  `;
  sumEl.querySelector('#btn-ro-resort')?.addEventListener('click', () => {
    snapshotCircuitPowerOrder(d);
    renderCircuits(d);
  });

  const maxW = Math.max(500, ...list.filter((c) => !c.isSubpanelFeed).map((c) => Math.max(c.powerW || 0, c.peak1hW || 0)));
  const el = document.getElementById('circuits-list');
  if (!list.length) {
    el.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-3);">No matching circuits.</div>`;
    return;
  }
  el.innerHTML = list
    .map((c) => {
      const pIdx = d.panels.findIndex((p) => p.id === c.panelId);
      const isOn = c.relay === 'CLOSED';
      const curW = Math.max(0, c.powerW || 0);
      const peakW = Math.max(curW, c.peak1hW || 0);
      const pct = curW > 0 ? Math.min(100, Math.max(2, Math.round((curW / maxW) * 100))) : 0;
      const peakPct = peakW >= 25 ? Math.min(100, Math.max(3, Math.round((peakW / maxW) * 100))) : 0;
      return `
        <div class="circuit-row${isOn ? '' : ' is-off'}" data-panel-id="${escapeHtml(c.panelId)}" data-circuit-id="${escapeHtml(c.id)}">
          <div class="circuit-main">
            <div class="circuit-title-line">
              <span class="circuit-name">${escapeHtml(cleanName(c.name))}</span>
              <span class="tag-pill${pIdx === 1 ? ' tag-p2' : ''}">${escapeHtml(panelBadge(d.panels[pIdx], pIdx))} · #${escapeHtml(c.slotLabel || '—')}</span>
              ${c.isEvCharger ? '<span class="tag-pill tag-ev">EV</span>' : ''}
            </div>
            <div class="circuit-meta">
              <span>${fmtPriority(c.priority)}</span>
              ${c.breakerRatingA ? `<span>${c.breakerRatingA}A</span>` : ''}
              ${peakW >= 25 && peakW > curW + 15 ? `<span class="tabular">1h max ${fmtCompactKw(peakW)}</span>` : ''}
            </div>
            ${
              curW > 10 || peakW >= 25
                ? `<div class="load-bar-mini${c.isEvCharger ? ' is-ev' : ''}"><div class="load-bar-fill" style="width:${pct}%"></div>${peakPct ? `<span class="load-bar-peak" style="left:${peakPct}%"></span>` : ''}</div>`
                : ''
            }
          </div>
          <div class="circuit-right">
            <div>
              <div class="watts-main">${fmtKw(curW)}</div>
              <div class="watts-sub">${c.currentA != null ? `${Number(c.currentA).toFixed(1)} A` : ''}</div>
            </div>
            <span class="state-pill${isOn ? '' : ' off'}">${isOn ? 'ON' : 'OFF'}</span>
          </div>
        </div>
      `;
    })
    .join('');

  el.querySelectorAll('.circuit-row[data-circuit-id]').forEach((row) => {
    row.addEventListener('click', () => {
      openRoCircuitModal(row.dataset.panelId, row.dataset.circuitId);
    });
  });

  if (appState.openCircuit && !document.getElementById('ro-circuit-modal').hidden) {
    const oc = d.circuits.find((x) => x.panelId === appState.openCircuit.panelId && x.id === appState.openCircuit.circuitId);
    if (oc) renderRoCircuitMetrics(oc);
  }
}

function renderRoCircuitMetrics(c) {
  const peak1hW = Math.max(c.powerW || 0, c.peak1hW || 0);
  const el = document.getElementById('ro-modal-metrics');
  if (!el) return;
  el.innerHTML = `
    <div class="ev-stat-box"><div class="flow-label">Live Power</div><div class="flow-val" style="font-size:15px;">${fmtKw(c.powerW)}</div></div>
    <div class="ev-stat-box"><div class="flow-label">1h Max</div><div class="flow-val" style="font-size:15px;">${fmtKw(peak1hW)}</div></div>
    <div class="ev-stat-box"><div class="flow-label">Current</div><div class="flow-val" style="font-size:15px;">${c.currentA != null ? `${Number(c.currentA).toFixed(1)} A` : '—'}</div></div>
  `;
}

async function openRoCircuitModal(panelId, circuitId) {
  const d = appState.data;
  const c = d?.circuits?.find((x) => x.panelId === panelId && x.id === circuitId);
  if (!c) return;
  const pIdx = d.panels.findIndex((p) => p.id === panelId);
  const hours = appState.openCircuit?.panelId === panelId && appState.openCircuit?.circuitId === circuitId ? appState.openCircuit.hours : 1;
  appState.openCircuit = { panelId, circuitId, hours, data: null };
  document.getElementById('ro-modal-title').textContent = cleanName(c.name);
  document.getElementById('ro-modal-sub').textContent = `${panelBadge(d.panels[pIdx], pIdx)} · Slot #${c.slotLabel || '—'}${c.breakerRatingA ? ` · ${c.breakerRatingA}A` : ''} · ${fmtPriority(c.priority)}`;
  renderRoCircuitMetrics(c);
  document.querySelectorAll('#ro-circuit-range .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.chours) === hours));
  document.getElementById('ro-circuit-modal').hidden = false;
  await loadRoCircuitHistory(panelId, circuitId, hours);
}

async function loadRoCircuitHistory(panelId, circuitId, hours) {
  const svg = document.getElementById('ro-circuit-chart');
  const statsEl = document.getElementById('ro-circuit-stats');
  if (appState.openCircuit) appState.openCircuit.hours = hours;
  const cs = getComputedStyle(document.documentElement);
  const cLabel = cs.getPropertyValue('--text-3').trim();
  const cGrid = cs.getPropertyValue('--chart-grid').trim();
  const c = appState.data?.circuits?.find((x) => x.panelId === panelId && x.id === circuitId);
  const cAccent = c?.isEvCharger ? cs.getPropertyValue('--sky').trim() : cs.getPropertyValue('--amber').trim();

  const W = Math.max(260, Math.round(svg.parentElement?.clientWidth || 340));
  const H = 165;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Loading history…</text>`;

  try {
    const res = await roFetch(`/api/readonly/circuits/${encodeURIComponent(panelId)}/${encodeURIComponent(circuitId)}/history?hours=${hours}&maxPoints=200`);
    if (!appState.openCircuit || appState.openCircuit.panelId !== panelId || appState.openCircuit.circuitId !== circuitId || appState.openCircuit.hours !== hours) return;
    const pts = res.points || [];
    const st = res.stats;
    if (st && st.count > 0) {
      const kwh = st.spanHours >= 0.05 ? `${st.estKwh.toFixed(st.estKwh >= 10 ? 1 : 2)} kWh` : '—';
      statsEl.innerHTML = `
        <div class="stat-chip"><span class="stat-k">Avg (${fmtRangeLabel(hours)})</span><span class="stat-v">${fmtKw(st.avgW)}</span></div>
        <div class="stat-chip"><span class="stat-k">Max</span><span class="stat-v">${fmtKw(st.maxW)}</span></div>
        <div class="stat-chip"><span class="stat-k">Est. Energy</span><span class="stat-v">${kwh}</span></div>
        <div class="stat-chip"><span class="stat-k">Active</span><span class="stat-v">${st.activePct}%</span></div>
      `;
    } else {
      statsEl.innerHTML = '';
    }
    if (pts.length < 2) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Collecting circuit history…</text>`;
      return;
    }
    const padL = 44, padR = 12, padT = 14, padB = 22;
    const plotW = Math.max(60, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const minTs = pts[0].ts, maxTs = pts[pts.length - 1].ts, spanTs = Math.max(60_000, maxTs - minTs);
    const peakW = Math.max(100, ...pts.map((p) => Math.max(p.w || 0, p.maxW || 0)));
    const useKw = peakW >= 1000, yMax = peakW * 1.15;
    const xOf = (ts) => padL + ((ts - minTs) / spanTs) * plotW;
    const yOf = (w) => padT + (1 - Math.max(0, w || 0) / yMax) * plotH;
    let html = `<defs><linearGradient id="roCircGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${cAccent}" stop-opacity="0.28"/><stop offset="100%" stop-color="${cAccent}" stop-opacity="0.02"/></linearGradient></defs>`;
    for (const f of [0, 0.5, 1]) {
      const valW = yMax * f;
      const y = yOf(valW).toFixed(1);
      const lbl = f === 0 ? '0' : useKw ? `${(valW / 1000).toFixed(valW >= 10000 ? 0 : 1)}kW` : `${Math.round(valW)}W`;
      html += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${cGrid}" stroke-dasharray="2 3"/>`;
      html += `<text x="${padL - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="${cLabel}" font-size="10.5">${lbl}</text>`;
    }
    let pathD = '';
    for (let i = 0; i < pts.length; i++) pathD += `${i === 0 ? 'M' : 'L'}${xOf(pts[i].ts).toFixed(1)},${yOf(pts[i].w).toFixed(1)} `;
    const baseY = yOf(0).toFixed(1);
    html += `<path d="${pathD} L${xOf(pts[pts.length - 1].ts).toFixed(1)},${baseY} L${xOf(pts[0].ts).toFixed(1)},${baseY} Z" fill="url(#roCircGrad)"/>`;
    html += `<path d="${pathD}" fill="none" stroke="${cAccent}" stroke-width="2" stroke-linejoin="round"/>`;
    for (let i = 0; i < 4; i++) {
      const ts = minTs + (i / 3) * spanTs;
      html += `<text x="${xOf(ts).toFixed(1)}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${cLabel}" font-size="10.5">${fmtShortTime(ts, i === 3, hours)}</text>`;
    }
    svg.innerHTML = html;
  } catch {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Unable to load circuit history.</text>`;
  }
}

// ---------------- EVs (Read-Only) ----------------

function renderEvs(d) {
  const s = d.summary;
  document.getElementById('ev-total-metric').innerHTML = `${((s.evLoadW || 0) / 1000).toFixed(2)} <span class="unit">kW</span>`;
  const pct = s.homeLoadW > 0 ? Math.round(((s.evLoadW || 0) / s.homeLoadW) * 100) : 0;
  document.getElementById('ev-share-sub').textContent = `${pct}% of total home load · ${(d.evChargers || []).length} charger(s)`;

  document.getElementById('ev-cards-grid').innerHTML = (d.evChargers || [])
    .map((ev) => {
      const pIdx = d.panels.findIndex((p) => p.id === ev.panelId);
      const isCharging = ev.status === 'CHARGING' || (ev.powerW || 0) >= 200;
      const isPaused = ev.relay === 'OPEN' || ev.status === 'PAUSED';
      const badgeColor = isCharging ? 'var(--sky)' : isPaused ? 'var(--amber)' : 'var(--text-3)';
      return `
        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div>
              <h3 style="margin:0;font-size:16px;">${escapeHtml(cleanName(ev.name))}</h3>
              <div class="section-hint">${escapeHtml(panelBadge(d.panels[pIdx], pIdx))} · Slot #${escapeHtml(ev.slotLabel || '—')} · ${ev.breakerRatingA || '—'}A</div>
            </div>
            <span class="tag-pill" style="color:${badgeColor};">${escapeHtml(ev.status || 'IDLE')}</span>
          </div>
          <div class="ev-metrics-row">
            <div class="ev-stat-box"><div class="flow-label">Power</div><div class="flow-val" style="font-size:15px;">${fmtKw(ev.powerW)}</div></div>
            <div class="ev-stat-box"><div class="flow-label">Current</div><div class="flow-val" style="font-size:15px;">${ev.currentA != null ? `${Number(ev.currentA).toFixed(1)} A` : '—'}</div></div>
            <div class="ev-stat-box"><div class="flow-label">NEC Max</div><div class="flow-val" style="font-size:15px;">${ev.maxChargeCurrentA || '—'} A</div></div>
          </div>
        </section>
      `;
    })
    .join('');

  el.querySelectorAll('.circuit-row[data-circuit-id]').forEach((row) => {
    row.addEventListener('click', () => {
      openRoCircuitModal(row.dataset.panelId, row.dataset.circuitId);
    });
  });

  if (appState.openCircuit && !document.getElementById('ro-circuit-modal').hidden) {
    const oc = d.circuits.find((x) => x.panelId === appState.openCircuit.panelId && x.id === appState.openCircuit.circuitId);
    if (oc) renderRoCircuitMetrics(oc);
  }
}

function renderRoCircuitMetrics(c) {
  const peak1hW = Math.max(c.powerW || 0, c.peak1hW || 0);
  const el = document.getElementById('ro-modal-metrics');
  if (!el) return;
  el.innerHTML = `
    <div class="ev-stat-box"><div class="flow-label">Live Power</div><div class="flow-val" style="font-size:15px;">${fmtKw(c.powerW)}</div></div>
    <div class="ev-stat-box"><div class="flow-label">1h Max</div><div class="flow-val" style="font-size:15px;">${fmtKw(peak1hW)}</div></div>
    <div class="ev-stat-box"><div class="flow-label">Current</div><div class="flow-val" style="font-size:15px;">${c.currentA != null ? `${Number(c.currentA).toFixed(1)} A` : '—'}</div></div>
  `;
}

async function openRoCircuitModal(panelId, circuitId) {
  const d = appState.data;
  const c = d?.circuits?.find((x) => x.panelId === panelId && x.id === circuitId);
  if (!c) return;
  const pIdx = d.panels.findIndex((p) => p.id === panelId);
  const hours = appState.openCircuit?.panelId === panelId && appState.openCircuit?.circuitId === circuitId ? appState.openCircuit.hours : 1;
  appState.openCircuit = { panelId, circuitId, hours, data: null };
  document.getElementById('ro-modal-title').textContent = cleanName(c.name);
  document.getElementById('ro-modal-sub').textContent = `${panelBadge(d.panels[pIdx], pIdx)} · Slot #${c.slotLabel || '—'}${c.breakerRatingA ? ` · ${c.breakerRatingA}A` : ''} · ${fmtPriority(c.priority)}`;
  renderRoCircuitMetrics(c);
  document.querySelectorAll('#ro-circuit-range .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.chours) === hours));
  document.getElementById('ro-circuit-modal').hidden = false;
  await loadRoCircuitHistory(panelId, circuitId, hours);
}

async function loadRoCircuitHistory(panelId, circuitId, hours) {
  const svg = document.getElementById('ro-circuit-chart');
  const statsEl = document.getElementById('ro-circuit-stats');
  if (appState.openCircuit) appState.openCircuit.hours = hours;
  const cs = getComputedStyle(document.documentElement);
  const cLabel = cs.getPropertyValue('--text-3').trim();
  const cGrid = cs.getPropertyValue('--chart-grid').trim();
  const c = appState.data?.circuits?.find((x) => x.panelId === panelId && x.id === circuitId);
  const cAccent = c?.isEvCharger ? cs.getPropertyValue('--sky').trim() : cs.getPropertyValue('--amber').trim();

  const W = Math.max(260, Math.round(svg.parentElement?.clientWidth || 340));
  const H = 165;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Loading history…</text>`;

  try {
    const res = await roFetch(`/api/readonly/circuits/${encodeURIComponent(panelId)}/${encodeURIComponent(circuitId)}/history?hours=${hours}&maxPoints=200`);
    if (!appState.openCircuit || appState.openCircuit.panelId !== panelId || appState.openCircuit.circuitId !== circuitId || appState.openCircuit.hours !== hours) return;
    const pts = res.points || [];
    const st = res.stats;
    if (st && st.count > 0) {
      const kwh = st.spanHours >= 0.05 ? `${st.estKwh.toFixed(st.estKwh >= 10 ? 1 : 2)} kWh` : '—';
      statsEl.innerHTML = `
        <div class="stat-chip"><span class="stat-k">Avg (${fmtRangeLabel(hours)})</span><span class="stat-v">${fmtKw(st.avgW)}</span></div>
        <div class="stat-chip"><span class="stat-k">Max</span><span class="stat-v">${fmtKw(st.maxW)}</span></div>
        <div class="stat-chip"><span class="stat-k">Est. Energy</span><span class="stat-v">${kwh}</span></div>
        <div class="stat-chip"><span class="stat-k">Active</span><span class="stat-v">${st.activePct}%</span></div>
      `;
    } else {
      statsEl.innerHTML = '';
    }
    if (pts.length < 2) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Collecting circuit history…</text>`;
      return;
    }
    const padL = 44, padR = 12, padT = 14, padB = 22;
    const plotW = Math.max(60, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const minTs = pts[0].ts, maxTs = pts[pts.length - 1].ts, spanTs = Math.max(60_000, maxTs - minTs);
    const peakW = Math.max(100, ...pts.map((p) => Math.max(p.w || 0, p.maxW || 0)));
    const useKw = peakW >= 1000, yMax = peakW * 1.15;
    const xOf = (ts) => padL + ((ts - minTs) / spanTs) * plotW;
    const yOf = (w) => padT + (1 - Math.max(0, w || 0) / yMax) * plotH;
    let html = `<defs><linearGradient id="roCircGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${cAccent}" stop-opacity="0.28"/><stop offset="100%" stop-color="${cAccent}" stop-opacity="0.02"/></linearGradient></defs>`;
    for (const f of [0, 0.5, 1]) {
      const valW = yMax * f;
      const y = yOf(valW).toFixed(1);
      const lbl = f === 0 ? '0' : useKw ? `${(valW / 1000).toFixed(valW >= 10000 ? 0 : 1)}kW` : `${Math.round(valW)}W`;
      html += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${cGrid}" stroke-dasharray="2 3"/>`;
      html += `<text x="${padL - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="${cLabel}" font-size="10.5">${lbl}</text>`;
    }
    let pathD = '';
    for (let i = 0; i < pts.length; i++) pathD += `${i === 0 ? 'M' : 'L'}${xOf(pts[i].ts).toFixed(1)},${yOf(pts[i].w).toFixed(1)} `;
    const baseY = yOf(0).toFixed(1);
    html += `<path d="${pathD} L${xOf(pts[pts.length - 1].ts).toFixed(1)},${baseY} L${xOf(pts[0].ts).toFixed(1)},${baseY} Z" fill="url(#roCircGrad)"/>`;
    html += `<path d="${pathD}" fill="none" stroke="${cAccent}" stroke-width="2" stroke-linejoin="round"/>`;
    for (let i = 0; i < 4; i++) {
      const ts = minTs + (i / 3) * spanTs;
      html += `<text x="${xOf(ts).toFixed(1)}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${cLabel}" font-size="10.5">${fmtShortTime(ts, i === 3, hours)}</text>`;
    }
    svg.innerHTML = html;
  } catch {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12">Unable to load circuit history.</text>`;
  }
}

// ---------------- Trends ----------------

function renderMultiLineSvg(svgId, pts, seriesList, opts = {}) {
  const svg = document.getElementById(svgId);
  if (!svg) return;
  const W = Math.max(260, Math.round(svg.parentElement?.clientWidth || 340));
  const H = 180;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const cs = getComputedStyle(document.documentElement);
  const cLabel = cs.getPropertyValue('--text-3').trim();
  const cGrid = cs.getPropertyValue('--chart-grid').trim();

  if (!pts || pts.length < 2) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12.5">Collecting telemetry…</text>`;
    return;
  }

  const padL = 44, padR = 12, padT = 14, padB = 24;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = Math.max(50, H - padT - padB);
  const minTs = pts[0].ts, maxTs = pts[pts.length - 1].ts;
  const spanTs = Math.max(60_000, maxTs - minTs);

  let yMin = opts.yMin ?? 0, yMax = opts.yMax ?? 10;
  if (opts.autoY) {
    const vals = [];
    for (const p of pts) for (const s of seriesList) { const v = s.get(p); if (v != null && Number.isFinite(v)) vals.push(v); }
    if (vals.length) {
      yMin = Math.min(yMin, Math.floor(Math.min(...vals) - 1));
      yMax = Math.max(yMax, Math.ceil(Math.max(...vals) + 1));
    }
  }
  const ySpan = Math.max(0.1, yMax - yMin);
  const xOf = (ts) => padL + ((ts - minTs) / spanTs) * plotW;
  const yOf = (v) => padT + (1 - (v - yMin) / ySpan) * plotH;

  let html = '';
  for (const t of opts.ticks || [yMin, yMin + ySpan * 0.5, yMax]) {
    const y = yOf(t).toFixed(1);
    html += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${cGrid}" stroke-dasharray="2 3"/>`;
    html += `<text x="${padL - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="${cLabel}" font-size="10.5">${opts.fmtY ? opts.fmtY(t) : Math.round(t)}</text>`;
  }
  for (const ref of opts.refLines || []) {
    if (ref.y >= yMin && ref.y <= yMax) {
      const y = yOf(ref.y).toFixed(1);
      html += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${ref.color}" stroke-width="1.2" stroke-dasharray="4 4" opacity="0.7"/>`;
    }
  }
  for (const s of seriesList) {
    let d = '';
    for (const p of pts) {
      const v = s.get(p);
      if (v == null || !Number.isFinite(v)) continue;
      d += `${d ? 'L' : 'M'}${xOf(p.ts).toFixed(1)},${yOf(v).toFixed(1)} `;
    }
    if (d) html += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 1.8}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  for (let i = 0; i < 4; i++) {
    const ts = minTs + (i / 3) * spanTs;
    html += `<text x="${xOf(ts).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="${cLabel}" font-size="10.5">${fmtShortTime(ts, i === 3, appState.trendsHours)}</text>`;
  }
  svg.innerHTML = html;
}

function renderTrends() {
  const data = appState.trendsData;
  if (!data) return;
  const pts = data.points || [];
  const vs = data.voltageSummary;
  const buckets = data.hourlyKwh || [];
  const cs = getComputedStyle(document.documentElement);
  const cTeal = cs.getPropertyValue('--teal').trim();
  const cAmber = cs.getPropertyValue('--amber').trim();
  const cViolet = cs.getPropertyValue('--violet').trim();
  const cSky = cs.getPropertyValue('--sky').trim();
  const cCoral = cs.getPropertyValue('--coral').trim();

  const p1 = appState.data?.panels?.[0];
  if (p1?.voltageL1 && p1?.voltageL2) {
    document.getElementById('trends-live-volts').textContent = `${p1.voltageL1.toFixed(1)} / ${p1.voltageL2.toFixed(1)} V`;
  }
  document.getElementById('trends-voltage-stats').innerHTML = vs
    ? `
      <div class="stat-chip"><span class="stat-k">Min V</span><span class="stat-v">${vs.minV.toFixed(1)} V</span></div>
      <div class="stat-chip"><span class="stat-k">Max Sag</span><span class="stat-v">−${vs.maxSagV.toFixed(1)} V</span></div>
      <div class="stat-chip"><span class="stat-k">Feeder Δ</span><span class="stat-v">${vs.maxFeederDropV.toFixed(1)} V</span></div>
      <div class="stat-chip"><span class="stat-k">${vs.estImpedanceMohm != null ? 'Service Z' : 'L1/L2 Δ'}</span><span class="stat-v">${vs.estImpedanceMohm != null ? `${vs.estImpedanceMohm} mΩ` : `${vs.maxImbalanceV.toFixed(1)} V`}</span></div>
    `
    : '';

  const vPts = pts.filter((p) => (p.v1a > 50) || (p.v2a > 50));
  renderMultiLineSvg('trends-voltage-chart', vPts, [
    { get: (p) => (p.v1a > 50 ? p.v1a : null), color: cTeal },
    { get: (p) => (p.v1b > 50 ? p.v1b : null), color: cAmber },
    { get: (p) => (p.v2a > 50 && p.v2b > 50 ? (p.v2a + p.v2b) / 2 : null), color: cViolet, dash: '4 3', width: 1.5 },
  ], { autoY: true, yMin: 113, yMax: 124, ticks: [114, 118, 120, 124], fmtY: (v) => `${Math.round(v)}V`, refLines: [{ y: 120, color: '#94a3b8' }, { y: 114, color: cCoral }] });

  const maxKw = Math.max(38.4, ...pts.map((p) => (p.homeW || 0) / 1000));
  renderMultiLineSvg('trends-panels-chart', pts, [
    { get: (p) => (p.p1W != null ? p.p1W / 1000 : null), color: cTeal },
    { get: (p) => (p.p2W != null ? p.p2W / 1000 : null), color: cViolet },
    { get: (p) => (p.evW != null ? p.evW / 1000 : null), color: cSky, width: 1.8 },
  ], { yMin: 0, yMax: maxKw, ticks: [0, 10, 20, 30, 38.4], fmtY: (v) => (v === 0 ? '0' : `${Number.isInteger(v) ? v : v.toFixed(1)}kW`) });

  document.getElementById('trends-peak-amps').textContent = vs?.peakLegA ? `Peak ${Math.round(vs.peakLegA)} A` : '—';
  const aPts = pts.filter((p) => p.ampA != null && p.ampB != null);
  renderMultiLineSvg('trends-amps-chart', aPts, [
    { get: (p) => p.ampA, color: cTeal },
    { get: (p) => p.ampB, color: cAmber },
  ], { yMin: 0, yMax: Math.max(160, ...aPts.map((p) => Math.max(p.ampA || 0, p.ampB || 0))), ticks: [0, 40, 80, 120, 160], fmtY: (v) => `${Math.round(v)}A`, refLines: [{ y: 160, color: cCoral }] });

  const isDaily = data.energyBucketKind === 'day';
  document.getElementById('trends-energy-title').textContent = isDaily ? 'Daily Energy' : 'Hourly Energy';
  document.getElementById('trends-energy-sub').textContent = isDaily ? 'Estimated kWh per day' : 'Estimated kWh per hour';
  const totalKwh = buckets.reduce((a, b) => a + (b.kwh || 0), 0);
  document.getElementById('trends-total-kwh').textContent = `${totalKwh >= 10 ? totalKwh.toFixed(1) : totalKwh.toFixed(2)} kWh`;

  const kwhSvg = document.getElementById('trends-kwh-chart');
  const W = Math.max(260, Math.round(kwhSvg.parentElement?.clientWidth || 340));
  const H = 165;
  kwhSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const cLabel = cs.getPropertyValue('--text-3').trim();
  const cGrid = cs.getPropertyValue('--chart-grid').trim();
  if (!buckets.length) {
    kwhSvg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${cLabel}" font-size="12.5">Collecting energy data…</text>`;
  } else {
    const padL = 40, padR = 12, padT = 14, padB = 24;
    const plotW = Math.max(60, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const maxK = Math.max(2, Math.ceil(Math.max(...buckets.map((b) => b.kwh || 0)) * 1.1));
    const bw = Math.max(4, plotW / buckets.length - 4);
    let html = '';
    for (const f of [0, 0.5, 1]) {
      const y = (padT + (1 - f) * plotH).toFixed(1);
      html += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${cGrid}" stroke-dasharray="2 3"/>`;
      html += `<text x="${padL - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="${cLabel}" font-size="10.5">${Math.round(maxK * f)}</text>`;
    }
    buckets.forEach((b, i) => {
      const x = padL + (i + 0.5) * (plotW / buckets.length) - bw / 2;
      const h = Math.max(2, ((b.kwh || 0) / maxK) * plotH);
      html += `<rect x="${x.toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${cTeal}" opacity="0.88"/>`;
    });
    html += `<text x="${padL}" y="${H - 6}" text-anchor="start" fill="${cLabel}" font-size="10.5">${fmtShortTime(buckets[0].hourTs, false, appState.trendsHours)}</text>`;
    html += `<text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="${cLabel}" font-size="10.5">${fmtShortTime(buckets[buckets.length - 1].hourTs, true, appState.trendsHours)}</text>`;
    kwhSvg.innerHTML = html;
  }
}

// ---------------- Event Wiring & Boot ----------------

function switchTab(name) {
  appState.activeTab = name;
  document.querySelectorAll('.tab-panel').forEach((el) => el.classList.toggle('active', el.dataset.tab === name));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (name === 'trends') loadTrends(appState.trendsHours);
  if (name === 'circuits' && appState.data) {
    snapshotCircuitPowerOrder(appState.data);
    renderCircuits(appState.data);
  }
}

function initEvents() {
  document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.nav)));
  document.getElementById('btn-see-all-circuits').addEventListener('click', () => switchTab('circuits'));

  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light' ||
      (!document.documentElement.getAttribute('data-theme') && window.matchMedia?.('(prefers-color-scheme: light)').matches);
    applyTheme(isLight ? 'dark' : 'light');
  });

  document.getElementById('btn-sign-out').addEventListener('click', () => {
    if (!confirm('Sign out of this invite link on this device?')) return;
    handleRevoked('');
  });

  document.getElementById('gate-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = document.getElementById('gate-input').value;
    const parsed = parseInviteInput(raw);
    if (!parsed) {
      showGate('That does not look like a valid invite link. Ask the host for a fresh invite link.');
      return;
    }
    document.getElementById('gate-input').value = '';
    startWithCreds(parsed);
  });

  document.querySelectorAll('#history-range .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#history-range .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadHistory(Number(btn.dataset.hours));
    });
  });

  document.querySelectorAll('#trends-range .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#trends-range .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadTrends(Number(btn.dataset.thours));
    });
  });
  document.getElementById('btn-trends-refresh').addEventListener('click', () => loadTrends(appState.trendsHours));

  document.getElementById('circuit-search').addEventListener('input', (e) => {
    appState.circuitSearch = e.target.value;
    if (appState.data) renderCircuits(appState.data);
  });
  document.getElementById('circuit-sort').addEventListener('change', (e) => {
    appState.circuitSort = e.target.value;
    if (appState.circuitSort === 'power' && appState.data) snapshotCircuitPowerOrder(appState.data);
    if (appState.data) renderCircuits(appState.data);
  });
  document.querySelectorAll('#circuit-filters .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#circuit-filters .filter-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      appState.circuitFilter = chip.dataset.filter;
      if (appState.circuitSort === 'power' && appState.data) snapshotCircuitPowerOrder(appState.data);
      if (appState.data) renderCircuits(appState.data);
    });
  });

  document.getElementById('btn-ro-modal-close')?.addEventListener('click', () => {
    document.getElementById('ro-circuit-modal').hidden = true;
    appState.openCircuit = null;
  });
  document.getElementById('ro-circuit-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'ro-circuit-modal') {
      document.getElementById('ro-circuit-modal').hidden = true;
      appState.openCircuit = null;
    }
  });
  document.querySelectorAll('#ro-circuit-range .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!appState.openCircuit) return;
      const h = Number(btn.dataset.chours) || 1;
      document.querySelectorAll('#ro-circuit-range .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadRoCircuitHistory(appState.openCircuit.panelId, appState.openCircuit.circuitId, h);
    });
  });

  // History chart scrubbing
  const wrap = document.getElementById('history-chart-wrap');
  const scrub = (ev) => {
    const geo = appState.chartGeo;
    if (!geo || geo.pts.length < 2) return;
    const rect = wrap.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - geo.padL) / geo.plotW));
    const targetTs = geo.minTs + frac * geo.spanTs;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < geo.pts.length; i++) {
      const dist = Math.abs(geo.pts[i].ts - targetTs);
      if (dist < bestD) { bestD = dist; best = i; }
    }
    if (appState.scrubIndex !== best) {
      appState.scrubIndex = best;
      renderHistoryChart();
    }
  };
  const clearScrub = () => {
    if (appState.scrubIndex != null) {
      appState.scrubIndex = null;
      renderHistoryChart();
    }
  };
  wrap.addEventListener('pointerdown', scrub);
  wrap.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse' || ev.buttons > 0) scrub(ev); });
  wrap.addEventListener('pointerleave', (ev) => {
    if (ev.pointerType === 'mouse') clearScrub();
  });
}

initEvents();

// Boot: check URL #invite=... first, strip it from address bar immediately, else fall back to saved invite
const fromHash = parseInviteInput(window.location.hash || window.location.search);
if (fromHash) {
  try { history.replaceState(null, '', window.location.pathname); } catch {}
  startWithCreds(fromHash);
} else {
  const saved = loadSavedCreds();
  if (saved) startWithCreds(saved);
  else showGate('');
}
