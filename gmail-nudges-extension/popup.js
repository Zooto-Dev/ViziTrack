const DEFAULTS = {
  enabled: true,
  replyDays: 3,
  followDays: 5,
  maxDays: 30,
  skipNoReply: true,
  skipUnread: false,
};

chrome.storage.sync.get(DEFAULTS, (cfg) => {
  for (const key of Object.keys(DEFAULTS)) {
    const el = document.getElementById(key);
    if (el.type === 'checkbox') el.checked = cfg[key];
    else el.value = cfg[key];
    el.addEventListener('change', () => {
      const value =
        el.type === 'checkbox'
          ? el.checked
          : Math.max(1, parseInt(el.value, 10) || DEFAULTS[key]);
      chrome.storage.sync.set({ [key]: value });
    });
  }
});
