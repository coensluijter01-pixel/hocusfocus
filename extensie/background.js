// HocusFocus-extensie: vergrendelt de browser als de docent dat aanzet.
// Alleen de HocusFocus-site en de websites uit de actieve lesstand zijn dan bereikbaar.

// Alle adressen waarop HocusFocus draait. Komt er een eigen domeinnaam bij, zet die dan hier
// én in manifest.json (content_scripts.matches), anders werkt de extensie daar niet.
const API = { api: 'https://ecgbocptsqldbskpsqrw.supabase.co', key: 'sb_publishable_1kOCbU1NxFpaKtQRX2N-LQ_A25O5ZTk' };
const SITES = {
  'https://hocusfocus.corrigo.school': API,
  'https://hocusfocus-klas.netlify.app': API,   // oud adres, stuurt door naar hocusfocus.corrigo.school
  'http://localhost:8787': { api: 'http://localhost:8787', key: 'local' },   // alleen voor testen
};
// Hoe lang de vergrendeling blijft zonder bevestiging van de server. Daarna gaat de browser
// vanzelf open: een leerling die zijn laptop dichtklapt zit thuis niet vast.
const UNLOCK_AFTER_MS = 15 * 60 * 1000;
// Inlogpagina's die methodes vaak gebruiken; anders kunnen leerlingen niet inloggen op een toegestane site.
const LOGIN_HOSTS = ['login.microsoftonline.com', 'login.live.com', 'accounts.google.com', 'entree.kennisnet.nl'];
const RULE_ID = 1;
const PING_EVERY_MIN = 0.5;

let mem = null;   // { session, site, lock, blocked, lastPing }

async function load() {
  if (mem) return mem;
  const { hf } = await chrome.storage.local.get('hf');
  mem = hf || { session: null, site: null, lock: null, blocked: 0, lastPing: 0 };
  return mem;
}
async function save() { await chrome.storage.local.set({ hf: mem }); }

const fresh = () => Date.now() - (mem?.freshAt || 0) < UNLOCK_AFTER_MS;
const locked = () => !!(mem?.session && mem.lock?.on && fresh());
const hostOf = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const siteHost = () => hostOf(mem.site);

function allowedHosts() {
  if (!locked()) return [];
  const list = [siteHost()];
  if (!mem.lock.frozen) list.push(...(mem.lock.allowed || []), ...LOGIN_HOSTS);
  return [...new Set(list.filter(Boolean))];
}

function isAllowed(url) {
  if (!locked() || !url) return true;
  if (url.startsWith(chrome.runtime.getURL(''))) return true;          // eigen pagina's (geblokkeerd-scherm)
  if (url === 'about:blank') return true;
  if (!/^https?:/.test(url)) return false;                              // chrome://, edge://, bestanden, enz.
  if (mem.site && url.startsWith(mem.site + '/')) return true;
  const h = hostOf(url);
  return allowedHosts().some(a => h === a || h.endsWith('.' + a));
}

// ---------- regels in de browser ----------
// Regels één voor één bijwerken; twee tegelijk zou dezelfde regel dubbel toevoegen.
let rulesQueue = Promise.resolve();
function applyRules() {
  rulesQueue = rulesQueue.then(applyRulesNow, applyRulesNow);
  return rulesQueue;
}
async function applyRulesNow() {
  const remove = (await chrome.declarativeNetRequest.getDynamicRules()).map(r => r.id);
  const add = [];
  if (locked()) {
    add.push({
      id: RULE_ID, priority: 1,
      // stuur door naar "Dit mag nu niet" en geef het adres mee, zodat de docent ziet wat er tegengehouden werd
      action: { type: 'redirect', redirect: { regexSubstitution: chrome.runtime.getURL('blocked.html') + '?van=\\1' } },
      condition: { regexFilter: '^https?://([^/?#:]+).*$', resourceTypes: ['main_frame'], excludedRequestDomains: allowedHosts() },
    });
  }
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: remove, addRules: add });
  chrome.action.setBadgeText({ text: locked() ? '●' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#0a84ff' });
  if (locked()) await sweepTabs();
}

async function block(tab) {
  const url = chrome.runtime.getURL('blocked.html') + '?van=' + encodeURIComponent(hostOf(tab.url || tab.pendingUrl || '') || (tab.pendingUrl || tab.url || '').split(':')[0] || 'deze pagina');
  try { await chrome.tabs.update(tab.id, { url }); } catch { try { await chrome.tabs.remove(tab.id); } catch { /* al weg */ } }
}

// Het geblokkeerd-scherm meldt zich: tellen en de website onthouden voor de docent.
const recent = new Map();   // tabId -> tijdstip: één poging niet dubbel tellen
async function noteBlocked(tabId, from) {
  const last = recent.get(tabId) || 0;
  recent.set(tabId, Date.now());
  if (Date.now() - last < 1500) return;
  mem.blocked = (mem.blocked || 0) + 1;
  const h = (from || '').toLowerCase().replace(/^www\./, '');
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) mem.hosts = [...new Set([...(mem.hosts || []), h])].slice(-10);
  await save();
  schedulePing(3000);
}

