import { rpc, store, esc, icon, hydrateIcons, mmss, makeClock, toast, offline, nextDelay } from './api.js';

hydrateIcons();

const KEY = 'hocusfocus.student';
const $ = id => document.getElementById(id);
let session = store(KEY);          // { student_id, student_token, room_name, name, code }
let timer = null;
let lastConfigKey = '';
let lastExtrasKey = '';
let linkLabel = '';                // titel van de toegestane link waar de leerling heen ging
let linkClickedAt = 0;
let last = null;                   // laatste antwoord van de server
let draft = '';                    // open antwoord dat de leerling aan het typen is

const me = () => ({ p_student: session.student_id, p_token: session.student_token });

// ---------- HocusFocus-extensie (vergrendelt de browser als de docent dat wil) ----------
let extVersion = document.documentElement.dataset.hocusfocusExtension || null;
window.addEventListener('message', e => {
  if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'hocusfocus-ext') return;
  if (e.data.type === 'hello') { extVersion = e.data.version || '1'; lastExtrasKey = ''; if (last) render(last); }
});
function tellExtension(type, extra = {}) {
  if (!extVersion) return;
  window.postMessage({ source: 'hocusfocus-page', type, ...extra }, location.origin);
}

// ---------- status bepalen ----------
// Heeft een leerling HocusFocus in twee tabbladen open, dan telt hij als "bij de les"
// zolang één van die tabbladen in beeld is. Het actieve tabblad zet daarvoor elke seconde
// een tijdstempel in de browser; de andere tabbladen kijken daarnaar.
const TAB = Math.random().toString(36).slice(2);
const SEEN = 'hocusfocus.seen';
function isAway() { return document.hidden || !document.hasFocus(); }
function markSeen() {
  try {
    if (!isAway()) localStorage.setItem(SEEN, JSON.stringify({ tab: TAB, at: Date.now() }));
    else {
      const v = JSON.parse(localStorage.getItem(SEEN) || 'null');
      if (v?.tab === TAB) localStorage.removeItem(SEEN);   // dit tabblad verliest de aandacht
    }
  } catch { /* geen opslag: dan telt alleen dit tabblad */ }
}
function otherTabActive() {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN) || 'null');
    return !!v && v.tab !== TAB && Date.now() - v.at < 2500;
  } catch { return false; }
}
setInterval(markSeen, 1000);

function currentStatus() {
  if (!isAway() || otherTabActive()) { linkLabel = ''; return ['focus', '']; }
  if (linkLabel) return ['link', linkLabel];
  return ['weg', ''];
}

let awayTimer = null;
function onAttentionChange() {
  markSeen();
  clearTimeout(awayTimer);
  if (!isAway()) return poll();                 // terug: meteen melden
  // Klik op een toegestane link en meteen daarna weg = "op link", niet "weg".
  if (Date.now() - linkClickedAt > 2500) linkLabel = '';
  // Weg pas na een korte pauze melden: wisselt de leerling naar een ander HocusFocus-tabblad,
  // dan heeft dat tabblad intussen laten weten dat het in beeld is.
  awayTimer = setTimeout(() => { if (isAway()) poll(); }, 1200);
}

// ---------- inloggen ----------
function showJoin(message = '') {
  stop();
  $('lesson').hidden = true; $('freeze').hidden = true; $('join').hidden = false;
  const params = new URLSearchParams(location.search);
  if (params.get('code')) $('code').value = params.get('code').toUpperCase();
  if (session?.name) $('name').value = session.name;
  $('join-error').textContent = message;
  ($('code').value ? $('name') : $('code')).focus();
}

$('join-form').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  const name = $('name').value.trim();
  if (code.length !== 6) { $('join-error').textContent = 'De code heeft 6 tekens. Kijk nog eens op het bord.'; $('code').focus(); return; }
  if (!name) { $('join-error').textContent = 'Vul je naam in.'; $('name').focus(); return; }
  $('join-btn').disabled = true; $('join-error').textContent = '';
  try {
    const r = await rpc('kf_join', { p_code: code, p_name: name });
    if (r?.error || !r?.student_id) throw Object.assign(new Error(r?.error || 'onbekende code'), { code: 'P0002' });
    session = { ...r, name: r.name || name };   // de server maakt de naam netjes (Anna de Vries -> Anna V.)
    store(KEY, session);
    history.replaceState(null, '', location.pathname);
    startLesson();
  } catch (err) {
    $('join-error').textContent =
      err.code === 'P0002' ? 'Deze code bestaat niet. Kijk nog eens op het bord.'
      : err.status === 429 ? 'Te veel pogingen. Wacht een paar minuten en probeer het dan opnieuw.'
      : err.message === 'lokaal op slot' ? 'Dit lokaal is op slot. Vraag je docent om het open te zetten.'
      : err.message === 'lokaal is vol' ? 'Dit lokaal zit vol.'
      : err.message === 'naam niet toegestaan' ? 'Gebruik je eigen voornaam.'
      : err.message === 'naam bezet' ? 'Er zit al iemand met deze naam in de les. Zet de eerste letter van je achternaam erachter, bijvoorbeeld Sam B.'
      : err.message;
  } finally { $('join-btn').disabled = false; }
});

