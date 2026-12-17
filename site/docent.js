import { rpc, store, esc, toast, icon, hydrateIcons, initials, mmss, makeClock, offline, nextDelay, useAuth } from './api.js';
import * as auth from './auth.js';
import { PAKKETTEN } from './pakketten.js';

hydrateIcons();
useAuth(auth.accessToken);

const $ = id => document.getElementById(id);
const ROOMS = 'hocusfocus.rooms';
const CURRENT = 'hocusfocus.current';
const SIGNAL_LABEL = { groen: 'Snap het', oranje: 'Twijfel', rood: 'Hulp nodig' };

let rooms = store(ROOMS) || [];          // lokalen op deze computer: [{ id, token, code, name }]
let mine = [];                           // lokalen in het account van de ingelogde docent: [{ id, code, name }]
const focusPrefs = store('hocusfocus.focus') || { strict: false };
let room = null;                         // het open lokaal uit `rooms`
let state = null;                        // laatste antwoord van kf_teacher_state
let timer = null;
let editing = null;                      // lesstand die in de sheet open staat
let filter = 'all';
let boardKey = null;

const call = (fn, args = {}) => rpc(fn, { p_room: room.id, p_token: room.token || null, ...args });
const saveRooms = () => store(ROOMS, rooms);
const act = (fn, args) => call(fn, args).catch(err => { toast(err.message, 'info'); throw err; });

// ---------- docentlink (#r=..&t=..) ----------
(function importFromHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.get('r') || !h.get('t')) return;
  const r = { id: h.get('r'), token: h.get('t'), code: h.get('c') || '', name: h.get('n') || 'Lokaal' };
  rooms = rooms.filter(x => x.id !== r.id).concat(r);
  saveRooms(); store(CURRENT, r.id);
  history.replaceState(null, '', location.pathname);
})();

// ---------- account ----------
// Alle lokalen die de docent kan openen: die uit het account (eventueel met token van deze
// computer erbij) en die alleen op deze computer staan.
function allRooms() {
  const ids = new Set(mine.map(r => r.id));
  return [...mine.map(r => ({ ...r, token: rooms.find(x => x.id === r.id)?.token || null, owned: true })),
          ...rooms.filter(r => !ids.has(r.id))];
}
async function loadMine() {
  if (!auth.user()) { mine = []; return; }
  try { mine = await rpc('kf_my_rooms'); }
  catch (err) { if (!auth.user() || err.status === 401 || err.status === 403) { auth.forget(); mine = []; } }
}
let providerList = null;
async function renderAccount() {
  providerList ??= await auth.providers();
  const u = auth.user();
  $('account-section').hidden = !u && !providerList.length;
  if (u) {
    $('account').innerHTML = `
      <div class="cell">
        <span class="tile" style="background:var(--blue)">${icon('person')}</span>
        <span class="grow who"><span>${esc(u.name || u.email)}</span>${u.name && u.email ? `<span class="detail">${esc(u.email)}</span>` : ''}</span>
        <button class="btn-plain" type="button" id="sign-out">Log uit</button>
      </div>`;
    $('account-footer').innerHTML = 'Je lokalen en lesstanden staan op elke computer klaar als je inlogt. <button class="btn-inline" type="button" id="delete-account">Verwijder account</button>';
  } else {
    $('account').innerHTML = providerList.map(p => `
      <button class="cell tint" type="button" data-login="${p}">${icon('person', 'cell-glyph')}Log in met ${auth.PROVIDERS[p]}</button>`).join('');
    $('account-footer').textContent = 'Met een account staan je lokalen en lesstanden op elke computer klaar. HocusFocus bewaart dan alleen je naam en e-mailadres. Zonder account werkt alles ook, met een docentlink.';
  }
}
async function claim(list) {
  try {
    const n = await rpc('kf_claim_rooms', { p_rooms: list.map(r => ({ id: r.id, token: r.token })) });
    await loadMine();
    if (!n) toast('Dat lokaal hoort al bij een ander account', 'info');
    else toast(n === 1 ? 'Lokaal staat in je account' : `${n} lokalen staan in je account`, 'person');
  } catch (err) { toast(err.message, 'info'); }
}

// ---------- lokalen ----------
const roomRow = r => `
    <button class="cell room-row" type="button" data-id="${esc(r.id)}">
      <span class="grow">${esc(r.name)}</span>
      <span class="code">${esc(r.code)}</span>
      ${icon('chevron', 'chev')}
    </button>`;

function showStart(msg = '') {
  clearTimeout(timer); room = null; state = null; boardKey = null;
  $('dash').hidden = true; $('start').hidden = false;
  $('start-error').textContent = msg;
  const u = auth.user();
  const ids = new Set(mine.map(r => r.id));
  const list = u ? allRooms().filter(r => r.owned) : rooms;
  const local = u ? rooms.filter(r => !ids.has(r.id)) : [];
  $('rooms-head').hidden = !u;
  $('rooms-section').hidden = !list.length && !u;
  $('rooms').innerHTML = list.length ? list.map(roomRow).join('')
    : '<div class="cell secondary">Nog geen lokalen in je account</div>';
  $('local-section').hidden = !local.length;
  $('local-rooms').innerHTML = local.map(r => `
    <div class="mode-row">${roomRow(r)}<button class="btn-tinted claim" type="button" data-claim="${esc(r.id)}">Zet in account</button></div>`).join('');
  renderAccount();
  document.title = 'Lokalen | HocusFocus';
  if (!allRooms().length) $('new-room-name').focus();
}

$('start').addEventListener('click', async e => {
  const b = e.target.closest('.room-row');
  if (b) return openRoom(allRooms().find(r => r.id === b.dataset.id));
  const c = e.target.closest('[data-claim]');
  if (c) { await claim(rooms.filter(r => r.id === c.dataset.claim)); return showStart(); }
  const l = e.target.closest('[data-login]');
  if (l) return auth.signIn(l.dataset.login);
  if (e.target.closest('#sign-out')) {
    await auth.signOut(); mine = []; store(CURRENT, null);
    toast('Uitgelogd', 'person'); return showStart();
  }
  if (e.target.closest('#delete-account')) {
    if (!confirm('Account verwijderen? Al je lokalen met hun lesstanden worden ook verwijderd, en hun codes werken niet meer. Dit kun je niet ongedaan maken.')) return;
    try { await rpc('kf_delete_account'); } catch (err) { return toast(err.message, 'info'); }
    const gone = new Set(mine.map(r => r.id));
    rooms = rooms.filter(r => !gone.has(r.id)); saveRooms();
    auth.forget(); mine = []; store(CURRENT, null);
    toast('Account verwijderd', 'trash'); return showStart();
  }
});

$('new-room').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('new-room-name').value.trim();
  try {
    const r = await rpc('kf_create_room', { p_name: name });
    const entry = { id: r.room_id, token: r.teacher_token, code: r.code, name: name || 'Mijn lokaal' };
    rooms.push(entry); saveRooms();
    if (auth.user()) mine.push({ id: entry.id, code: entry.code, name: entry.name });
    $('new-room-name').value = '';
    openRoom(entry);
  } catch (err) { $('start-error').textContent = err.status === 429 ? 'Je hebt net heel veel lokalen gemaakt. Probeer het over een uur opnieuw.' : err.message; }
});

