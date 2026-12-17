const van = new URLSearchParams(location.search).get('van');
document.getElementById('host').textContent = van || '';
chrome.runtime.sendMessage({ type: 'blocked', from: van || '' }).catch(() => {});
document.getElementById('back').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'back' }));
