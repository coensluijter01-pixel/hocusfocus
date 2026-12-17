// Kleine wrapper rond de Supabase RPC-functies (geen library nodig).
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

// De docentpagina zet hier een functie die het toegangstoken van de ingelogde docent geeft.
// Leerling- en bordpagina laten dit leeg: die roepen alles anoniem aan.
let authToken = null;
export function useAuth(getToken) { authToken = getToken; }

export async function rpc(fn, args = {}, { keepalive = false } = {}) {
  const headers = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  const token = authToken ? await authToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers, body: JSON.stringify(args), keepalive,
    });
  } catch {
    throw new ApiError('Geen verbinding met de server.', 0);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(data?.message || `Fout ${res.status}`, res.status, data?.code);
  return data;
}

export function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { return null; }
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Iconen in de lijn van SF Symbols (24×24, ronde lijnen).
const ICONS = {
  focus: '<path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M20 15v2.5a2.5 2.5 0 0 1-2.5 2.5H15M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>',
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.6" r="1.1" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevron: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1.2"/><rect x="14" y="4" width="6" height="6" rx="1.2"/><rect x="4" y="14" width="6" height="6" rx="1.2"/><path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 19.5v.5M20 14v.5"/>',
  more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3.2"/>',
  arrow: '<path d="M7.5 16.5l9-9M9 7.5h7.5V15"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.2-1.2"/>',
  people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19c.6-3.3 3-5 6-5s5.4 1.7 6 5"/><circle cx="17" cy="9.5" r="2.5"/><path d="M16.5 14.2c2.3.2 4 1.7 4.5 4.3"/>',
  person: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c.8-3.8 3.6-5.8 7-5.8s6.2 2 7 5.8"/>',
  copy: '<rect x="8" y="8" width="11.5" height="11.5" rx="2.2"/><path d="M15.5 8V6.2A2.2 2.2 0 0 0 13.3 4H6.2A2.2 2.2 0 0 0 4 6.2v7.1a2.2 2.2 0 0 0 2.2 2.2H8"/>',
  trash: '<path d="M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6.5 7l.9 11.2a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8L17.5 7"/>',
  rooms: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 10h17M9 10v9"/>',
  hourglass: '<path d="M7 3.5h10M7 20.5h10M8 3.5c0 4 3.8 5.5 4 8.5-.2 3-4 4.5-4 8.5M16 3.5c0 4-3.8 5.5-4 8.5.2 3 4 4.5 4 8.5"/>',
  leave: '<path d="M14 4.5h3.5A2.5 2.5 0 0 1 20 7v10a2.5 2.5 0 0 1-2.5 2.5H14M10 8l-4 4 4 4M6 12h10"/>',
  pencil: '<path d="M14.5 5.5l4 4M4 20l1-4.5L15.8 4.7a1.8 1.8 0 0 1 2.5 0l1 1a1.8 1.8 0 0 1 0 2.5L8.5 19z"/>',
  timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.6M10 3h4M18.5 6.5l1.2-1.2"/>',
  hand: '<path d="M8 11.5V6a1.5 1.5 0 0 1 3 0v5M11 10.5V4.5a1.5 1.5 0 0 1 3 0v6M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5c0 4-2.6 6.5-6 6.5-2.6 0-4.1-1.2-5.4-3.3L4 13.4a1.5 1.5 0 0 1 2.4-1.7L8 13.5"/>',
  chart: '<path d="M5 20V13M10 20V8M15 20v-5M20 20V5M3 20h18"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="15" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="9" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="15" r="1.2" fill="currentColor" stroke="none"/>',
  groups: '<circle cx="12" cy="7.5" r="2.6"/><circle cx="5.5" cy="10" r="2.1"/><circle cx="18.5" cy="10" r="2.1"/><path d="M7.5 19c.5-3 2.3-4.6 4.5-4.6s4 1.6 4.5 4.6M2.5 18c.3-2.1 1.5-3.3 3-3.5M21.5 18c-.3-2.1-1.5-3.3-3-3.5"/>',
  display: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke-linejoin="round"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  bubble: '<path d="M4 11.5C4 7.4 7.6 4.5 12 4.5s8 2.9 8 7-3.6 7-8 7c-1 0-2-.1-2.9-.4L5 19.5l1-3.4C4.7 14.9 4 13.3 4 11.5z"/>',
  sparkle: '<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  shield: '<path d="M12 3.5l7 2.6v5.4c0 4.4-3 7.8-7 9-4-1.2-7-4.6-7-9V6.1z"/><path d="M9 12.2l2.2 2.2L15.5 10"/>',
  shieldoff: '<path d="M12 3.5l7 2.6v5.4c0 4.4-3 7.8-7 9-4-1.2-7-4.6-7-9V6.1z"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  share: '<path d="M12 3.5v11M8 7l4-3.5L16 7"/><path d="M8.5 10.5H7a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1.5"/>',
  xfill: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4" stroke="var(--bg-2)" stroke-width="2"/>',
  minusfill: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M7.5 12h9" stroke="#fff" stroke-width="2.2"/>',
  plusfill: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M12 7.5v9M7.5 12h9" stroke="#fff" stroke-width="2.2"/>',
};

export function icon(name, cls = '') {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// Vervangt <i data-icon="naam"></i> in de HTML door het icoon.
export function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach(el => { el.outerHTML = icon(el.dataset.icon, el.className); });
}

export function initials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] || '?';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export function toast(msg, iconName = 'check') {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const el = document.createElement('div');
  el.className = 'toast'; el.setAttribute('role', 'status');
  el.innerHTML = `${icon(iconName)}<span></span>`;
  el.querySelector('span').textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 2400);
}

export function mmss(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Timer lokaal laten aftellen tussen twee verversingen door.
// `timer` komt van de server: { running, paused, left, total, label }.
export function makeClock(onTick) {
  let deadline = null, snapshot = null, id = null;
  function tick() {
    if (!snapshot) return onTick(null);
    const left = snapshot.paused ? snapshot.left : Math.max(0, (deadline - Date.now()) / 1000);
    onTick({ ...snapshot, left, done: !snapshot.paused && left <= 0 });
  }
  return {
    set(timer) {
      const next = timer && !timer.paused ? Date.now() + timer.left * 1000 : null;
      // kleine verschillen door netwerkvertraging negeren, anders verspringt de klok
      if (!(next && deadline && snapshot && !snapshot.paused && Math.abs(next - deadline) < 1500)) deadline = next;
      snapshot = timer;
      if (!timer) { clearInterval(id); id = null; }
      else if (!id) id = setInterval(tick, 250);
      tick();
    },
  };
}

// Melding bovenin als de server even niet bereikbaar is.
export function offline(on) {
  let el = document.getElementById('hf-offline');
  if (!on) { el?.remove(); return; }
  if (el) return;
  el = document.createElement('div');
  el.id = 'hf-offline'; el.className = 'offline'; el.setAttribute('role', 'status');
  el.innerHTML = `${icon('info')}<span>Geen verbinding. We proberen het steeds opnieuw.</span>`;
  document.body.append(el);
}

// Wachttijd tot de volgende verversing: rustiger als het venster niet in beeld is,
// en steeds langer wachten (tot 15 s) als het misgaat, zodat de server niet overspoeld wordt.
export function nextDelay(base, hiddenBase, fails) {
  const b = document.hidden ? hiddenBase : base;
  return fails ? Math.min(15000, b * 2 ** Math.min(fails, 4)) : b;
}
