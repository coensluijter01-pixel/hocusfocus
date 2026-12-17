// HocusFocus-blok voor PowerPoint (content-invoegtoepassing, proefversie).
// Bewerken: instellen wat het blok doet. Presenteren: bord tonen + actie starten.
import { rpc, store, esc, hydrateIcons } from '../api.js';

hydrateIcons();

const $ = id => document.getElementById(id);
const ROOMS = 'hocusfocus.rooms';
// Office.context bestaat pas na Office.onReady, dus steeds opnieuw kijken
const inOffice = () => typeof Office !== 'undefined' && !!Office.context?.document;
const params = new URLSearchParams(location.search);
const site = location.origin + location.pathname.replace(/ppt\/blok(\.html)?$/, '');

let cfg = {};                 // instellingen van dit blok (staan in de presentatie)
let rooms = store(ROOMS) || [];
let debugOn = params.has('debug') || store('hocusfocus.debug') === true;

function log(...a) {
  if (!debugOn) return;
  const el = $('debug'); el.hidden = false;
  el.textContent = `${new Date().toLocaleTimeString()} ${a.join(' ')}\n` + el.textContent.slice(0, 3000);
}

// ---------- instellingen van dit blok ----------
const settings = {
  load() {
    if (inOffice()) return Office.context.document.settings.get('hocusfocus') || {};
    return store('hocusfocus.blok.test') || {};
  },
  save(v) {
    if (!inOffice()) { store('hocusfocus.blok.test', v); return Promise.resolve(); }
    Office.context.document.settings.set('hocusfocus', v);
    return new Promise((ok, fail) => Office.context.document.settings.saveAsync(r =>
      r.status === Office.AsyncResultStatus.Succeeded ? ok() : fail(r.error)));
  },
};

// Welke dia is nu geselecteerd of te zien? (null als PowerPoint het niet zegt)
function currentSlideId() {
  if (!inOffice()) return Promise.resolve(null);
  return new Promise(ok => {
    try {
      Office.context.document.getSelectedDataAsync(Office.CoercionType.SlideRange, r => {
        ok(r.status === Office.AsyncResultStatus.Succeeded ? r.value?.slides?.[0]?.id ?? null : null);
      });
    } catch { ok(null); }
  });
}

function activeView() {
  if (!inOffice()) return Promise.resolve(params.get('view') || 'edit');
  return new Promise(ok => {
    try { Office.context.document.getActiveViewAsync(r => ok(r.value || 'edit')); }
    catch { ok('edit'); }
  });
}

// ---------- start ----------
async function start() {
  cfg = settings.load();
  const view = await activeView();
  log('view', view, 'cfg', JSON.stringify(cfg));
  if (view === 'read') present(); else setup();
  if (inOffice()) {
    try {
      Office.context.document.addHandlerAsync(Office.EventType.ActiveViewChanged, e => {
        log('view changed', e.activeView);
        if (e.activeView === 'read') present(); else setup();
      });
    } catch { /* oudere PowerPoint: dan herlaadt het blok vanzelf */ }
  }
}

if (typeof Office !== 'undefined' && Office.onReady) Office.onReady(() => start());
else start();