$('to-rooms').addEventListener('click', () => { store(CURRENT, null); showStart(); });

// ---------- dashboard ----------
function openRoom(r) {
  room = r; store(CURRENT, r.id); boardKey = null; prevKinds = null; alerted.clear();
  $('start').hidden = true; $('dash').hidden = false;
  $('code').textContent = r.code; $('room-name').value = r.name;
  $('desks').innerHTML = ''; $('modes').innerHTML = ''; $('summary').textContent = ''; $('live').innerHTML = '';
  for (const k in lastHtml) delete lastHtml[k];
  lastLive = '';
  refresh();
}

let fails = 0;
async function refresh() {
  clearTimeout(timer);
  if (!room) return;
  const cur = room;
  try {
    const r = await call('kf_teacher_state');
    if (room !== cur) return;                        // ander lokaal geopend of verwijderd terwijl dit liep
    state = r;
    fails = 0; offline(false);
    render();
  } catch (err) {
    if (room !== cur) return;
    if (err.status === 403 || /geen toegang/.test(err.message)) {
      store(CURRENT, null);
      if (!room.token) {                             // lokaal uit het account
        await loadMine();
        return showStart(auth.user() ? 'Dit lokaal bestaat niet meer.' : 'Log opnieuw in om dit lokaal te openen.');
      }
      rooms = rooms.filter(x => x.id !== room.id); saveRooms();
      return showStart('Dit lokaal bestaat niet meer, of de docentlink klopt niet.');
    }
    fails++; if (fails >= 2) offline(true);
  }
  timer = setTimeout(refresh, nextDelay(1500, 6000, fails));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && room) refresh(); });

function kind(s) {
  const limit = s.status === 'focus' ? 15 : 120;   // tabbladen op de achtergrond melden zich trager
  return s.seen_seconds > limit ? 'off' : s.status;
}

function render() {
  const r = state.room;
  if (room.code !== r.code || room.name !== r.name) {
    room.code = r.code; room.name = r.name;
    for (const x of [...rooms, ...mine]) if (x.id === r.id) { x.code = r.code; x.name = r.name; }
    saveRooms();
  }
  $('claim-room').hidden = !(auth.user() && !r.owned && room.token);
  $('tool-hosts-detail').textContent = r.extra_hosts?.length ? `${r.extra_hosts.length}` : '';
  $('code').textContent = r.code;
  if (document.activeElement !== $('room-name')) $('room-name').value = r.name;
  document.title = `${r.name} | HocusFocus`;

  renderModes(r);

  // vergrendelen en slot
  $('lock-toggle').checked = r.browser_lock;
  $('joinlock-toggle').checked = r.join_locked;
  {
    const here = state.students.filter(x => kind(x) !== 'off');
    const prot = here.filter(x => x.protected).length;
    $('lock-footer').textContent = r.browser_lock
      ? `${prot} van ${here.length} leerlingen hebben de extensie aan. Zij kunnen alleen de websites van de lesstand openen.`
      : 'Vergrendelen werkt bij leerlingen met de HocusFocus-extensie voor Chrome of Edge. Op slot: niemand kan er nog bij met de code.';
  }

  // bevriezen
  $('freeze-toggle').checked = r.frozen;
  $('frozen-banner').hidden = !r.frozen;
  if (document.activeElement !== $('freeze-msg') && r.frozen) $('freeze-msg').value = r.freeze_message;

  const people = state.students.map(s => ({ ...s, kind: kind(s) }));
  checkLeavers(people);
  renderTools(people);
  renderLive(people);
  renderQueue(people);
  renderClass(people);
}

function renderModes(r) {
  const rows = [{ id: '', name: 'Geen lesstand', detail: 'Leerlingen wachten' }, ...state.configs.map(c => ({
    id: c.id, name: c.name, editable: true,
    detail: c.links.length ? `${c.links.length} website${c.links.length === 1 ? '' : 's'}` : 'Zonder websites',
  }))];
  const active = r.active_config_id || '';
  setHtml('modes', rows.map(m => `
    <div class="mode-row${m.id === active ? ' selected' : ''}">
      <button class="cell pick" type="button" role="radio" aria-checked="${m.id === active}" data-id="${m.id}">
        ${icon('check', 'check')}
        <span class="grow"><span>${esc(m.name)}</span><span class="detail">${m.detail}</span></span>
      </button>
      ${m.editable ? `<button class="edit" type="button" data-edit="${m.id}" aria-label="Wijzig ${esc(m.name)}">${icon('info')}</button>` : ''}
    </div>`).join('') + `
    <div class="mode-row add"><button class="cell" type="button" id="add-mode">${icon('plus', 'check show')}<span class="grow">Nieuwe lesstand</span></button></div>`);
}

// ---------- melding bij wegklikken ----------
let prevKinds = null;            // id -> vorige status
let flash = new Set();           // kaarten die even oplichten
let audio = null;
const alertPrefs = store('hocusfocus.alerts') || { on: true, sound: false };
$('alert-toggle').checked = alertPrefs.on;
$('sound-toggle').checked = alertPrefs.sound;
$('alert-toggle').addEventListener('change', e => { alertPrefs.on = e.target.checked; store('hocusfocus.alerts', alertPrefs); });
$('sound-toggle').addEventListener('change', e => {
  alertPrefs.sound = e.target.checked; store('hocusfocus.alerts', alertPrefs);
  if (alertPrefs.sound) { ensureAudio(); ding(); }
});
function ensureAudio() { try { audio ||= new AudioContext(); audio.resume(); } catch { audio = null; } }
function ding() {
  if (!audio) return;
  const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(660, t + .18);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.18, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .45);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .5);
}
let removedByMe = new Set();     // leerlingen die de docent zelf uit het lokaal haalde
const alerted = new Set();       // al gemeld in deze wegklik-periode
let prevNames = new Map();
function checkLeavers(people) {
  const now = new Map(people.map(p => [p.id, p.kind]));
  if (prevKinds && alertPrefs.on) {
    const gone = [...prevKinds.keys()].filter(id => !now.has(id) && !removedByMe.has(id));
    if (gone.length) {
      const names = gone.map(id => (prevNames.get(id) || 'Iemand').split(' ')[0]);
      toast(names.length === 1 ? `${names[0]} verliet de les` : `${names.slice(0, -1).join(', ')} en ${names.at(-1)} verlieten de les`, 'leave');
      if (alertPrefs.sound) ding();
    }
  }
  prevNames = new Map(people.map(p => [p.id, p.name]));
  // Pas melden als iemand minstens 3 seconden weg is: kort wisselen (bijv. tussen twee
  // HocusFocus-tabbladen) geeft zo geen valse melding. Iedere wegklik-periode één melding.
  const left = [];
  for (const p of people) {
    if (p.kind !== 'weg') { alerted.delete(p.id); continue; }
    if (alerted.has(p.id) || p.away_seconds < 3) continue;
    alerted.add(p.id);
    if (prevKinds) left.push(p);              // bij het openen van het scherm niet alles melden
  }
  if (left.length && alertPrefs.on && !state.room.frozen) {
    left.forEach(p => flash.add(p.id));
    setTimeout(() => { left.forEach(p => flash.delete(p.id)); }, 4000);
    const names = left.map(p => p.name.split(' ')[0]);
    toast(names.length === 1 ? `${names[0]} klikte weg` : `${names.slice(0, -1).join(', ')} en ${names.at(-1)} klikten weg`, 'bell');
    if (alertPrefs.sound) ding();
  }
  prevKinds = now;
}

