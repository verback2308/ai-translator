const api = globalThis.browser || chrome;
const fields = ['endpoint', 'deployment', 'apiVersion', 'apiKey', 'lang', 'currencies', 'auto', 'keepLangs', 'langMode'];
const defaults = { deployment: 'gpt-4.1-mini', apiVersion: '2024-10-21', lang: 'Russian', currencies: 'both', keepLangs: 'ru', langMode: 'except' };
const el = f => document.getElementById(f);

// Through background.js: it restores the settings Safari may have dropped before they are shown.
api.runtime.sendMessage({ cmd: 'settings' }).then(res => res.r).then(s => {
  for (const f of fields) {
    if (f === 'auto') el(f).checked = !!s.auto;
    else el(f).value = s[f] ?? defaults[f] ?? '';
  }
  // Save the shown defaults too: background.js and content.js read only the storage.
  api.storage.local.set({ ...defaults, ...s });
  if (!s.apiKey || location.search === '?tab') document.querySelector('details').open = true;
});
for (const f of fields) {
  // 'input', not 'change': closing the popup right after pasting would lose the value.
  el(f).addEventListener('input', e => api.storage.local.set({ [f]: f === 'auto' ? e.target.checked : e.target.value.trim() }));
}

// The popup closes as soon as Safari loses focus; a tab stays open while values are copied from elsewhere.
document.getElementById('inTab').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('ui.html?tab') });
  window.close();
});

for (const b of document.querySelectorAll('button[data-mode]')) {
  b.addEventListener('click', async () => {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    await api.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
    await api.tabs.sendMessage(tab.id, { cmd: 'toggle', mode: b.dataset.mode });
    window.close();
  });
}
