// ============================================
// COOKBOOK DASHBOARD MODULE
// The landing view: "is everything running, and if not, where do I go?"
// ============================================
//
// This module owns the Dashboard tab (data-backend-group="Dashboard"). It is a
// READ + NAVIGATE surface — it composes data from endpoints that already exist
// and links into the tabs that already do the work. It deliberately does NOT
// reimplement serve launch / tmux stop-kill / endpoint registration: those live
// in cookbookRunning.js and are wired to per-task DOM cards. Actions here either
// (a) jump to the tab that performs them, or (b) drill into the Active tab with
// the relevant task auto-expanded (via the shared _focusTask helper).
//
// IMPORTANT: import this with a PLAIN specifier (no `?v=` query). A query string
// makes the browser load a SECOND copy of any shared module and you get a second
// _envState — see the warnings in cookbook-hwfit.js / cookbook-diagnosis.js.

let esc = (s) => String(s == null ? '' : s);
let _envState = {};
let _focusTask = () => {};

// Readiness data (hardware / backends / token / cached models) is comparatively
// expensive to fetch (a remote server can mean SSH probes), and it barely
// changes minute-to-minute. So cache it and only re-fetch on a "full" render
// (tab open / tab switch), not on every background-monitor tick.
let _readiness = null;
let _readinessAt = 0;
const _READINESS_TTL_MS = 20000;

// Guard against overlapping renders (the monitor tick and a manual switch can
// race). A render in flight wins; a queued one just re-runs after.
let _renderInFlight = false;

export function initDashboard(shared) {
  if (shared.esc) esc = shared.esc;
  if (shared._envState) _envState = shared._envState;
  if (shared._focusTask) _focusTask = shared._focusTask;
}

function _group() {
  return document.querySelector('#cookbook-modal .cookbook-group[data-backend-group="Dashboard"]');
}

// Switch the Cookbook to another tab by clicking its real tab button, so all
// the existing per-tab init (Search/Serve/Dependencies) runs exactly as if the
// user had clicked it themselves. `backend` is the data-backend value, NOT the
// visible label (Models -> Search, Launch -> Serve).
function _switchTab(backend) {
  const body = document.querySelector('#cookbook-modal .cookbook-body');
  if (!body) return;
  const tab = body.querySelector(`.cookbook-tab[data-backend="${backend}"]`);
  if (tab) tab.click();
}

// Map a task/endpoint status string to one of the existing .cookbook-srv-status
// dot modifiers (ok = green glow, fail = red, '' = grey/idle).
function _statusDotClass(status) {
  if (status === 'ready' || status === 'running' || status === 'online') return 'ok';
  if (status === 'error' || status === 'crashed' || status === 'failed' || status === 'offline') return 'fail';
  return '';
}

function _statusLabel(status) {
  if (status === 'ready') return 'ready';
  if (status === 'running') return 'running';
  if (status === 'error' || status === 'crashed' || status === 'failed') return 'error';
  if (status === 'queued') return 'queued';
  if (status === 'completed') return 'done';
  return 'stopped';
}