function renderTools(people) {
  const t = state.timer;
  $('tool-timer-detail').textContent = t ? (t.paused ? 'Gepauzeerd' : 'Loopt') : '';
  $('tool-timer-detail').classList.toggle('on', !!t);
  const p = state.poll;
  $('tool-poll-detail').textContent = p ? (p.open ? `${state.results?.answered || 0} van ${people.filter(x => x.kind !== 'off').length}` : 'Gesloten') : '';
  $('tool-poll-detail').classList.toggle('on', !!p);
  $('tool-groups-detail').textContent = state.groups_size ? `Per ${state.groups_size}` : '';
  $('tool-focus-detail').textContent = state.focus ? 'Aan' : '';
  $('tool-focus-detail').classList.toggle('on', !!state.focus);
}

// ---------- live-kaarten ----------
const clock = makeClock(t => {
  const el = document.querySelector('[data-clock]');
  if (!el || !t) return;
  el.textContent = mmss(t.left);
  el.classList.toggle('done', t.done);
  const bar = document.querySelector('[data-progress]');
  if (bar && t.total) bar.style.width = `${Math.min(100, 100 * t.left / t.total)}%`;
});
let lastLive = '';

function renderLive(people) {
  const cards = [];
  const activeCfg = state.configs.find(c => c.id === state.room.active_config_id);
  const f = state.focus;
  const blockedHosts = state.room.browser_lock ? (state.room.blocked_hosts || []) : [];
  const extraHosts = state.room.extra_hosts || [];
  const hostsBlock = (blockedHosts.length || (state.room.browser_lock && extraHosts.length)) ? `
      <div class="hosts">
        ${blockedHosts.map(b => `
          <div class="host-row">
            <span class="grow"><b>${esc(b.host)}</b><span class="subhead secondary num">${b.n}× tegengehouden</span></span>
            <button class="btn-tinted" type="button" data-host-allow="${esc(b.host)}">Toestaan</button>
            <button class="btn-icon small" type="button" data-host-dismiss="${esc(b.host)}" aria-label="Verberg ${esc(b.host)}" title="Verbergen">${icon('xfill')}</button>
          </div>`).join('')}
        ${extraHosts.length ? `<p class="subhead secondary extra"><button class="btn-inline" type="button" data-hosts-open>${extraHosts.length} website${extraHosts.length === 1 ? '' : 's'} altijd toegestaan</button></p>` : ''}
      </div>` : '';
  if (activeCfg || f || hostsBlock) {
    const here = people.filter(x => x.kind !== 'off');
    const opened = here.filter(x => x.focus_opened).length;
    const focusBlock = f ? `
      <div class="focus-now">
        <span class="tile" style="background:var(--indigo)">${icon('target')}</span>
        <span class="grow"><b>Iedereen naar ${esc(f.title)}</b><span class="subhead secondary num">${opened} van ${here.length} geopend${f.strict ? ' · alleen deze website' : ''}</span></span>
        <button class="btn-tinted" data-focus="stop">Stop focus</button>
      </div>` : '';
    const chips = activeCfg ? `
      <div class="chips">${activeCfg.links.map((l, i) => `
        <span class="chip${f && f.url === l.url ? ' on' : ''}">
          <span class="chip-t" title="${esc(l.url)}">${esc(l.title)}</span>
          <button type="button" data-focus-link="${i}" title="Focus: iedereen naar ${esc(l.title)}" aria-label="Focus op ${esc(l.title)}">${icon('target')}</button>
          <button type="button" data-remove-link="${i}" title="Haal weg uit deze lesstand" aria-label="Haal ${esc(l.title)} weg">${icon('xfill')}</button>
        </span>`).join('')}
        <form class="chip-add" data-add-link>
          <input type="text" name="url" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="Website toevoegen" aria-label="Website toevoegen aan deze lesstand">
          <button type="submit" aria-label="Voeg toe">${icon('plus')}</button>
        </form>
      </div>` : '';
    cards.push(`
      <section class="card wide" aria-label="Actieve lesstand">
        <div class="card-head"><span class="tile" style="background:var(--blue)">${icon('check')}</span>
          <span class="name">${activeCfg ? `Nu actief: ${esc(activeCfg.name)}` : f ? 'Focus' : 'Vergrendeling'}</span></div>
        ${focusBlock}
        ${chips}
        ${hostsBlock ? `<div class="hosts-head subhead secondary">${blockedHosts.length ? 'Tegengehouden door de extensie. Is het een inlogpagina van een methode? Sta hem dan toe.' : ''}</div>${hostsBlock}` : ''}
      </section>`);
  }
  const t = state.timer;
  if (t) cards.push(`
    <section class="card" aria-label="Timer">
      <div class="card-head"><span class="tile" style="background:var(--orange)">${icon('timer')}</span><span class="name">Timer</span>
        ${t.paused ? '<span class="pill">Gepauzeerd</span>' : ''}</div>
      <div class="clock" data-clock aria-live="off"></div>
      ${t.label ? `<div class="clock-label">${esc(t.label)}</div>` : ''}
      <div class="progress"><span data-progress></span></div>
      <div class="card-actions">
        ${t.paused
          ? `<button class="btn-tinted" data-timer="resume">${icon('play')}Hervat</button>`
          : `<button class="btn-tinted" data-timer="pause">${icon('pause')}Pauzeer</button>`}
        <button class="btn-tinted" data-timer="add">+1 minuut</button>
        <button class="btn-tinted red" data-timer="stop">Stop</button>
      </div>
    </section>`);

  const p = state.poll;
  if (p) {
    const res = state.results || { answered: 0, counts: {}, texts: [] };
    const here = people.filter(x => x.kind !== 'off');
    const missing = here.filter(x => !x.answer).map(x => x.name);
    let body = '';
    if (p.kind === 'text') {
      body = res.texts?.length
        ? `<ul class="answers">${res.texts.map(a => `<li>${esc(a)}</li>`).join('')}</ul>`
        : '<p class="missing">Nog geen antwoorden.</p>';
    } else {
      const opts = p.kind === 'scale' ? ['1', '2', '3', '4', '5'] : p.options;
      const max = Math.max(1, ...opts.map(o => res.counts?.[o] || 0));
      body = `<div class="bars">${opts.map((o, i) => {
        const n = res.counts?.[o] || 0;
        const label = p.kind === 'scale' ? `${o}` : `${String.fromCharCode(65 + i)}. ${esc(o)}`;
        return `<div class="bar"><span>${label}</span><span class="n">${n}</span><div class="track"><span style="width:${100 * n / max}%"></span></div></div>`;
      }).join('')}</div>`;
    }
    cards.push(`
      <section class="card" aria-label="Snelle check">
        <div class="card-head"><span class="tile" style="background:var(--green)">${icon('chart')}</span><span class="name">Snelle check</span>
          <span class="pill ${p.open ? 'open' : ''}">${p.open ? 'Open' : 'Gesloten'}</span></div>
        ${p.question ? `<div class="poll-q">${esc(p.question)}</div>` : ''}
        <div class="subhead secondary num">${res.answered} van ${here.length} beantwoord</div>
        ${body}
        ${p.open && missing.length && missing.length <= 12 ? `<p class="missing">Nog niet: ${esc(missing.join(', '))}</p>` : ''}
        <div class="card-actions">
          <button class="btn-tinted" data-poll="${p.open ? 'close' : 'open'}">${p.open ? 'Sluit vraag' : 'Heropen'}</button>
          <button class="btn-tinted" data-poll="${p.show ? 'hide' : 'show'}">${p.show ? 'Verberg op bord' : 'Toon op bord'}</button>
          <button class="btn-tinted red" data-poll="clear">Stop</button>
        </div>
      </section>`);
  }

  if (state.picked) cards.push(`
    <section class="card" aria-label="Aan de beurt">
      <div class="card-head"><span class="tile" style="background:var(--blue)">${icon('dice')}</span><span class="name">Aan de beurt</span></div>
      <div class="picked-name">${esc(state.picked.name)}</div>
      <div class="card-actions">
        <button class="btn-tinted" data-pick="again">${icon('dice')}Nog iemand</button>
        <button class="btn-tinted red" data-pick="clear">Klaar</button>
      </div>
    </section>`);

  if (state.groups_size) {
    const groups = {};
    people.filter(s => s.group_no).forEach(s => (groups[s.group_no] ||= []).push(s.name));
    cards.push(`
      <section class="card" aria-label="Groepjes">
        <div class="card-head"><span class="tile" style="background:var(--teal)">${icon('groups')}</span><span class="name">Groepjes</span></div>
        <div class="groups-list">${Object.keys(groups).sort((a, b) => a - b).map(n => `<div><b>Groep ${n}</b>${esc(groups[n].join(', '))}</div>`).join('')}</div>
        <div class="card-actions">
          <button class="btn-tinted" data-groups="again">Verdeel opnieuw</button>
          <button class="btn-tinted red" data-groups="clear">Stop groepjes</button>
        </div>
      </section>`);
  }

  const html = cards.join('');
  // niet opnieuw tekenen terwijl de docent een adres aan het typen is
  const a = document.activeElement;
  const typing = a?.closest?.('[data-add-link]') && a.value;
  const refocus = a?.closest?.('[data-add-link]');
  if (html !== lastLive && !typing) {
    $('live').innerHTML = html; lastLive = html;
    if (refocus) $('live').querySelector('[data-add-link] input')?.focus();
  }
  clock.set(t || null);
}

