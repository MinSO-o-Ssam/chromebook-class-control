const DEFAULT_CONFIG = {
  serverUrl: 'https://chromebook-class-control.onrender.com',
  roomCode: '4829',
  autoLaunch: false
};

let lastLockState = { locked: false, reason: '' };

async function getConfig() {
  const stored = await chrome.storage.sync.get(DEFAULT_CONFIG);
  return {
    serverUrl: (stored.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\/+$/, ''),
    roomCode: (stored.roomCode || DEFAULT_CONFIG.roomCode).trim().toUpperCase(),
    autoLaunch: stored.autoLaunch === true
  };
}

async function ensureStudentTabOpen(force = false) {
  const cfg = await getConfig();
  if ((!force && !cfg.autoLaunch) || !cfg.serverUrl) return;
  const targetUrl = `${cfg.serverUrl}/student?room=${encodeURIComponent(cfg.roomCode)}&autolaunch=1`;
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((t) => t.url && t.url.startsWith(`${cfg.serverUrl}/student`));
  if (existing) {
    chrome.tabs.update(existing.id, { active: true });
  } else {
    chrome.tabs.create({ url: targetUrl, active: true });
  }
}

async function pollLockStatus() {
  const cfg = await getConfig();
  if (!cfg.serverUrl) return;
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/rooms/${encodeURIComponent(cfg.roomCode)}/status`, {
      cache: 'no-store'
    });
    if (!resp.ok) return;
    const data = await resp.json();
    lastLockState = { locked: Boolean(data.locked), reason: data.reason || '' };
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || tab.url.startsWith('chrome://')) continue;
      // The /student page handles its own rich lock screen; lock all other tabs via content script
      const isStudentApp = tab.url.startsWith(`${cfg.serverUrl}/student`);
      chrome.tabs.sendMessage(tab.id, {
        type: 'CLASS_LOCK_STATE',
        locked: isStudentApp ? false : lastLockState.locked,
        reason: lastLockState.reason
      }).catch(() => {});
    }
  } catch {
    // Server temporarily unreachable
  }
}

// Auto-launch only if explicitly enabled in options
chrome.runtime.onStartup.addListener(() => {
  ensureStudentTabOpen(false);
  pollLockStatus();
});

chrome.runtime.onInstalled.addListener(() => {
  ensureStudentTabOpen(false);
  chrome.alarms.create('poll-lock', { periodInMinutes: 0.5 });
});

// Re-open student tab if student tries to close it while autoLaunch is enabled
chrome.tabs.onRemoved.addListener(async () => {
  const cfg = await getConfig();
  if (!cfg.autoLaunch) return;
  const tabs = await chrome.tabs.query({});
  const hasStudent = tabs.some((t) => t.url && t.url.startsWith(`${cfg.serverUrl}/student`));
  if (!hasStudent && tabs.length > 0) {
    ensureStudentTabOpen(false);
  }
});

// Toolbar icon opens student tab on demand
chrome.action.onClicked.addListener(() => {
  ensureStudentTabOpen(true);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll-lock') pollLockStatus();
});

// Fast 2-second poll while service worker is active
setInterval(pollLockStatus, 2000);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'GET_LOCK_STATE') {
    sendResponse(lastLockState);
  }
});
