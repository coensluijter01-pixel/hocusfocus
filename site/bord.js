import { rpc, esc, hydrateIcons, mmss, makeClock, offline, nextDelay } from './api.js';

hydrateIcons();

const $ = id => document.getElementById(id);
const key = location.hash.slice(1);
// ?toon=code|focus|timer|check|beurt|groepjes zet het bord vast op één onderdeel (handig per dia)
const fixed = new URLSearchParams(location.search).get('toon') || 'auto';
const joinBase = location.origin + location.pathname.replace(/bord(\.html)?$/, '');
let timer = null, lastKey = '', lastType = '', data = null, fails = 0;

const clock = makeClock(t => {
  if (t) $('btimer-t').textContent = t.done ? '0:00' : mmss(t.left);
  const big = document.querySelector('[data-clock]');
  if (big && t) {
    big.textContent = mmss(t.left);
    big.classList.toggle('done', t.done);
    const bar = document.querySelector('[data-bar]');
    if (bar && t.total) bar.style.width = `${Math.min(100, 100 * t.left / t.total)}%`;
  }
});

async function refresh() {
  clearTimeout(timer);
  if (!key) return show('<p class="err">Deze link mist het bordnummer. Kopieer de link opnieuw uit het docentenscherm.</p>', 'err');
  try {
    data = await rpc('kf_board_state', { p_key: key });
    fails = 0; offline(false);
    render();
  } catch (err) {
    if (err.code === 'P0002') return show('<p class="err">Dit bord bestaat niet meer. Maak in het docentenscherm een nieuwe link.</p>', 'err');
    fails++; if (fails >= 3) offline(true);
  }
  timer = setTimeout(refresh, nextDelay(1500, 10000, fails));
}

function show(html, k) {
  if (k === lastKey) return;
  const type = k.split('|')[0];
  // alleen een overgang tonen als er een ander onderdeel op het bord komt
  const cls = type === lastType ? 'view' : 'view enter';
  lastKey = k; lastType = type;
  $('bmain').innerHTML = `<div class="${cls}">${html}</div>`;
}

function pickView(d) {
  if (fixed !== 'auto') {
    // vaste weergave zonder iets om te tonen: laat dan zien hoe je meedoet
    const has = { code: true, timer: d.timer, check: d.poll, beurt: d.picked, groepjes: d.groups, focus: d.focus }[fixed];
    return has ? fixed : 'code';
  }
  // Het onderdeel dat het laatst gestart is komt op het bord.
  // De beurtkiezer staat er maximaal 45 seconden; daarna valt het bord terug op wat er nog loopt.
  const ago = d.ago || {};
  const live = Object.entries(ago)
    .filter(([k, v]) => v != null && (k !== 'beurt' || v < 45))
    .filter(([k]) => ({ beurt: d.picked, check: d.poll, focus: d.focus, groepjes: d.groups, timer: d.timer })[k])
    .sort((a, b) => a[1] - b[1]);
  return live.length ? live[0][0] : 'code';
}

