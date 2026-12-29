// Icon par ginti aur desktop notification.
chrome.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) return;
  if (msg.type === 'count') {
    const n = msg.reply + msg.follow;
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#e37400' });
    chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' });
  }
  if (msg.type === 'notify') {
    chrome.notifications.create('gnx-' + tabId, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: msg.title,
      message: msg.message,
    });
  }
});

chrome.notifications.onClicked.addListener((id) => {
  const tabId = parseInt(id.replace('gnx-', ''), 10);
  if (isNaN(tabId)) return;
  chrome.tabs.update(tabId, { active: true }, (tab) => {
    if (!chrome.runtime.lastError && tab) chrome.windows.update(tab.windowId, { focused: true });
  });
  chrome.notifications.clear(id);
});
