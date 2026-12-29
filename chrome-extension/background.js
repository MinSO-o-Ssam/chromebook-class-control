const DEFAULT_CONFIG = {
  serverUrl: 'https://chromebook-class-control.onrender.com',
  roomCode: '4829'
};

let lastLockState = { locked: false, reason: '' };
let remoteAutoLaunch = false;

async function getConfig() {
  const stored = await chrome.storage.sync.get(DEFAULT_CONFIG);
  return {
    serverUrl: (stored.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\/+$/, ''),
    roomCode: (stored.roomCode || DEFAULT_CONFIG.roomCode).trim().toUpperCase()
  };
}

async function ensureStudentTabOpen() {
  const cfg = await getConfig();
  if (!cfg.serverUrl) return;
  const targetUrl = `${cfg.serverUrl}/student?room=${encodeURIComponent(cfg.roomCode)}&autolaunch=1`;
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((t) => t.url && t.url.startsWith(`${cfg.serverUrl}/student`));
  if (existing) {
    chrome.tabs.update(existing.id, { active: true });
  } else {
    chrome.tabs.create({ url: targetUrl, active: true });
  }
}

async function pollServerStatus() {
  const cfg = await getConfig();
  if (!cfg.serverUrl) return;
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/rooms/${encodeURIComponent(cfg.roomCode)}/status`, {
      cache: 'no-store'
    });
    if (!resp.ok) return;
    const data = await resp.json();
    lastLockState = { locked: Boolean(data.locked), reason: data.reason || '' };
    const nextAutoLaunch = Boolean(data.autoLaunchEnabled);

    // If teacher turned ON remote auto-launch from dashboard, ensure student tab is open
    if (nextAutoLaunch && !remoteAutoLaunch) {
      ensureStudentTabOpen();
    }
    remoteAutoLaunch = nextAutoLaunch;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || tab.url.startsWith('chrome://')) continue;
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

chrome.runtime.onStartup.addListener(async () => {
  await pollServerStatus();
  if (remoteAutoLaunch) ensureStudentTabOpen();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('poll-lock', { periodInMinutes: 0.5 });
  pollServerStatus();
});

// Only prevent closing student tab when teacher enabled remote auto-launch
chrome.tabs.onRemoved.addListener(async () => {
  if (!remoteAutoLaunch) return;
  const cfg = await getConfig();
  const tabs = await chrome.tabs.query({});
  const hasStudent = tabs.some((t) => t.url && t.url.startsWith(`${cfg.serverUrl}/student`));
  if (!hasStudent && tabs.length > 0) {
    ensureStudentTabOpen();
  }
});

// Clicking toolbar icon always opens student tab manually
chrome.action.onClicked.addListener(() => {
  ensureStudentTabOpen();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll-lock') pollServerStatus();
});

setInterval(pollServerStatus, 2500);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'GET_LOCK_STATE') {
    sendResponse(lastLockState);
  }
});