async function _getJson(url) {
  try {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function _loadReadiness(force) {
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
  if (!force && _readiness && (now - _readinessAt) < _READINESS_TTL_MS) return _readiness;
  const [system, packages, cached] = await Promise.all([
    _getJson('/api/hwfit/system'),
    _getJson('/api/cookbook/packages'),
    _getJson('/api/model/cached'),
  ]);
  _readiness = {
    system: system || {},
    packages: (packages && packages.packages) || [],
    cached: (cached && cached.models) || [],
  };
  _readinessAt = now;
  return _readiness;
}

// ── Section renderers ──────────────────────────────────────────────────

function _runningSectionHtml(serveTasks, endpoints) {
  let h = '<div class="cookbook-dash-section">';
  h += '<div class="cookbook-dash-section-head">';
  h += '<h3 class="cookbook-dash-h3">Running services</h3>';
  h += '<button class="memory-toolbar-btn cookbook-dash-jump" data-dash-launch="1" title="Open the Launch tab to start a model">Start a model</button>';
  h += '</div>';

  if (!serveTasks.length && !endpoints.length) {
    h += '<div class="cookbook-dash-empty">No local servers running and no model endpoints registered yet. Use <b>Start a model</b> to launch one.</div>';
    h += '</div>';
    return h;
  }

  // Local servers launched here (serve tasks). These carry live tok/s.
  if (serveTasks.length) {
    h += '<div class="cookbook-dash-sub">Local servers</div>';
    for (const t of serveTasks) {
      const dot = _statusDotClass(t.status);
      const label = _statusLabel(t.status);
      const live = (t.tps != null && t.tps !== '') ? `<span class="cookbook-dash-metric">${esc(String(t.tps))} tok/s</span>` : '';
      const reqs = (t.reqs != null && t.reqs !== '') ? `<span class="cookbook-dash-metric">${esc(String(t.reqs))} req</span>` : '';
      const where = (t.remote && t.remote !== 'local') ? `<span class="cookbook-dash-host">${esc(t.remote)}</span>` : '';
      h += `<div class="cookbook-dash-row" data-dash-task="${esc(t.session_id)}">`;
      h += `<span class="cookbook-srv-status ${dot}" title="${esc(label)}"></span>`;
      h += `<span class="cookbook-dash-name">${esc(t.model || 'model')}</span>`;
      h += where + live + reqs;
      h += `<span class="cookbook-dash-status">${esc(label)}</span>`;
      h += `<button class="memory-toolbar-btn cookbook-dash-manage" data-dash-task-btn="${esc(t.session_id)}" title="Open this task in the Active tab to view logs, stop or restart it">Manage</button>`;
      h += '</div>';
    }
  }

  // Registered chat endpoints (where the app actually sends chat). Read-only
  // here — managed in Settings. Reachability already comes from the API.
  if (endpoints.length) {
    h += '<div class="cookbook-dash-sub">Model endpoints</div>';
    for (const ep of endpoints) {
      const st = ep.status || (ep.online ? 'online' : 'offline');
      const dot = _statusDotClass(ep.online ? 'online' : 'offline');
      const nModels = (ep.models || []).length;
      const meta = nModels ? `<span class="cookbook-dash-metric">${nModels} model${nModels === 1 ? '' : 's'}</span>` : '';
      h += `<div class="cookbook-dash-row">`;
      h += `<span class="cookbook-srv-status ${dot}" title="${esc(st)}"></span>`;
      h += `<span class="cookbook-dash-name">${esc(ep.name || ep.base_url || 'endpoint')}</span>`;
      h += meta;
      h += `<span class="cookbook-dash-status">${esc(st)}</span>`;
      h += '</div>';
    }
  }

  h += '</div>';
  return h;
}

function _readinessSectionHtml(r) {
  const sys = r.system || {};
  const pkgs = r.packages || [];
  const cached = r.cached || [];

  // Backends we treat as "servers you can launch with".
  const BACKENDS = ['vllm', 'sglang', 'llama_cpp', 'ollama', 'diffusers'];
  const installed = pkgs.filter(p => BACKENDS.includes(p.name) && p.installed).length;
  const backendTotal = pkgs.filter(p => BACKENDS.includes(p.name)).length || BACKENDS.length;

  const vram = Number(sys.gpu_vram_gb || 0);
  const backend = String(sys.backend || '').toUpperCase();
  const hwText = backend
    ? `${esc(backend)}${vram > 0 ? ` · ${vram} GB VRAM` : ''}`
    : (vram > 0 ? `${vram} GB VRAM` : 'CPU only / not scanned');

  const tokenSet = !!_envState.hfTokenConfigured;
  const nCached = cached.filter(m => m.status !== 'stalled').length;

  const row = (ok, label, value, tab) =>
    `<button class="cookbook-dash-readyrow" data-dash-tab="${esc(tab)}">`
    + `<span class="cookbook-srv-status ${ok ? 'ok' : ''}"></span>`
    + `<span class="cookbook-dash-name">${esc(label)}</span>`
    + `<span class="cookbook-dash-status">${esc(value)}</span>`
    + '</button>';

  let h = '<div class="cookbook-dash-section">';
  h += '<div class="cookbook-dash-section-head"><h3 class="cookbook-dash-h3">Setup readiness</h3></div>';
  h += row(!!backend || vram > 0, 'Hardware', hwText, 'Search');
  h += row(installed > 0, 'Backends installed', `${installed} of ${backendTotal}`, 'Dependencies');
  h += row(nCached > 0, 'Models downloaded', nCached ? `${nCached} cached` : 'none yet', 'Search');
  h += row(tokenSet, 'HuggingFace token', tokenSet ? 'set' : 'not set', 'Settings');
  h += '</div>';
  return h;
}

function _attentionSectionHtml(tasks, endpoints) {
  const items = [];

  // Crashed / errored tasks (serve or download) — drill into the Active tab.
  for (const t of tasks) {
    if (t.status === 'error' || t.status === 'crashed' || t.status === 'failed') {
      const why = (t.diagnosis && t.diagnosis.message) ? t.diagnosis.message : (t.type === 'serve' ? 'Serve task failed' : 'Task failed');
      items.push({
        label: `${esc(t.model || t.type || 'task')} — ${esc(why)}`,
        task: t.session_id,
      });
    }
  }

  // Registered endpoints that are enabled but unreachable.
  for (const ep of endpoints) {
    if (ep.is_enabled && ep.online === false) {
      items.push({
        label: `Endpoint "${esc(ep.name || ep.base_url)}" is unreachable`,
        tab: 'Settings',
      });
    }
  }

  let h = '<div class="cookbook-dash-section">';
  h += '<div class="cookbook-dash-section-head"><h3 class="cookbook-dash-h3">Needs attention</h3></div>';
  if (!items.length) {
    h += '<div class="cookbook-dash-empty cookbook-dash-ok"><span class="cookbook-srv-status ok"></span> Nothing needs attention.</div>';
  } else {
    for (const it of items) {
      const attr = it.task ? `data-dash-task-btn="${esc(it.task)}"` : `data-dash-tab="${esc(it.tab)}"`;
      h += `<button class="cookbook-dash-attn" ${attr}>`;
      h += `<span class="cookbook-srv-status fail"></span>`;
      h += `<span class="cookbook-dash-name">${it.label}</span>`;
      h += `<span class="cookbook-dash-arrow">&rsaquo;</span>`;
      h += '</button>';
    }
  }
  h += '</div>';
  return h;
}

function _wire(group) {
  group.querySelectorAll('[data-dash-launch]').forEach(b =>
    b.addEventListener('click', () => _switchTab('Serve')));
  group.querySelectorAll('[data-dash-tab]').forEach(b =>
    b.addEventListener('click', () => _switchTab(b.dataset.dashTab)));
  group.querySelectorAll('[data-dash-task-btn]').forEach(b =>
    b.addEventListener('click', () => _focusTask(b.dataset.dashTaskBtn)));
  // Clicking anywhere on a running-service row (other than the Manage button)
  // also drills into that task.
  group.querySelectorAll('.cookbook-dash-row[data-dash-task]').forEach(row =>
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-dash-task-btn]')) return;
      _focusTask(row.dataset.dashTask);
    }));
}

