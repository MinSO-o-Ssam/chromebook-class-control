const DEFAULT_CONFIG = {
  serverUrl: 'https://chromebook-class-control.onrender.com',
  roomCode: '4829',
  autoLaunch: false
};

chrome.storage.sync.get(DEFAULT_CONFIG, (cfg) => {
  document.getElementById('serverUrl').value = cfg.serverUrl;
  document.getElementById('roomCode').value = cfg.roomCode;
  document.getElementById('autoLaunch').checked = cfg.autoLaunch === true;
});

document.getElementById('btnSave').addEventListener('click', async () => {
  const serverUrl = document.getElementById('serverUrl').value.trim().replace(/\/+$/, '');
  const roomCode = document.getElementById('roomCode').value.trim().toUpperCase() || '4829';
  const autoLaunch = document.getElementById('autoLaunch').checked;
  const pin = document.getElementById('pin').value.trim();
  const msg = document.getElementById('msg');

  if (!serverUrl) {
    msg.style.color = '#dc2626';
    msg.textContent = '웹 앱 서버 주소를 입력해 주세요.';
    return;
  }

  try {
    const resp = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomCode)}/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const data = await resp.json();
    if (!data.ok) {
      msg.style.color = '#dc2626';
      msg.textContent = '교사 PIN이 일치하지 않습니다.';
      return;
    }
  } catch {
    msg.style.color = '#d97706';
    msg.textContent = '서버에 연결할 수 없어 오프라인으로 저장했습니다. 서버 주소를 다시 확인해 주세요.';
  }

  await chrome.storage.sync.set({ serverUrl, roomCode, autoLaunch });
  msg.style.color = '#16a34a';
  msg.textContent = '설정이 저장되었습니다! 크롬을 다시 열면 자동으로 수업 화면이 실행됩니다.';
});