async function sweepTabs() {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) if (!isAllowed(t.pendingUrl || t.url)) await block(t);
  await ensureLessonTab();
}

// Zonder HocusFocus-tabblad kan een leerling de les niet volgen: dan opent de extensie er een.
async function ensureLessonTab() {
  // alleen als de server de vergrendeling net nog bevestigde (niet na het openklappen thuis)
  if (!locked() || !mem.site || Date.now() - (mem.lastPing || 0) > 70000) return;
  const tabs = await chrome.tabs.query({ url: mem.site + '/*' });
  if (!tabs.length) await chrome.tabs.create({ url: mem.site + '/', active: true });
}

// ---------- tabbladen in de gaten houden ----------
chrome.tabs.onCreated.addListener(async t => { await load(); if (locked() && !isAllowed(t.pendingUrl || t.url)) block(t); });
chrome.tabs.onUpdated.addListener(async (id, info, t) => {
  if (!info.url && info.status !== 'loading') return;
  await load();
  if (locked() && !isAllowed(info.url || t.url)) block(t);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await load(); if (!locked()) return;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (t && !isAllowed(t.pendingUrl || t.url)) block(t);
});
chrome.tabs.onRemoved.addListener(async () => { await load(); if (locked()) setTimeout(ensureLessonTab, 300); });

// ---------- berichten van de HocusFocus-pagina ----------
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    await load();
    if (m.type === 'back') {                           // knop op het geblokkeerd-scherm
      const [t] = await chrome.tabs.query({ url: (mem.site || '') + '/*' });
      if (t) { await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); if (sender.tab) chrome.tabs.remove(sender.tab.id); }
      else if (mem.site && sender.tab) await chrome.tabs.update(sender.tab.id, { url: mem.site + '/' });
      return reply({ ok: true });
    }
    if (m.type === 'status') return reply({ locked: locked(), site: mem.site, allowed: allowedHosts(), joined: !!mem.session });
    if (m.type === 'blocked' && sender.url?.startsWith(chrome.runtime.getURL('blocked.html'))) {
      if (locked() && sender.tab) await noteBlocked(sender.tab.id, m.from);
      return reply({ ok: true });
    }

    // vanaf hier alleen berichten van de content-script op de echte HocusFocus-site
    const origin = sender.url ? new URL(sender.url).origin : '';
    if (sender.id !== chrome.runtime.id || !SITES[origin] || m.site !== origin) return reply({ ok: false });
    // Een leerling kan berichten van de pagina zelf namaken (via de console). Daarom geldt:
    // strenger wordt meteen toegepast, losser pas als de server het bevestigt.
    if (m.type === 'leave') { await ping(); return reply({ ok: true }); }   // server zegt of de leerling echt weg is
    if (m.type === 'state' && m.session?.student_id && m.session?.student_token) {
      const incoming = { student_id: m.session.student_id, student_token: m.session.student_token };
      if (mem.session?.student_id !== incoming.student_id) {
        // Nieuwe les (bijvoorbeeld een ander lokaal): eerst bij de server controleren, dan overnemen,
        // met het slot dat de server teruggeeft (ook als dat losser is).
        const r = await ping(incoming, origin);
        return reply({ ok: !!r && !r.removed, locked: locked() });
      }
      mem.site = origin;
      if (stricter(m.lock || null, mem.lock)) {
        mem.lock = m.lock || null; mem.freshAt = Date.now(); await save(); await applyRules();
      } else if (JSON.stringify(m.lock || null) !== JSON.stringify(mem.lock)) {
        if (Date.now() - (mem.lastAsk || 0) > 3000) { mem.lastAsk = Date.now(); schedulePing(0); }
      }
      if (Date.now() - (mem.lastPing || 0) > 25000) schedulePing(0);
      // nieuwe focus: meteen bij de server navragen; die laat de website openen
      if (m.lock?.focus?.at && m.lock.focus.at !== mem.focusAt) schedulePing(0);
      return reply({ ok: true, locked: locked() });
    }
    reply({ ok: false });
  })();
  return true;
});