$('live').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || b.closest('[data-add-link]')) return;   // toevoegknop loopt via submit
  if (b.dataset.hostsOpen !== undefined) return openHosts();
  const activeCfg = state.configs.find(c => c.id === state.room.active_config_id);
  try {
    if (b.dataset.focus === 'stop') await act('kf_set_focus', { p_title: null, p_url: null });
    if (b.dataset.hostAllow) { await act('kf_host', { p_host: b.dataset.hostAllow, p_action: 'allow' }); toast(`${b.dataset.hostAllow} toegestaan`, 'check'); }
    if (b.dataset.hostDismiss) await act('kf_host', { p_host: b.dataset.hostDismiss, p_action: 'dismiss' });
    if (b.dataset.hostRemove) await act('kf_host', { p_host: b.dataset.hostRemove, p_action: 'remove' });
    if (b.dataset.focusLink && activeCfg) {
      const l = activeCfg.links[Number(b.dataset.focusLink)];
      if (state.focus?.url === l.url) await act('kf_set_focus', { p_title: null, p_url: null });
      else { await act('kf_set_focus', { p_title: l.title, p_url: l.url, p_strict: focusPrefs.strict }); toast(`Iedereen naar ${l.title}`, 'target'); }
    }
    if (b.dataset.removeLink && activeCfg) {
      const links = activeCfg.links.filter((_, i) => i !== Number(b.dataset.removeLink));
      await act('kf_save_config', { p_config: activeCfg.id, p_name: activeCfg.name, p_instruction: activeCfg.instruction, p_links: links });
    }
    if (b.dataset.timer) await act('kf_timer', { p_action: b.dataset.timer, p_seconds: b.dataset.timer === 'add' ? 60 : null, p_label: null });
    if (b.dataset.poll === 'close') await act('kf_poll_set', { p_open: false, p_show: null });
    if (b.dataset.poll === 'open') await act('kf_poll_set', { p_open: true, p_show: null });
    if (b.dataset.poll === 'show') await act('kf_poll_set', { p_open: null, p_show: true });
    if (b.dataset.poll === 'hide') await act('kf_poll_set', { p_open: null, p_show: false });
    if (b.dataset.poll === 'clear') await act('kf_poll_clear');
    if (b.dataset.pick === 'again') await pick();
    if (b.dataset.pick === 'clear') await act('kf_pick_clear');
    if (b.dataset.groups === 'again') await act('kf_groups', { p_size: state.groups_size });
    if (b.dataset.groups === 'clear') await act('kf_groups', { p_size: null });
  } catch { /* melding al getoond */ }
  refresh();
});

// website snel toevoegen aan de actieve lesstand
$('live').addEventListener('submit', async e => {
  const form = e.target.closest('[data-add-link]');
  if (!form) return;
  e.preventDefault();
  const url = form.url.value.trim();
  const activeCfg = state.configs.find(c => c.id === state.room.active_config_id);
  if (!url || !activeCfg) return;
  try {
    await act('kf_save_config', { p_config: activeCfg.id, p_name: activeCfg.name, p_instruction: activeCfg.instruction,
      p_links: [...activeCfg.links, { title: '', url }] });
    form.url.value = ''; lastLive = ''; toast('Website toegevoegd', 'plus');
  } catch { /* al gemeld */ }
  refresh();
});

// ---------- hulpvragen ----------
function renderQueue(people) {
  const q = people.filter(s => s.question_at).sort((a, b) => a.question_at.localeCompare(b.question_at));
  $('queue').hidden = !q.length;
  setHtml('queue-list', q.map((s, i) => `
    <div class="cell">
      <span class="pos">${i + 1}</span>
      <span class="grow">${esc(s.name)}</span>
      <span class="detail">wacht ${mmss(s.question_seconds)}</span>
      <button class="btn-tinted" type="button" data-done="${s.id}">Geholpen</button>
    </div>`).join(''));
}
$('queue-list').addEventListener('click', async e => {
  const b = e.target.closest('[data-done]');
  if (!b) return;
  b.closest('.cell').remove(); delete lastHtml['queue-list'];
  await act('kf_question_done', { p_student: b.dataset.done }).catch(() => {});
  refresh();
});
$('queue-clear').addEventListener('click', async () => {
  await act('kf_question_done', { p_student: null }).catch(() => {});
  refresh();
});