// =================================================================
// Bewerken
// =================================================================
function setup() {
  stopWatching();
  $('present').hidden = true; $('setup').hidden = false;
  rooms = store(ROOMS) || [];
  const linked = rooms.length > 0;
  $('link-section').hidden = linked;
  $('setup-form').hidden = !linked;
  if (!linked) return;

  $('room').innerHTML = rooms.map(r => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.code)})</option>`).join('');
  $('room').value = rooms.some(r => r.id === cfg.roomId) ? cfg.roomId : rooms[0].id;
  $('action').value = cfg.action || 'board';
  $('view').value = cfg.view || 'auto';
  $('minutes').value = cfg.minutes || 10;
  $('tlabel').value = cfg.label || '';
  $('pkind').value = cfg.kind || 'choice';
  $('pq').value = cfg.question || '';
  $('popts').value = (cfg.options || []).join('; ');
  $('fmsg').value = cfg.message || '';
  $('furl').value = cfg.focusUrl || '';
  $('ftitle').value = cfg.focusTitle || '';
  $('gsize').value = String(cfg.size || 3);
  $('auto').checked = !!cfg.auto;
  showOptions();
  loadModes();
}

function showOptions() {
  const a = $('action').value;
  document.querySelectorAll('.opt').forEach(el => el.classList.toggle('on', el.dataset.for === a));
  $('popts-cell').classList.toggle('on', a === 'poll' && $('pkind').value === 'choice');
  $('auto-section').hidden = a === 'board';
}
$('action').addEventListener('change', showOptions);
$('pkind').addEventListener('change', showOptions);
$('room').addEventListener('change', loadModes);

async function loadModes() {
  const r = rooms.find(x => x.id === $('room').value);
  if (!r) return;
  try {
    const s = await rpc('kf_teacher_state', { p_room: r.id, p_token: r.token });
    $('mode').innerHTML = s.configs.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    if (cfg.modeId) $('mode').value = cfg.modeId;
  } catch { $('mode').innerHTML = '<option value="">Kon lesstanden niet laden</option>'; }
}

// docentlink plakken
function parseTeacherLink(text) {
  try {
    const h = new URLSearchParams(new URL(text.trim()).hash.slice(1));
    if (!h.get('r') || !h.get('t')) return null;
    return { id: h.get('r'), token: h.get('t'), code: h.get('c') || '', name: h.get('n') || 'Lokaal' };
  } catch { return null; }
}
$('link-btn').addEventListener('click', async () => {
  const r = parseTeacherLink($('teacher-link').value);
  if (!r) { $('setup-sub').textContent = 'Dat lijkt geen docentlink. Kopieer hem opnieuw uit het docentenscherm.'; return; }
  try { await rpc('kf_teacher_state', { p_room: r.id, p_token: r.token }); }
  catch { $('setup-sub').textContent = 'Deze docentlink werkt niet (meer).'; return; }
  rooms = rooms.filter(x => x.id !== r.id).concat(r); store(ROOMS, rooms);
  $('teacher-link').value = ''; $('setup-sub').textContent = 'Gekoppeld. Kies nu wat dit blok doet.';
  setup();
});
$('add-room').addEventListener('click', () => { $('setup-form').hidden = true; $('link-section').hidden = false; $('teacher-link').focus(); });

$('setup-form').addEventListener('submit', async e => {
  e.preventDefault();
  const r = rooms.find(x => x.id === $('room').value);
  $('saved').textContent = 'Bewaren';
  try {
    const boardKey = await rpc('kf_board_key', { p_room: r.id, p_token: r.token, p_new: false });
    const slideId = await currentSlideId();
    cfg = {
      roomId: r.id, roomName: r.name, boardKey, slideId,
      action: $('action').value, view: $('view').value,
      minutes: Math.min(90, Math.max(1, Number($('minutes').value) || 10)), label: $('tlabel').value.trim(),
      kind: $('pkind').value, question: $('pq').value.trim(),
      options: $('popts').value.split(/[;\n]/).map(s => s.trim()).filter(Boolean),
      modeId: $('mode').value, modeName: $('mode').selectedOptions[0]?.textContent || '',
      message: $('fmsg').value.trim(), size: Number($('gsize').value),
      focusUrl: $('furl').value.trim(), focusTitle: $('ftitle').value.trim(),
      auto: $('auto').checked && $('action').value !== 'board',
    };
    await settings.save(cfg);
    $('saved').textContent = `Bewaard. ${describe(cfg)}.`;
    log('saved', JSON.stringify(cfg));
  } catch (err) { $('saved').textContent = `Niet bewaard: ${err.message || err}`; }
});

// triple-klik op het icoon: diagnose aan/uit (voor het testen van automatisch starten)
document.querySelector('.setup-head .app-icon')?.addEventListener('click', e => {
  if (e.detail !== 3) return;
  debugOn = !debugOn; store('hocusfocus.debug', debugOn);
  $('setup-sub').textContent = debugOn ? 'Diagnose staat aan.' : 'Diagnose staat uit.';
});

function describe(c) {
  return {
    board: 'Laat het bord zien',
    timer: `Start een timer van ${c.minutes} minuten`,
    poll: 'Start een snelle check',
    pick: 'Kiest een leerling',
    mode: `Zet lesstand ${c.modeName} aan`,
    focus: `Iedereen naar ${c.focusTitle || (c.focusUrl || '').replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}`,
    freeze: 'Bevriest de schermen',
    unfreeze: 'Geeft de schermen vrij',
    groups: `Maakt groepjes van ${c.size}`,
  }[c.action] || 'Laat het bord zien';
}

// =================================================================
// Presenteren
// =================================================================
let watchId = null, firedThisVisit = false, lastSeenOwn = false;

function boardView(c) {
  return { board: c.view || 'auto', timer: 'timer', poll: 'check', pick: 'beurt', groups: 'groepjes', focus: 'focus' }[c.action] || 'auto';
}

function present() {
  $('setup').hidden = true; $('present').hidden = false;
  if (!cfg.boardKey) {
    $('board').srcdoc = `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color:#666">Dit HocusFocus-blok is nog niet ingesteld.</body>`;
    return;
  }
  const src = `${site}bord.html?toon=${encodeURIComponent(boardView(cfg))}#${cfg.boardKey}`;
  if ($('board').src !== src) $('board').src = src;

  const canAct = cfg.action && cfg.action !== 'board';
  const teacher = rooms.find(r => r.id === cfg.roomId) || (store(ROOMS) || []).find(r => r.id === cfg.roomId);
  $('go').hidden = true;
  if (!canAct) return;
  if (!teacher) { log('geen docenttoken op deze computer'); return; }

  $('go-label').textContent = describe(cfg);
  $('go').hidden = false;
  if (cfg.auto) watchForSlide();
}