// Render the Dashboard. Called from:
//   - _wireTabEvents (when the user clicks the Dashboard tab) -> force=true
//   - open()/restore in cookbook.js                           -> force=true
//   - the background monitor in cookbookRunning.js            -> force=false
// On a non-forced tick we skip work entirely unless the Dashboard is the
// visible tab, and we reuse cached readiness data.
export async function _renderDashboard(opts) {
  const force = !!(opts && opts.force);
  const group = _group();
  if (!group) return;
  const visible = !group.classList.contains('hidden');
  if (!visible && !force) return;
  if (_renderInFlight) return;
  _renderInFlight = true;
  try {
    if (!group.dataset.dashInit) {
      group.innerHTML = '<div class="cookbook-dash-loading hwfit-loading">Loading dashboard…</div>';
      group.dataset.dashInit = '1';
    }

    const [status, endpoints, readiness] = await Promise.all([
      _getJson('/api/cookbook/tasks/status'),
      _getJson('/api/model-endpoints'),
      _loadReadiness(force),
    ]);

    const tasks = (status && status.tasks) || [];
    const serveTasks = tasks.filter(t => t.type === 'serve');
    const eps = Array.isArray(endpoints) ? endpoints : [];

    let html = '<div class="admin-card cookbook-dash-card">';
    html += _runningSectionHtml(serveTasks, eps);
    html += _readinessSectionHtml(readiness);
    html += _attentionSectionHtml(tasks, eps);
    html += '</div>';
    group.innerHTML = html;
    _wire(group);
  } catch (e) {
    console.error('[cookbook] renderDashboard failed', e);
  } finally {
    _renderInFlight = false;
  }
}