// ---------- klas ----------
function renderClass(people) {
  const r = state.room;
  const away = people.filter(p => p.kind === 'weg' || p.kind === 'off');
  const n = people.length;
  $('summary').textContent = !n ? 'Nog niemand binnen'
    : `${n} leerling${n === 1 ? '' : 'en'}, ${people.filter(p => p.kind === 'focus' || p.kind === 'link').length} bij de les`
      + (away.length ? `, ${away.length} vraagt aandacht` : '');
  document.querySelector('[data-f="away"]').textContent = away.length ? `Aandacht nodig (${away.length})` : 'Aandacht nodig';
  $('filter').hidden = !n;

  const sig = k => people.filter(p => p.signal === k && p.kind !== 'off').length;
  const anySignal = people.some(p => p.signal);
  $('signals').hidden = !anySignal;
  if (anySignal) $('signals').innerHTML = ['groen', 'oranje', 'rood'].map(k =>
    `<span><span class="lamp ${k}"></span><b>${sig(k)}</b> ${SIGNAL_LABEL[k].toLowerCase()}</span>`).join('')
    + `<button class="btn-plain" type="button" id="signals-reset">Wis stoplicht</button>`;

  const shown = filter === 'away' ? away : people;
  if (!n) {
    $('desks').innerHTML = `<div class="unavailable">
      ${icon('people', 'glyph')}
      <h2 class="title-2">Nog niemand binnen</h2>
      <p>Leerlingen gaan naar ${esc(location.host)} en vullen code ${esc(r.code)} in.</p>
      <div class="row-actions">
        <button class="btn-tinted" type="button" data-bigcode>${icon('qr')}Zet code op het bord</button>
        <button class="btn-tinted share" type="button" data-share>${icon('share')}Deel leerlinglink</button>
      </div></div>`;
  } else if (!shown.length) {
    $('desks').innerHTML = `<div class="unavailable">
      ${icon('check', 'glyph')}
      <h2 class="title-2">Iedereen is bij de les</h2>
      <p>Hier verschijnen leerlingen die wegklikken of offline gaan.</p></div>`;
  } else {
    setHtml('desks', `<div class="desks">${shown.map(desk).join('')}</div>`);
  }
}

// Alleen opnieuw tekenen als er echt iets veranderd is (scheelt werk en geen geflikker bij hover).
const lastHtml = {};
function setHtml(id, html) { if (lastHtml[id] !== html) { $(id).innerHTML = html; lastHtml[id] = html; } }

function desk(s) {
  const label = {
    focus: 'Bij de les',
    link: `Op ${esc(s.status_label)}`,
    weg: `Weg sinds ${mmss(s.away_seconds)}`,
    off: 'Offline',
  }[s.kind];
  const marks = [
    s.group_no ? `<span class="mark-group" title="Groep ${s.group_no}">G${s.group_no}</span>` : '',
    s.question_at ? `<span class="mark-hand" title="Heeft een vraag">${icon('hand')}</span>` : '',
    s.signal ? `<span class="mark-signal ${s.signal}" title="${SIGNAL_LABEL[s.signal]}"></span>` : '',
    s.away_count ? `<span class="count num" title="Aantal keer weggeklikt">${s.away_count}×</span>` : '',
    s.blocked_count ? `<span class="count blocked num" title="Aantal keer geblokkeerd door de extensie">${icon('lock')}${s.blocked_count}</span>` : '',
    s.protected ? `<span class="mark-shield" title="Extensie actief">${icon('shield')}</span>`
      : state.room.browser_lock && s.kind !== 'off' ? `<span class="mark-shield off" title="Extensie niet actief">${icon('shieldoff')}</span>` : '',
  ].join('');
  return `<div class="desk ${s.kind}${flash.has(s.id) ? ' flash' : ''}">
    <span class="avatar">${esc(initials(s.name))}<span class="dot"></span></span>
    <span class="grow">
      <button class="name" type="button" data-rename="${s.id}" title="Naam aanpassen">${esc(s.name)}</button>
      <span class="state num">${label}</span>
    </span>
    <span class="marks">${marks}</span>
    <button class="kick" type="button" data-kick="${s.id}" aria-label="Haal ${esc(s.name)} uit het lokaal" title="Haal uit het lokaal">${icon('xfill')}</button>
  </div>`;
}

$('signals').addEventListener('click', async e => {
  if (!e.target.closest('#signals-reset')) return;
  await act('kf_signals_reset').catch(() => {});
  refresh();
});

// ---------- acties ----------
$('modes').addEventListener('click', async e => {
  if (e.target.closest('#add-mode')) return openEditor(null);
  const ed = e.target.closest('[data-edit]');
  if (ed) return openEditor(state.configs.find(c => c.id === ed.dataset.edit));
  const p = e.target.closest('.pick');
  if (!p) return;
  const id = p.dataset.id || null;
  state.room.active_config_id = id; render();          // meteen tonen
  await act('kf_set_active', { p_config: id }).catch(() => {});
  refresh();
});

async function setFrozen(on) {
  const message = $('freeze-msg').value.trim();
  state.room.frozen = on; state.room.freeze_message = message; render();
  await act('kf_set_frozen', { p_frozen: on, p_message: message }).catch(() => {});
  refresh();
}
$('freeze-toggle').addEventListener('change', e => setFrozen(e.target.checked));
$('lock-toggle').addEventListener('change', async e => {
  state.room.browser_lock = e.target.checked;
  await act('kf_set_room_flags', { p_join_locked: null, p_browser_lock: e.target.checked }).catch(() => {});
  toast(e.target.checked ? 'Browsers vergrendeld' : 'Browsers vrijgegeven', 'shield'); refresh();
});
$('joinlock-toggle').addEventListener('change', async e => {
  state.room.join_locked = e.target.checked;
  await act('kf_set_room_flags', { p_join_locked: e.target.checked, p_browser_lock: null }).catch(() => {});
  toast(e.target.checked ? 'Lokaal op slot' : 'Lokaal weer open', 'lock'); refresh();
});
$('unfreeze').addEventListener('click', () => setFrozen(false));
$('freeze-msg').addEventListener('change', () => { if (state.room.frozen) setFrozen(true); });

$('filter').addEventListener('click', e => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  $('filter').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  render();
});

$('room-name').addEventListener('change', async e => {
  const name = e.target.value.trim();
  if (!name) { e.target.value = state.room.name; return; }
  await act('kf_rename_room', { p_name: name }).catch(() => {});
  room.name = name; saveRooms(); refresh();
});
$('room-name').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