function render() {
  const d = data;
  $('bname').textContent = d.name;
  $('bhost').textContent = location.host;
  $('bcode').textContent = d.code;
  $('bqueue').hidden = !d.queue;
  $('bqueue-n').textContent = d.queue === 1 ? '1 vraag' : `${d.queue} vragen`;

  const view = pickView(d);
  $('btimer').hidden = !d.timer || view === 'timer';
  $('bjoin').hidden = view === 'code';

  if (view === 'code') {
    show(`
      <p class="join-how">Ga naar <b>${esc(location.host)}</b> en vul in</p>
      <div class="tiles num">${[...d.code].map(c => `<span>${esc(c)}</span>`).join('')}</div>
      <div class="qr" id="qr"></div>
      <p class="present num" id="present"></p>`, `code|${d.code}`);
    drawQr(d.code);
    $('present').textContent = d.present ? `${d.present} binnen` : 'Nog niemand binnen';
  } else if (view === 'timer') {
    const t = d.timer;
    show(t ? `
      ${t.label ? `<p class="kicker">${esc(t.label)}</p>` : ''}
      <div class="big-clock" data-clock></div>
      <div class="track"><span data-bar></span></div>
      ${t.paused ? '<p class="paused">Gepauzeerd</p>' : ''}` : '<p class="err">Er loopt geen timer.</p>',
      `timer|${t ? [t.label, t.paused, t.total] : ''}`);
  } else if (view === 'check') {
    show(checkHtml(d), `check|${JSON.stringify([d.poll, d.results, d.present])}`);
  } else if (view === 'focus') {
    const f = d.focus;
    show(`<p class="kicker">Iedereen naar</p><div class="focus-title">${esc(f.title)}</div>
      <p class="focus-host">${esc(f.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</p>
      <p class="present">Klik op de knop bovenaan je scherm</p>`, `focus|${f.url}`);
  } else if (view === 'beurt') {
    show(d.picked ? `<p class="kicker">Aan de beurt</p><div class="turn-name">${esc(d.picked.name)}</div>` : '<p class="err">Er is niemand gekozen.</p>',
      `beurt|${d.picked?.name}`);
  } else if (view === 'groepjes') {
    const n = d.groups?.length || 1;
    const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4;           // tot 3 naast elkaar, 4 als 2x2, enz.
    const rows = Math.ceil(n / cols);
    const style = `--w:${Math.floor(88 / cols)}vw;--fs:${rows > 2 ? 1.15 : rows > 1 ? 1.45 : 1.9}em;--fs-h:${rows > 2 ? 1.1 : 1.4}em`;
    show(d.groups ? `<p class="kicker">Groepjes</p><div class="bgroups" style="${style}">${d.groups.map(g =>
      `<div><b>Groep ${g.no}</b><span>${g.members.map(esc).join('<br>')}</span></div>`).join('')}</div>` : '<p class="err">Er zijn geen groepjes.</p>',
      `groepjes|${JSON.stringify(d.groups)}`);
  }
  clock.set(d.timer || null);
}

function checkHtml(d) {
  const p = d.poll;
  if (!p) return '<p class="err">Er loopt geen snelle check.</p>';
  const res = d.results || {};
  const q = p.question ? `<div class="bq">${esc(p.question)}</div>` : '';
  if (!p.show) {
    return `<p class="kicker">Snelle check${p.open ? '' : ', gesloten'}</p>${q}
      <div class="counter num">${res.answered || 0}<small> van ${d.present} beantwoord</small></div>`;
  }
  if (p.kind === 'text') {
    return `${q}<div class="wall">${(res.texts || []).map(a => `<div>${esc(a)}</div>`).join('') || '<p class="err">Nog geen antwoorden.</p>'}</div>`;
  }
  const opts = p.kind === 'scale' ? ['1', '2', '3', '4', '5'] : p.options;
  const total = Math.max(1, res.answered || 0);
  return `${q}<div class="bbars">${opts.map((o, i) => {
    const n = res.counts?.[o] || 0;
    return `<div class="bbar"><span class="l">${p.kind === 'scale' ? o : String.fromCharCode(65 + i)}</span>
      <div class="t"><span style="width:${100 * n / total}%"></span><em>${p.kind === 'scale' ? '' : esc(o)}</em></div>
      <span class="n">${Math.round(100 * n / total)}%</span></div>`;
  }).join('')}</div><p class="present num">${res.answered || 0} van ${d.present} beantwoord</p>`;
}

function drawQr(code) {
  const el = $('qr');
  if (!el || el.firstChild) return;
  try {
    const qr = qrcode(0, 'M'); qr.addData(`${joinBase}?code=${code}`); qr.make();
    el.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
  } catch { /* QR-bibliotheek niet geladen: code staat er toch groot */ }
}

window.addEventListener('hashchange', () => location.reload());
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();
