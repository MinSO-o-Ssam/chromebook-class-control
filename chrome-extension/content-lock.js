(() => {
  let isLocked = false;
  let overlayHost = null;

  function ensureOverlay(reason) {
    if (!overlayHost) {
      overlayHost = document.createElement('div');
      overlayHost.id = 'chromebook-class-control-lock-host';
      overlayHost.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:auto;';
      const shadow = overlayHost.attachShadow({ mode: 'closed' });
      shadow.innerHTML = `
        <style>
          .wrap {
            position: fixed; inset: 0;
            background: rgba(15, 23, 42, 0.97);
            color: #f8fafc;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            text-align: center; padding: 24px; gap: 14px;
            font-family: -apple-system, BlinkMacSystemFont, "Noto Sans KR", sans-serif;
            user-select: none; touch-action: none;
          }
          h1 { margin: 0; font-size: 24px; }
          p { margin: 0; color: #cbd5e1; font-size: 15px; max-width: 440px; line-height: 1.6; }
        </style>
        <div class="wrap">
          <div style="font-size:52px;">🔒</div>
          <h1>화면이 잠겼습니다</h1>
          <p id="reason-text"></p>
          <p style="font-size:13px; color:#94a3b8;">터치, 터치펜, 키보드 입력이 모두 차단되었습니다. 선생님이 시간을 추가하거나 해제할 때까지 기다려 주세요.</p>
        </div>
      `;
      overlayHost._reasonEl = shadow.getElementById('reason-text');
      (document.documentElement || document.body).appendChild(overlayHost);
    }
    overlayHost._reasonEl.textContent = reason || '허용된 사용 시간이 종료되었습니다.';
    overlayHost.style.display = 'block';
  }

  function removeOverlay() {
    if (overlayHost) overlayHost.style.display = 'none';
  }

  function blockEvent(e) {
    if (!isLocked) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  ['keydown', 'keyup', 'keypress', 'pointerdown', 'touchstart', 'mousedown', 'contextmenu', 'wheel'].forEach((evt) => {
    window.addEventListener(evt, blockEvent, true);
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'CLASS_LOCK_STATE') {
      isLocked = Boolean(msg.locked);
      if (isLocked) ensureOverlay(msg.reason);
      else removeOverlay();
    }
  });
})();