$('code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

$('leave').addEventListener('click', async () => {
  if (!confirm('Weet je zeker dat je uit de les gaat?')) return;
  tellExtension('leave');
  const s = session; session = { name: s.name }; store(KEY, session);
  rpc('kf_leave', { p_student: s.student_id, p_token: s.student_token }).catch(() => {});
  showJoin();
});

// ---------- in de les ----------
function startLesson() {
  $('join').hidden = true; $('lesson').hidden = false;
  $('room-name').textContent = session.room_name;
  $('me').textContent = session.name;
  lastConfigKey = ''; lastExtrasKey = ''; $('extras').innerHTML = '';
  $('stage').innerHTML = `<div class="empty"><div><div class="spinner"></div><p>Verbinden</p></div></div>`;
  poll();
}

function stop() { clearTimeout(timer); timer = null; }

let inFlight = false, again = false, fails = 0;
async function poll() {
  if (!session?.student_id) return;
  if (inFlight) { again = true; return; }
  inFlight = true; stop();
  const [status, label] = currentStatus();
  try {
    const r = await rpc('kf_student_poll', { ...me(), p_status: status, p_label: label });
    if (r.removed) {
      tellExtension('leave');
      session = { name: session.name }; store(KEY, session);
      inFlight = false;
      return showJoin('Je bent uit de les gehaald. Vul de code opnieuw in om mee te doen.');
    }
    last = r;
    render(r);
    tellExtension('state', { session: { student_id: session.student_id, student_token: session.student_token }, lock: r.lock || null });
    fails = 0; offline(false);
  } catch { fails++; if (fails >= 3) offline(true); }
  inFlight = false;
  if (again) { again = false; return poll(); }
  timer = setTimeout(poll, nextDelay(2000, 2000, fails));
}

function render(r) {
  $('room-name').textContent = r.room_name;
  if (r.name && r.name !== session.name) {           // de docent heeft de naam aangepast
    session.name = r.name; store(KEY, session); $('me').textContent = r.name;
  }
  // tabblad op de achtergrond: in de titel laten zien waar iedereen heen moet
  document.title = r.focus && !r.focus.opened ? `Ga naar ${r.focus.title} | HocusFocus` : 'HocusFocus';
  $('locked').hidden = !(r.lock?.on && extVersion);
  $('freeze').hidden = !r.frozen;
  $('freeze-sub').textContent = r.freeze_message || 'Je docent wil even je aandacht.';
  renderDock(r);
  renderExtras(r);
  renderMode(r);
}

// ---------- stoplicht en vraag ----------
function renderDock(r) {
  document.querySelectorAll('[data-signal]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.signal === r.signal)));
  $('ask').setAttribute('aria-pressed', String(r.in_queue));
  $('ask-label').textContent = r.in_queue ? `Je bent nummer ${r.queue_position}` : 'Stel een vraag';
  $('ask').title = r.in_queue ? 'Klik om je vraag in te trekken' : 'Je docent ziet dat je een vraag hebt';
}

document.querySelector('.lights').addEventListener('click', async e => {
  const b = e.target.closest('[data-signal]');
  if (!b) return;
  const next = b.getAttribute('aria-pressed') === 'true' ? '' : b.dataset.signal;
  document.querySelectorAll('[data-signal]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.signal === next)));
  await rpc('kf_student_signal', { ...me(), p_signal: next }).catch(() => toast('Niet gelukt. Probeer het nog eens.', 'info'));
  poll();
});

$('ask').addEventListener('click', async () => {
  const asking = $('ask').getAttribute('aria-pressed') !== 'true';
  $('ask').setAttribute('aria-pressed', String(asking));
  $('ask-label').textContent = asking ? 'Vraag verstuurd' : 'Stel een vraag';
  await rpc('kf_student_question', { ...me(), p_ask: asking }).catch(() => toast('Niet gelukt. Probeer het nog eens.', 'info'));
  poll();
});

// ---------- beurt, check, timer, groepje ----------
const clock = makeClock(t => {
  const el = document.querySelector('[data-sclock]');
  if (!el || !t) return;
  el.textContent = t.done ? 'Tijd is om' : mmss(t.left);
  el.classList.toggle('done', t.done);
  const bar = document.querySelector('[data-sprogress]');
  if (bar && t.total) bar.style.width = `${Math.min(100, 100 * t.left / t.total)}%`;
});

function renderExtras(r) {
  const p = r.poll;
  const key = JSON.stringify([!!r.lock?.on, !!extVersion, r.picked_me, r.focus && [r.focus.url, r.focus.at, r.focus.opened], p && [p.id, p.open, p.my_answer], r.timer && [r.timer.label, r.timer.paused, r.timer.total], r.group]);
  if (key !== lastExtrasKey) {
    // niet opnieuw tekenen terwijl iemand een open antwoord typt
    const typing = document.activeElement?.id === 'open-answer';
    if (!typing) { lastExtrasKey = key; $('extras').innerHTML = extrasHtml(r); }
  }
  clock.set(r.timer || null);
}

function extrasHtml(r) {
  const parts = [];
  if (r.lock?.on && !extVersion) parts.push(`
    <section class="xcard need-ext" aria-label="Extensie nodig">
      <div class="xcard-head">${icon('lock')}Browser vergrendelen</div>
      <p>Je docent wil dat je de HocusFocus-extensie gebruikt. Je docent ziet dat hij nu niet actief is.</p>
      <a class="btn-filled" href="extensie.html" target="_blank" rel="noopener">Hoe installeer ik hem?</a>
    </section>`);
  if (r.picked_me) parts.push(`
    <section class="xcard turn">
      <div class="xcard-head">${icon('dice')}Beurtkiezer</div>
      <h2>Jij bent aan de beurt</h2>
    </section>`);

  const f = r.focus;
  if (f) parts.push(`
    <section class="xcard focus" aria-label="Focus">
      <div class="xcard-head">${icon('target')}${f.strict && r.lock?.on && extVersion ? 'Alleen deze website mag nu' : 'Iedereen naar'}</div>
      <div class="focus-row">
        <span class="glyph" style="background:${glyphColor(f.url)}">${esc(f.title.trim()[0]?.toUpperCase() || '?')}</span>
        <span class="grow"><b>${esc(f.title)}</b>${f.title === host(f.url) ? '' : `<span class="host">${esc(host(f.url))}</span>`}</span>
      </div>
      <a class="btn-filled focus-open" href="${esc(f.url)}" target="_blank" rel="noopener" data-focus-open data-title="${esc(f.title)}">
        ${f.opened ? 'Open opnieuw' : `Open ${esc(f.title)}`}${icon('arrow')}</a>
    </section>`);

  const p = r.poll;
  if (p) {
    const mine = p.my_answer;
    let body = '';
    if (!p.open) {
      body = `<p class="closed">${mine ? `Je antwoordde: ${esc(mine)}. ` : ''}De vraag is gesloten.</p>`;
    } else if (p.kind === 'choice') {
      body = `<div class="choices">${p.options.map((o, i) => `
        <button class="choice" type="button" data-answer="${esc(o)}" aria-pressed="${o === mine}">
          <span class="letter">${String.fromCharCode(65 + i)}</span><span>${esc(o)}</span></button>`).join('')}</div>`;
    } else if (p.kind === 'scale') {
      body = `<div class="scale">${['1', '2', '3', '4', '5'].map(n => `
        <button class="choice" type="button" data-answer="${n}" aria-pressed="${n === mine}" aria-label="${n} van 5">${n}</button>`).join('')}</div>
        <div class="scale-ends"><span>Snap er niks van</span><span>Kan het uitleggen</span></div>`;
    } else {
      body = `<form class="open-answer" id="open-form">
        <textarea id="open-answer" maxlength="200" placeholder="Typ je antwoord" aria-label="Je antwoord">${esc(draft || mine || '')}</textarea>
        <button class="btn-filled" type="submit">${mine ? 'Pas antwoord aan' : 'Verstuur'}</button></form>`;
    }
    parts.push(`
      <section class="xcard" aria-label="Snelle check">
        <div class="xcard-head"><span class="tile" style="background:var(--green)">${icon('chart')}</span>Snelle check</div>
        ${p.question ? `<div class="q">${esc(p.question)}</div>` : '<div class="q">Kies je antwoord</div>'}
        ${body}
        ${p.open && mine ? `<div class="sent">${icon('check')}Verstuurd. Je kunt het nog aanpassen.</div>` : ''}
      </section>`);
  }

  const t = r.timer;
  if (t) parts.push(`
    <section class="xcard" aria-label="Timer">
      <div class="xcard-head"><span class="tile" style="background:var(--orange)">${icon('timer')}</span>${t.paused ? 'Timer gepauzeerd' : 'Timer'}</div>
      <div class="sclock"><span class="t" data-sclock></span>${t.label ? `<span class="l">${esc(t.label)}</span>` : ''}</div>
      <div class="progress"><span data-sprogress></span></div>
    </section>`);

  if (r.group) parts.push(`
    <section class="xcard" aria-label="Groepje">
      <div class="xcard-head"><span class="tile" style="background:var(--teal)">${icon('groups')}</span>Groep ${r.group.no}</div>
      <p class="mates">${r.group.members?.length ? `Je zit samen met <b>${esc(r.group.members.join(', '))}</b>.` : 'Je zit nog alleen in dit groepje.'}</p>
    </section>`);
  return parts.join('');
}

async function sendAnswer(answer) {
  if (!last?.poll) return;
  try {
    await rpc('kf_student_answer', { ...me(), p_poll: last.poll.id, p_answer: answer });
    draft = '';
  } catch (err) { toast(err.message === 'deze vraag is gesloten' ? 'De vraag is al gesloten' : 'Niet gelukt. Probeer het nog eens.', 'info'); }
  lastExtrasKey = '';
  poll();
}

$('extras').addEventListener('click', e => {
  const fo = e.target.closest('[data-focus-open]');
  if (fo) {
    linkLabel = fo.dataset.title; linkClickedAt = Date.now();
    rpc('kf_student_focus_opened', me()).catch(() => {});
    return;
  }
  const b = e.target.closest('[data-answer]');
  if (!b) return;
  b.parentElement.querySelectorAll('[data-answer]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  sendAnswer(b.dataset.answer);
});
$('extras').addEventListener('input', e => { if (e.target.id === 'open-answer') draft = e.target.value; });
$('extras').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('open-answer')?.value.trim();
  if (!v) return toast('Typ eerst een antwoord', 'info');
  $('open-answer').blur();
  sendAnswer(v);
});

// ---------- lesstand ----------
const PALETTE = ['var(--blue)', 'var(--green)', 'var(--orange)', 'var(--indigo)', 'var(--teal)', 'var(--red)'];
function glyphColor(url) { let h = 0; for (const ch of host(url)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
function host(url) { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } }

function renderMode(r) {
  const key = JSON.stringify(r.config);
  if (key === lastConfigKey) return;      // niets veranderd: niet opnieuw tekenen
  lastConfigKey = key;
  const c = r.config;
  if (!c) {
    $('stage').innerHTML = `<div class="empty"><div>
      ${icon('hourglass', 'glyph')}
      <h1 class="title-2">Je bent binnen</h1>
      <p>Je docent zet zo iets voor je klaar. Laat deze pagina open.</p></div></div>`;
    document.title = 'HocusFocus';
    return;
  }
  const sites = c.links.length ? `
    <section class="sites">
      <h2 class="group-header">Websites voor deze les</h2>
      <div class="group">${c.links.map(l => `
        <a class="cell site" href="${esc(l.url)}" target="_blank" rel="noopener" data-title="${esc(l.title)}">
          <span class="glyph" style="background:${glyphColor(l.url)}">${esc(l.title.trim()[0]?.toUpperCase() || '?')}</span>
          <span class="grow"><span>${esc(l.title)}</span><span class="host">${esc(host(l.url))}</span></span>
          ${icon('arrow', 'go')}
        </a>`).join('')}
      </div>
    </section>` : '';
  $('stage').innerHTML = `
    <h1 class="large-title mode-title">${esc(c.name)}</h1>
    ${c.instruction ? `<p class="instruction">${esc(c.instruction)}</p>` : ''}
    ${sites}`;
  document.title = `${c.name} | HocusFocus`;
}

$('stage').addEventListener('click', e => {
  const a = e.target.closest('a.site');
  if (!a) return;
  linkLabel = a.dataset.title; linkClickedAt = Date.now();
});

document.addEventListener('visibilitychange', onAttentionChange);
window.addEventListener('storage', e => { if (e.key === SEEN && isAway()) poll(); });
window.addEventListener('blur', onAttentionChange);
window.addEventListener('focus', onAttentionChange);
window.addEventListener('pagehide', () => {
  if (!session?.student_id) return;
  rpc('kf_student_poll', { ...me(), p_status: 'weg', p_label: '' }, { keepalive: true }).catch(() => {});
});

// ---------- start ----------
const urlCode = new URLSearchParams(location.search).get('code');
if (session?.student_id && (!urlCode || urlCode.toUpperCase() === session.code)) startLesson();
else showJoin();
