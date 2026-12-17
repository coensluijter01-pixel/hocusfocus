chrome.runtime.sendMessage({ type: 'status' }, r => {
  const t = document.getElementById('t'), s = document.getElementById('s');
  if (!r?.joined) { t.textContent = 'Niet in een les'; s.textContent = 'Doe mee via de HocusFocus-website. De extensie werkt dan vanzelf.'; return; }
  if (!r.locked) { t.textContent = 'In de les'; s.textContent = 'Je docent heeft de browser niet vergrendeld. Alles is bereikbaar.'; return; }
  t.textContent = 'Browser vergrendeld';
  s.textContent = r.allowed.length > 1 ? `Toegestaan: ${r.allowed.filter(h => !/login|accounts|entree/.test(h)).join(', ')}` : 'Alleen HocusFocus is nu bereikbaar.';
});