$('go').addEventListener('click', () => run('knop'));

// Proef: automatisch starten zodra deze dia in beeld is.
// PowerPoint heeft hier geen officiële gebeurtenis voor. We gebruiken alleen signalen
// die echt iets over déze dia zeggen, zodat een timer op dia 7 niet al bij dia 1 start:
// 1. PowerPoint meldt welke dia er te zien is en dat is de dia van dit blok;
// 2. het blok was onzichtbaar en wordt zichtbaar (als PowerPoint blokken op andere dia's verbergt).
// Geeft PowerPoint geen van beide, dan blijft de startknop staan.
let sawHidden = false;
document.addEventListener('visibilitychange', () => {
  log('zichtbaarheid', document.visibilityState);
  if (document.visibilityState === 'hidden') { sawHidden = true; firedThisVisit = false; return; }
  if (sawHidden && cfg.auto && !$('present').hidden && !firedThisVisit && !recentlyFired()) run('auto (zichtbaar)');
});

function watchForSlide() {
  stopWatching();
  firedThisVisit = false;
  watchId = setInterval(async () => {
    const id = await currentSlideId();
    if (id == null || cfg.slideId == null) return;     // geen betrouwbare dia-informatie: knop blijft
    const own = id === cfg.slideId;
    if (own && !lastSeenOwn) firedThisVisit = false;     // opnieuw op deze dia gekomen
    lastSeenOwn = own;
    log('dia', id, own ? '(deze)' : '');
    if (own && !firedThisVisit && !recentlyFired()) run('auto (dia)');
  }, 800);
}
function stopWatching() { clearInterval(watchId); watchId = null; }

const firedKey = () => `hocusfocus.fired.${cfg.roomId}.${cfg.slideId}.${cfg.action}`;
function recentlyFired() { return Date.now() - (Number(sessionStorage.getItem(firedKey())) || 0) < 20000; }

async function run(how) {
  firedThisVisit = true;
  sessionStorage.setItem(firedKey(), String(Date.now()));
  const r = (store(ROOMS) || []).find(x => x.id === cfg.roomId);
  if (!r) return;
  const p = { p_room: r.id, p_token: r.token };
  try {
    if (cfg.action === 'timer') await rpc('kf_timer', { ...p, p_action: 'start', p_seconds: cfg.minutes * 60, p_label: cfg.label });
    if (cfg.action === 'poll') await rpc('kf_poll_start', { ...p, p_kind: cfg.kind, p_question: cfg.question,
      p_options: cfg.kind === 'choice' ? (cfg.options.length >= 2 ? cfg.options : ['A', 'B', 'C', 'D']) : null });
    if (cfg.action === 'pick') await rpc('kf_pick', p);
    if (cfg.action === 'mode') await rpc('kf_set_active', { ...p, p_config: cfg.modeId || null });
    if (cfg.action === 'freeze') await rpc('kf_set_frozen', { ...p, p_frozen: true, p_message: cfg.message });
    if (cfg.action === 'unfreeze') await rpc('kf_set_frozen', { ...p, p_frozen: false, p_message: '' });
    if (cfg.action === 'groups') await rpc('kf_groups', { ...p, p_size: cfg.size });
    if (cfg.action === 'focus') await rpc('kf_set_focus', { ...p, p_title: cfg.focusTitle, p_url: cfg.focusUrl });
    log('gestart via', how);
    $('go').hidden = true;
    $('done-label').textContent = 'Gestart';
    $('done').hidden = false;
    setTimeout(() => { $('done').hidden = true; $('go').hidden = false; $('go-label').textContent = 'Nog een keer'; }, 5000);
  } catch (err) {
    log('fout', err.message);
    $('done-label').textContent = err.message;
    $('done').hidden = false;
  }
}