// Is `a` minstens zo streng als `b`? (aan, bevroren, en niet meer websites toegestaan)
function stricter(a, b) {
  if (!a) return !b;
  if (!b) return true;
  if (b.on && !a.on) return false;
  if (b.frozen && !a.frozen) return false;
  const allowedB = new Set(b.frozen ? [] : b.allowed || []);
  return a.frozen || (a.allowed || []).every(h => allowedB.has(h)) || !b.on;
}

// ---------- focus: iedereen naar dezelfde website ----------
// Zet de docent focus aan, dan opent de extensie die website één keer bij de leerling.
// Alleen op gezag van de server (via ping), en alleen tijdens de les.
async function openFocus(f) {
  if (!f?.url || !f.at || !/^https?:\/\//i.test(f.url) || !mem.session || mem.focusAt === f.at) return;
  if (mem.lock?.frozen || Date.now() - (mem.lastPing || 0) > 70000) return;
  mem.focusAt = f.at; await save();
  const base = u => (u || '').split('#')[0].replace(/\/$/, '');
  const tabs = await chrome.tabs.query({});
  const same = tabs.find(t => base(t.pendingUrl || t.url) === base(f.url));
  try {
    if (same) {
      await chrome.tabs.update(same.id, { active: true });
      await chrome.windows.update(same.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: f.url, active: true });
    }
  } catch { return; }
  // de docent ziet dat de website open is
  const site = SITES[mem.site];
  if (site) fetch(`${site.api}/rest/v1/rpc/kf_student_focus_opened`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: site.key },
    body: JSON.stringify({ p_student: mem.session.student_id, p_token: mem.session.student_token }),
  }).catch(() => {});
}

// ---------- teken van leven naar de docent (ook als de pagina dicht is) ----------
let pingTimer = null;
function schedulePing(ms) { clearTimeout(pingTimer); pingTimer = setTimeout(ping, ms); }

async function ping(session = null, site = null) {
  await load();
  const ses = session || mem.session;
  const st = site || mem.site;
  if (!ses || !SITES[st]) { await applyRules(); return null; }
  const { api, key } = SITES[st];
  const blocked = session ? 0 : (mem.blocked || 0);
  const hosts = session ? [] : (mem.hosts || []);
  try {
    const res = await fetch(`${api}/rest/v1/rpc/kf_ext_ping`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: key },
      body: JSON.stringify({ p_student: ses.student_id, p_token: ses.student_token, p_blocked: blocked, p_hosts: hosts }),
    });
    if (!res.ok) { await applyRules(); return null; }
    const r = await res.json();
    if (session) {
      if (r.removed) return r;                    // onbekende sessie: niets veranderen
      mem.session = session; mem.site = st; mem.blocked = 0; mem.hosts = [];
    } else {
      mem.blocked = Math.max(0, (mem.blocked || 0) - blocked);
      mem.hosts = (mem.hosts || []).filter(h => !hosts.includes(h));
    }
    mem.lastPing = Date.now();
    if (r.removed) { mem.session = null; mem.lock = null; }
    else { mem.lock = r.lock; mem.freshAt = Date.now(); }
    await save(); await applyRules();
    if (!r.removed) await openFocus(r.lock?.focus);   // pas na de nieuwe regels, anders blokkeert hij zichzelf
    return r;
  } catch {
    await applyRules();                           // geen verbinding: na 15 minuten vanzelf open
    return null;
  }
}

chrome.alarms.create('hf-ping', { periodInMinutes: PING_EVERY_MIN });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'hf-ping') ping(); });
chrome.runtime.onStartup.addListener(async () => { await load(); await applyRules(); ping(); });
chrome.runtime.onInstalled.addListener(async () => { await load(); await applyRules(); });