$('desks').addEventListener('click', async e => {
  if (e.target.closest('[data-bigcode]')) return showBigCode();
  if (e.target.closest('[data-share]')) return shareStudentLink();
  const rn = e.target.closest('[data-rename]');
  if (rn) {
    const s = state.students.find(x => x.id === rn.dataset.rename);
    const name = prompt(`Nieuwe naam voor ${s.name}`, s.name);
    if (!name || name.trim() === s.name) return;
    try { const v = await call('kf_rename_student', { p_student: s.id, p_name: name }); toast(`De naam is nu ${v}`, 'pencil'); }
    catch (err) { toast(err.message === 'naam niet toegestaan' ? 'Die naam kan niet. Gebruik een voornaam.' : err.message, 'info'); }
    return refresh();
  }
  const k = e.target.closest('[data-kick]');
  if (!k) return;
  const s = state.students.find(x => x.id === k.dataset.kick);
  if (!confirm(`${s.name} uit het lokaal halen? De leerling moet dan opnieuw de code invullen.`)) return;
  removedByMe.add(s.id);
  await act('kf_remove_students', { p_student: s.id }).catch(() => {});
  refresh();
});

// ---------- gereedschap ----------
async function pick() {
  const r = await act('kf_pick');
  toast(`${r.name} is aan de beurt`, 'dice');
}
$('tool-pick').addEventListener('click', async () => { try { await pick(); } catch { /* al gemeld */ } refresh(); });

// sheets sluiten
document.querySelectorAll('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

// timer
$('tool-timer').addEventListener('click', () => {
  $('timer-presets').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false'));
  $('timer-dlg').showModal(); $('timer-min').focus(); $('timer-min').select();
});
$('timer-presets').addEventListener('click', e => {
  const b = e.target.closest('button[data-min]');
  if (!b) return;
  $('timer-min').value = b.dataset.min;
  $('timer-presets').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
});
$('timer-form').addEventListener('submit', async e => {
  e.preventDefault();
  const min = Math.min(90, Math.max(1, Math.round(Number($('timer-min').value) || 0)));
  try {
    await act('kf_timer', { p_action: 'start', p_seconds: min * 60, p_label: $('timer-label').value.trim() });
    $('timer-dlg').close(); toast(`Timer van ${min} minuten gestart`, 'timer');
  } catch { /* al gemeld */ }
  refresh();
});

// snelle check
let pollKind = 'choice';
function setPollKind(k) {
  pollKind = k;
  $('poll-kind').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === k)));
  $('poll-options-section').hidden = k !== 'choice';
  $('poll-scale-section').hidden = k !== 'scale';
  $('poll-q').placeholder = { choice: 'Wat is de uitkomst van 3 × 4?', scale: 'Hoe goed snap je dit?', text: 'Wat vond je het lastigst?' }[k];
}
$('poll-kind').addEventListener('click', e => { const b = e.target.closest('button[data-k]'); if (b) setPollKind(b.dataset.k); });
$('tool-poll').addEventListener('click', () => {
  if (state.poll && !confirm('Er loopt al een snelle check. Wil je een nieuwe starten? De antwoorden van de huidige verdwijnen dan.')) return;
  $('poll-q').value = '';
  $('poll-options').querySelectorAll('input').forEach(i => { i.value = ''; });
  setPollKind('choice');
  $('poll-dlg').showModal(); $('poll-q').focus();
});
async function startPoll(kindValue, question, options) {
  await act('kf_poll_start', { p_kind: kindValue, p_question: question, p_options: options });
  $('poll-dlg').close(); toast('Snelle check gestart', 'chart');
  refresh();
}
$('poll-form').addEventListener('submit', async e => {
  e.preventDefault();
  let options = null;
  if (pollKind === 'choice') {
    const typed = [...$('poll-options').querySelectorAll('input')].map(i => i.value.trim());
    options = typed.some(Boolean) ? typed.filter(Boolean) : ['A', 'B', 'C', 'D'];
    if (options.length < 2) { toast('Geef minstens twee antwoorden', 'info'); return; }
  }
  try { await startPoll(pollKind, $('poll-q').value.trim(), options); } catch { /* al gemeld */ }
});
$('poll-templates').addEventListener('click', async e => {
  const b = e.target.closest('[data-t]');
  if (!b) return;
  const [k, q, ...opts] = b.dataset.t.split('|');
  try { await startPoll(k, q, opts.length ? opts : null); } catch { /* al gemeld */ }
});

// focus
$('tool-focus').addEventListener('click', () => {
  const activeCfg = state.configs.find(c => c.id === state.room.active_config_id);
  const links = activeCfg?.links || [];
  $('focus-quick-section').hidden = !links.length && !state.focus;
  $('focus-quick').innerHTML = (state.focus ? `<button class="cell destructive" type="button" data-q="stop">Stop focus op ${esc(state.focus.title)}</button>` : '')
    + links.map((l, i) => `<button class="cell" type="button" data-q="${i}"><span class="grow">${esc(l.title)}</span><span class="detail">${esc(l.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 30))}</span></button>`).join('');
  $('focus-url').value = ''; $('focus-title').value = '';
  $('focus-strict').checked = state.focus ? !!state.focus.strict : focusPrefs.strict;
  $('focus-dlg').showModal();
});
$('focus-strict').addEventListener('change', async e => {
  focusPrefs.strict = e.target.checked; store('hocusfocus.focus', focusPrefs);
  const f = state.focus;
  if (!f) return;
  // loopt er al een focus: meteen aanpassen
  try {
    await act('kf_set_focus', { p_title: f.title, p_url: f.url, p_strict: focusPrefs.strict });
    toast(focusPrefs.strict ? `Alleen ${f.title} mag nu` : 'Ook de andere websites mogen weer', 'target');
  } catch { /* al gemeld */ }
  refresh();
});
$('focus-quick').addEventListener('click', async e => {
  const b = e.target.closest('[data-q]');
  if (!b) return;
  try {
    if (b.dataset.q === 'stop') await act('kf_set_focus', { p_title: null, p_url: null });
    else {
      const l = state.configs.find(c => c.id === state.room.active_config_id).links[Number(b.dataset.q)];
      await act('kf_set_focus', { p_title: l.title, p_url: l.url, p_strict: focusPrefs.strict }); toast(`Iedereen naar ${l.title}`, 'target');
    }
    $('focus-dlg').close();
  } catch { /* al gemeld */ }
  refresh();
});
$('focus-form').addEventListener('submit', async e => {
  e.preventDefault();
  const url = $('focus-url').value.trim();
  if (!url) { $('focus-url').focus(); toast('Vul een adres in', 'info'); return; }
  try {
    await act('kf_set_focus', { p_title: $('focus-title').value.trim(), p_url: url, p_strict: focusPrefs.strict });
    $('focus-dlg').close(); toast('Focus gestart', 'target');
  } catch { /* al gemeld */ }
  refresh();
});

