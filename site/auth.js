// Inloggen voor docenten met Microsoft of Google, via Supabase Auth (PKCE), zonder library.
// Alleen voor de docentpagina. Leerlingen loggen nooit in.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const KEY = 'hocusfocus.auth';            // { access_token, refresh_token, expires_at, user: { email, name } }
const VERIFIER = 'hocusfocus.pkce';
export const PROVIDERS = { azure: 'Microsoft', google: 'Google' };

let session = read();
function read() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } }
function write(s) { session = s; try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* geen opslag */ } }

export const user = () => session?.user || null;

async function authFetch(path, { method = 'GET', body, token } = {}) {
  const headers = { apikey: SUPABASE_KEY };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* geen json */ }
  if (!res.ok) throw Object.assign(new Error(data?.error_description || data?.msg || data?.message || `Fout ${res.status}`), { status: res.status });
  return data;
}

// Welke inlogknoppen er zijn: alleen aanbieders die in Supabase aan staan.
export async function providers() {
  try {
    const s = await authFetch('settings');
    return Object.keys(PROVIDERS).filter(p => s?.external?.[p]);
  } catch { return []; }
}

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function signIn(provider) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem(VERIFIER, verifier);
  const q = new URLSearchParams({
    provider, redirect_to: location.origin + location.pathname,
    code_challenge: challenge, code_challenge_method: 's256',
  });
  if (provider === 'azure') q.set('scopes', 'email');             // Microsoft geeft anders soms geen e-mailadres mee
  if (provider === 'google') q.set('prompt', 'select_account');  // op een gedeelde computer kiezen welk account
  location.href = `${SUPABASE_URL}/auth/v1/authorize?${q}`;
}

function remember(d) {
  const m = d.user?.user_metadata || {};
  write({
    access_token: d.access_token, refresh_token: d.refresh_token,
    expires_at: Date.now() + (d.expires_in || 3600) * 1000,
    user: { email: d.user?.email || m.email || '', name: m.full_name || m.name || '' },
  });
}

// Terug van Microsoft of Google: ?code=... (of ?error=...) omzetten in een sessie.
// Geeft null (niet net ingelogd), '' (gelukt) of een foutmelding.
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  const h = new URLSearchParams(location.hash.slice(1));
  const code = q.get('code');
  const err = q.get('error_description') || h.get('error_description') || q.get('error') || h.get('error');
  if (!code && !err) return null;
  const clean = new URLSearchParams(location.search);
  ['code', 'error', 'error_code', 'error_description', 'state'].forEach(k => clean.delete(k));
  history.replaceState(null, '', location.pathname + (clean.toString() ? `?${clean}` : ''));
  if (err) return `Inloggen lukte niet: ${err.replace(/\+/g, ' ')}`;
  const verifier = sessionStorage.getItem(VERIFIER);
  sessionStorage.removeItem(VERIFIER);
  if (!verifier) return 'Inloggen lukte niet. Probeer het nog eens.';
  try {
    remember(await authFetch('token?grant_type=pkce', { method: 'POST', body: { auth_code: code, code_verifier: verifier } }));
    return '';
  } catch (e) { return `Inloggen lukte niet: ${e.message}`; }
}

// Geldig toegangstoken, zo nodig vernieuwd. null als niet (meer) ingelogd.
let refreshing = null;
export async function accessToken() {
  if (!session) return null;
  if (Date.now() < session.expires_at - 60_000) return session.access_token;
  refreshing ||= authFetch('token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh_token } })
    .then(d => { remember(d); return session.access_token; })
    .catch(e => { if (e.status >= 400 && e.status < 500) write(null); return null; })   // ongeldig: uitgelogd
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function signOut() {
  const t = session?.access_token;
  write(null);
  if (t) await authFetch('logout', { method: 'POST', token: t }).catch(() => {});
}

// Na "account verwijderen" is het token ongeldig; alleen lokaal opruimen.
export function forget() { write(null); }
