// Draait alleen op de HocusFocus-site. Geeft de les-gegevens van de pagina door aan de extensie.
(() => {
  document.documentElement.dataset.hocusfocusExtension = chrome.runtime.getManifest().version;

  window.addEventListener('message', e => {
    // alleen berichten van de HocusFocus-pagina zelf
    if (e.source !== window || e.origin !== location.origin) return;
    const m = e.data;
    if (!m || m.source !== 'hocusfocus-page') return;
    if (m.type === 'state' || m.type === 'leave') {
      chrome.runtime.sendMessage({ ...m, site: location.origin }).catch(() => {});
    }
  });

  // laat de pagina weten dat de extensie er is
  const hello = () => window.postMessage({ source: 'hocusfocus-ext', type: 'hello', version: chrome.runtime.getManifest().version }, location.origin);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hello); else hello();
})();