// groepjes
let groupSize = 3;
function groupsHint() {
  const n = (state?.students || []).filter(s => kind(s) !== 'off').length;
  const g = Math.max(1, Math.floor(n / groupSize));
  $('groups-hint').textContent = n < 2 ? 'Er zijn nog te weinig leerlingen binnen.'
    : `${n} leerlingen worden ${g} groepje${g === 1 ? '' : 's'}. Niemand komt alleen te zitten.`;
}
$('groups-size').addEventListener('click', e => {
  const b = e.target.closest('button[data-s]');
  if (!b) return;
  groupSize = Number(b.dataset.s);
  $('groups-size').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  groupsHint();
});
$('tool-groups').addEventListener('click', () => { groupsHint(); $('groups-dlg').showModal(); });
$('groups-form').addEventListener('submit', async e => {
  e.preventDefault();
  try { await act('kf_groups', { p_size: groupSize }); $('groups-dlg').close(); toast('Groepjes gemaakt', 'groups'); } catch { /* al gemeld */ }
  refresh();
});

// ---------- meer-menu ----------
function closeMenu() { $('more-menu').hidden = true; $('more').setAttribute('aria-expanded', 'false'); }
$('more').addEventListener('click', e => {
  e.stopPropagation();
  const open = $('more-menu').hidden;
  $('more-menu').hidden = !open; $('more').setAttribute('aria-expanded', String(open));
  if (open) $('more-menu').querySelector('button').focus();
});
document.addEventListener('click', e => { if (!e.target.closest('.menu')) closeMenu(); });

$('copy-teacher').addEventListener('click', async () => {
  closeMenu();
  if (!room.token) {
    // lokaal uit het account zonder docentlink op deze computer: nieuwe maken
    if (!confirm('Er wordt een nieuwe docentlink gemaakt. Oude docentlinks van dit lokaal werken daarna niet meer. Doorgaan?')) return;
    try { room.token = await act('kf_new_teacher_token'); } catch { return; }
    rooms = rooms.filter(x => x.id !== room.id).concat({ id: room.id, token: room.token, code: room.code, name: room.name }); saveRooms();
  }
  const p = new URLSearchParams({ r: room.id, t: room.token, c: room.code, n: room.name });
  const url = `${location.origin}${location.pathname}#${p}`;
  try { await navigator.clipboard.writeText(url); toast('Docentlink gekopieerd', 'copy'); }
  catch { prompt('Kopieer deze link. Deel hem niet met leerlingen.', url); }
});

$('claim-room').addEventListener('click', async () => {
  closeMenu();
  await claim([room]); refresh();
});

$('new-lesson').addEventListener('click', async () => {
  closeMenu();
  if (!state.students.length) return toast('De klas is al leeg', 'people');
  if (!confirm('Nieuwe les beginnen? Alle leerlingen gaan uit het lokaal, en de timer, snelle check, focus, beurt, groepjes en bevriezing worden gewist. Je lesstanden blijven staan.')) return;
  state.students.forEach(s => removedByMe.add(s.id));
  await act('kf_remove_students', { p_student: null }).catch(() => {});
  toast('Klaar voor de volgende klas', 'people'); refresh();
});

$('delete-room').addEventListener('click', async () => {
  closeMenu();
  if (!confirm(`Lokaal "${room.name}" verwijderen? De code werkt daarna niet meer. Dit kun je niet ongedaan maken.`)) return;
  try { await call('kf_delete_room'); } catch (err) { return toast(err.message, 'info'); }
  rooms = rooms.filter(x => x.id !== room.id); saveRooms(); store(CURRENT, null);
  mine = mine.filter(x => x.id !== room.id);
  showStart(); toast('Lokaal verwijderd', 'trash');
});

// ---------- bordpagina ----------
function boardUrl(key) { return `${location.origin}${location.pathname.replace(/docent(\.html)?$/, '')}bord.html#${key}`; }
async function loadBoard(fresh = false) {
  boardKey = await act('kf_board_key', { p_new: fresh });
  $('board-url').textContent = boardUrl(boardKey);
  $('board-open').href = boardUrl(boardKey);
}
$('open-board').addEventListener('click', async () => {
  closeMenu();
  $('board-dlg').showModal();
  if (!boardKey) { $('board-url').textContent = 'Laden'; await loadBoard().catch(() => {}); }
});
$('board-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(boardUrl(boardKey)); toast('Link naar het bord gekopieerd', 'copy'); }
  catch { prompt('Kopieer deze link:', boardUrl(boardKey)); }
});
$('board-reset').addEventListener('click', async () => {
  if (!confirm('Een nieuwe link maken? Dia\'s met de oude link tonen dan niets meer.')) return;
  await loadBoard(true).catch(() => {}); toast('Nieuwe link gemaakt', 'display');
});

// ---------- leerlinglink delen ----------
async function shareStudentLink() {
  const url = joinUrl();
  const note = state?.room?.join_locked ? ' Let op: het lokaal staat op slot.' : '';
  // telefoon en tablet: het gewone deelmenu
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: `Doe mee met ${room.name}`, text: `Doe mee met de les (code ${room.code})`, url }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast(`Leerlinglink gekopieerd.${note}`, 'share'); }
  catch { prompt('Kopieer deze link voor je leerlingen:', url); }
}
$('share-student').addEventListener('click', shareStudentLink);
$('big-share').addEventListener('click', shareStudentLink);

// ---------- code op het bord ----------
function joinUrl() { return `${location.origin}${location.pathname.replace(/docent(\.html)?$/, '')}?code=${room.code}`; }

function showBigCode() {
  $('big-host').textContent = location.host;
  $('big-code').innerHTML = [...room.code].map(ch => `<span>${esc(ch)}</span>`).join('');
  $('big-link').textContent = joinUrl().replace(/^https?:\/\//, '');
  try {
    const qr = qrcode(0, 'M'); qr.addData(joinUrl()); qr.make();
    $('big-qr').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
  } catch { $('big-qr').innerHTML = ''; }
  $('bigcode').hidden = false; $('bigcode-close').focus();
}
$('show-code').addEventListener('click', showBigCode);
$('bigcode-close').addEventListener('click', () => { $('bigcode').hidden = true; });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  $('bigcode').hidden = true; closeMenu();
});

// ---------- lesstand bewerken (sheet) ----------
function linkRow(l = { title: '', url: '' }) {
  const row = document.createElement('div');
  row.className = 'link-row';
  row.innerHTML = `
    <button class="remove" type="button" aria-label="Haal website weg">${icon('minusfill')}</button>
    <div class="fields">
      <input type="text" class="t" placeholder="Naam, bijvoorbeeld Methode" maxlength="60" value="${esc(l.title)}" aria-label="Naam van de website">
      <input type="text" class="u" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="www.voorbeeld.nl" value="${esc(l.url)}" aria-label="Adres van de website">
    </div>`;
  row.querySelector('.remove').onclick = () => row.remove();
  return row;
}

