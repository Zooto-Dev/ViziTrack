const DEFAULTS = globalThis.GNX_DEFAULTS;
const $ = (id) => document.getElementById(id);
let snoozeDays = DEFAULTS.snoozeDays;

// ---- Tabs ----
function show(which) {
  $('list').hidden = which !== 'list';
  $('settings').hidden = which !== 'settings';
  $('tabList').classList.toggle('on', which === 'list');
  $('tabSet').classList.toggle('on', which === 'settings');
}
$('tabList').onclick = () => show('list');
$('tabSet').onclick = () => show('settings');

// ---- Settings ----
chrome.storage.sync.get(DEFAULTS, (cfg) => {
  snoozeDays = cfg.snoozeDays;
  for (const key of Object.keys(DEFAULTS)) {
    const el = $(key);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = cfg[key];
    else el.value = cfg[key];
    el.addEventListener('change', () => {
      let value = el.value;
      if (el.type === 'checkbox') value = el.checked;
      else if (el.type === 'number') value = Math.max(1, parseInt(el.value, 10) || DEFAULTS[key]);
      chrome.storage.sync.set({ [key]: value });
    });
  }
});

// ---- Baaki mails ki list ----
let gmailTabId = null;

async function findGmailTab() {
  const tabs = await chrome.tabs.query({ url: 'https://mail.google.com/*' });
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs.find((t) => current && t.id === current.id) || tabs.find((t) => t.active) || tabs[0];
}

function ask(msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(gmailTabId, msg, (res) => {
      resolve(chrome.runtime.lastError ? null : res);
    });
  });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render(items) {
  const box = $('list');
  box.textContent = '';
  if (!items.length) {
    box.append(el('div', 'empty', 'Koi mail baaki nahi. 🎉'));
    return;
  }
  const groups = [
    ['Jawab dena hai', items.filter((i) => i.kind === 'reply')],
    ['Follow-up karna hai', items.filter((i) => i.kind === 'follow')],
    ['Dekhna hai (pakka nahi kiski baari)', items.filter((i) => i.kind === 'check')],
  ];
  for (const [title, list] of groups) {
    if (!list.length) continue;
    box.append(el('h2', '', `${title} (${list.length})`));
    for (const it of list.sort((a, b) => b.days - a.days)) {
      const row = el('div', 'item');
      const top = el('div', 'top');
      top.append(el('span', 'who', it.sender), el('span', 'when' + (it.red ? ' red' : ''), it.age));
      const acts = el('div', 'acts');
      const act = (text, fn) => {
        const b = el('button', '', text);
        b.onclick = (e) => {
          e.stopPropagation();
          fn();
        };
        acts.append(b);
      };
      const open = async (reply) => {
        await ask({ type: 'open', key: it.key, kind: it.kind, reply });
        chrome.tabs.update(gmailTabId, { active: true });
        window.close();
      };
      act(it.kind === 'follow' ? 'Follow up likho' : 'Jawab likho', () => open(true));
      act(`${snoozeDays} din baad`, async () => render((await ask({ type: 'snooze', key: it.key })).items));
      act('Hatao', async () => render((await ask({ type: 'dismiss', key: it.key })).items));
      row.append(top, el('div', 'subj', it.subject), acts);
      row.onclick = () => open(false);
      box.append(row);
    }
  }
}

(async () => {
  const tab = await findGmailTab();
  if (!tab) {
    $('list').append(el('div', 'empty', 'Pehle Gmail kholo, phir yahan list dikhegi.'));
    return;
  }
  gmailTabId = tab.id;
  const res = await ask({ type: 'list' });
  if (!res) {
    $('list').append(el('div', 'empty', 'Gmail ka tab ek baar reload karo.'));
    return;
  }
  render(res.items);
  if (res.stats) $('stats').textContent = `Thread jaanch: ${res.stats.ok} sahi, ${res.stats.fail} fail, ${res.stats.skipped} CC/group wale chhode`;
  if (!res.listOpen) {
    $('list').append(el('div', 'empty', 'Taaza list ke liye Gmail me Inbox ya Sent kholo.'));
  }
})();