function openEditor(c) {
  editing = c || null;
  $('mode-dlg-title').textContent = c ? 'Wijzig lesstand' : 'Nieuwe lesstand';
  $('m-name').value = c?.name || '';
  $('m-instruction').value = c?.instruction || '';
  $('m-links').replaceChildren(...(c?.links?.length ? c.links : [{ title: '', url: '' }]).map(linkRow));
  $('m-delete-section').hidden = !c;
  const others = allRooms().filter(r => r.id !== room.id);
  $('m-copy-section').hidden = !c || !others.length;
  $('m-copy').innerHTML = others.map(r => `
    <button class="cell" type="button" data-copy="${esc(r.id)}"><span class="grow">${esc(r.name)}</span><span class="detail">Kopieer</span></button>`).join('');
  $('m-import-section').hidden = true;
  $('mode-dlg').showModal();
  $('m-name').focus();
  if (!c && others.length) loadImports(others);
}

let imports = [];
async function loadImports(others) {
  const lists = await Promise.all(others.map(r =>
    rpc('kf_teacher_state', { p_room: r.id, p_token: r.token }).then(s => s.configs.map(c => ({ ...c, from: r.name }))).catch(() => [])));
  const mine = new Set(state.configs.map(c => c.name.toLowerCase()));
  const items = lists.flat().filter(c => !mine.has(c.name.toLowerCase()) || c.links.length);
  imports = items;
  $('m-import-section').hidden = !items.length || !$('mode-dlg').open || editing;
  $('m-import').innerHTML = items.map((c, i) => `
    <button class="cell" type="button" data-import="${i}"><span class="grow">${esc(c.name)}</span><span class="detail">${esc(c.from)}</span></button>`).join('');
}

$('m-copy').addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]');
  if (!b || !editing) return;
  const target = allRooms().find(r => r.id === b.dataset.copy);
  try {
    await rpc('kf_save_config', { p_room: target.id, p_token: target.token, p_config: null,
      p_name: $('m-name').value.trim() || editing.name, p_instruction: $('m-instruction').value.trim(),
      p_links: [...$('m-links').querySelectorAll('.link-row')].map(r => ({ title: r.querySelector('.t').value.trim(), url: r.querySelector('.u').value.trim() })).filter(l => l.url) });
    b.querySelector('.detail').textContent = 'Gekopieerd'; toast(`Gekopieerd naar ${target.name}`, 'copy');
  } catch (err) { toast(err.message, 'info'); }
});

$('m-import').addEventListener('click', e => {
  const b = e.target.closest('[data-import]');
  if (!b) return;
  const c = imports[Number(b.dataset.import)];
  $('m-name').value = c.name; $('m-instruction').value = c.instruction;
  $('m-links').replaceChildren(...(c.links.length ? c.links : [{ title: '', url: '' }]).map(linkRow));
  $('m-import-section').hidden = true;
  toast(`Overgenomen uit ${c.from}. Klik Bewaar.`, 'copy');
});

$('m-add-link').addEventListener('click', () => { const r = linkRow(); $('m-links').append(r); r.querySelector('.t').focus(); });

$('mode-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('m-name').value.trim();
  if (!name) { $('m-name').focus(); toast('Geef de lesstand een naam', 'info'); return; }
  const links = [...$('m-links').querySelectorAll('.link-row')]
    .map(r => ({ title: r.querySelector('.t').value.trim(), url: r.querySelector('.u').value.trim() }))
    .filter(l => l.url);
  $('m-save').disabled = true;
  try {
    await act('kf_save_config', { p_config: editing?.id || null, p_name: name, p_instruction: $('m-instruction').value.trim(), p_links: links });
    $('mode-dlg').close(); toast(editing ? 'Lesstand bewaard' : 'Lesstand toegevoegd');
    refresh();
  } catch { /* al gemeld */ }
  finally { $('m-save').disabled = false; }
});

$('m-delete').addEventListener('click', async () => {
  if (!editing || !confirm(`Lesstand "${editing.name}" verwijderen?`)) return;
  await act('kf_delete_config', { p_config: editing.id }).catch(() => {});
  $('mode-dlg').close(); toast('Lesstand verwijderd', 'trash'); refresh();
});

// ---------- altijd toegestaan ----------
const packOn = (p, list) => p.hosts.every(h => list.includes(h));
function renderHosts() {
  const list = state.room.extra_hosts || [];
  const inPack = new Set(PAKKETTEN.filter(p => packOn(p, list)).flatMap(p => p.hosts));
  $('hosts-list').innerHTML = list.filter(h => !inPack.has(h)).map(h => `
    <div class="cell"><span class="grow">${esc(h)}</span>
      <button class="btn-icon small host-del" type="button" data-host-del="${esc(h)}" aria-label="Haal ${esc(h)} weg">${icon('minusfill')}</button></div>`).join('');
  $('hosts-packs').innerHTML = PAKKETTEN.map(p => `
    <label class="cell">
      <span class="grow who"><span>${esc(p.name)}</span><span class="detail">${esc(p.detail || p.hosts.join(', '))}</span></span>
      <span class="switch"><input type="checkbox" role="switch" data-pack="${p.id}"${packOn(p, list) ? ' checked' : ''}><span></span></span>
    </label>`).join('');
  $('hosts-count').textContent = `${list.length} van 80. Een website geldt ook voor alles eronder: magister.net staat ook jouwschool.magister.net toe.`;
}
function openHosts() { renderHosts(); $('hosts-dlg').showModal(); }
async function setHosts(list) {
  try { state.room.extra_hosts = await act('kf_hosts_set', { p_hosts: list }); } catch { /* al gemeld */ }
  renderHosts(); refresh();
}
$('tool-hosts').addEventListener('click', openHosts);
$('hosts-packs').addEventListener('change', e => {
  const p = PAKKETTEN.find(x => x.id === e.target.dataset.pack);
  if (!p) return;
  const list = state.room.extra_hosts || [];
  if (e.target.checked) return setHosts([...list, ...p.hosts]);
  // uitzetten: adressen die ook bij een ander aanstaand pakket horen blijven staan
  const keep = new Set(PAKKETTEN.filter(x => x !== p && packOn(x, list)).flatMap(x => x.hosts));
  setHosts(list.filter(h => !p.hosts.includes(h) || keep.has(h)));
});
$('hosts-list').addEventListener('click', e => {
  const b = e.target.closest('[data-host-del]');
  if (b) setHosts((state.room.extra_hosts || []).filter(h => h !== b.dataset.hostDel));
});
$('hosts-add').addEventListener('submit', async e => {
  e.preventDefault();
  const v = $('hosts-input').value.trim();
  if (!v) return;
  const before = (state.room.extra_hosts || []).length;
  await setHosts([...(state.room.extra_hosts || []), v]);
  if (state.room.extra_hosts.length > before) { $('hosts-input').value = ''; toast(`${state.room.extra_hosts.at(-1)} mag altijd`, 'check'); }
  else toast('Dit is geen geldige website, of hij staat er al', 'info');
});

// ---------- start ----------
const params = new URLSearchParams(location.search);
const loginResult = await auth.handleRedirect();       // terug van Microsoft of Google?
await loadMine();
const current = allRooms().find(r => r.id === store(CURRENT));
if (loginResult === null && current && !params.has('lokalen')) openRoom(current);
else {
  showStart(loginResult || '');
  if (loginResult === '' && auth.user()) toast(`Ingelogd als ${auth.user().name || auth.user().email}`, 'person');
}
