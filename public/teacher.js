import { renderPdfPageToCanvas, renderImageToCanvas, renderBlankBoardToCanvas } from '/pdf-helper.js';
import { createZoomController, drawNormalizedStroke, eraseStrokesAtPoint } from '/board-zoom.js';

const socket = io();

const state = {
  roomCode: '4829',
  pin: '1234',
  remainingSec: 60,
  isRunning: false,
  isGlobalLocked: false,
  isSessionEnded: false,
  shareTeacherInk: false,
  autoLaunchEnabled: false,
  activeBoardId: null,
  boards: [],
  doc: { kind: 'blank', title: '빈 화이트보드', url: null, currentPage: 1, totalPages: 1 },
  teacherStrokesByPage: {},
  sharedStudentOverlay: null,
  students: [],
  submissions: [],
  zoomTarget: null
};

// Drawing & Zoom state
const bgCanvas = document.getElementById('bg-canvas');
const sharedCanvas = document.getElementById('shared-canvas');
const inkCanvas = document.getElementById('ink-canvas');
const inkCtx = inkCanvas.getContext('2d');

const zoomCtrl = createZoomController({
  viewportEl: document.getElementById('board-viewport'),
  stageEl: document.getElementById('board-stage'),
  zoomLabelEl: document.getElementById('btn-zoom-reset'),
  sectionEl: document.getElementById('teacher-board-section'),
  fullscreenBtnEl: document.getElementById('btn-fullscreen')
});

document.getElementById('btn-zoom-in').addEventListener('click', () => zoomCtrl.zoomBy(0.25));
document.getElementById('btn-zoom-out').addEventListener('click', () => zoomCtrl.zoomBy(-0.25));
document.getElementById('btn-zoom-reset').addEventListener('click', () => zoomCtrl.resetZoom());
document.getElementById('btn-fit-page').addEventListener('click', () => zoomCtrl.fitPage());
document.getElementById('btn-fit-width').addEventListener('click', () => zoomCtrl.fitWidth());
document.getElementById('btn-fullscreen').addEventListener('click', () => zoomCtrl.toggleFullscreen());

let joinedAsTeacher = false;
let drawing = false;
let tool = 'pen';
let color = '#dc2626';
let penWidth = 4;
let eraserWidth = 24;
let currentStroke = null;
let strokeErasedDirty = false;

// ==================== LOGIN & AUTO-REJOIN ====================
document.getElementById('btn-login').addEventListener('click', joinAsTeacher);
document.getElementById('login-pin').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinAsTeacher();
});

function joinAsTeacher() {
  const roomCode = document.getElementById('login-room').value.trim().toUpperCase() || '4829';
  const pin = document.getElementById('login-pin').value.trim();
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');

  socket.emit('teacher:join', { roomCode, pin }, (res) => {
    if (!res || !res.ok) {
      errEl.textContent = (res && res.error) || '입장에 실패했습니다.';
      errEl.classList.remove('hidden');
      return;
    }
    joinedAsTeacher = true;
    state.roomCode = roomCode;
    state.pin = pin;
    document.getElementById('login-overlay').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    document.getElementById('room-badge').textContent = `수업 코드: ${state.roomCode}`;
    applyFullState(res.state);
  });
}

// Rejoin automatically if tablet/mobile suspends WebSocket (e.g. while OS file picker is open)
socket.on('connect', () => {
  if (joinedAsTeacher) {
    socket.emit('teacher:join', { roomCode: state.roomCode, pin: state.pin }, (res) => {
      if (res && res.ok) applyFullState(res.state);
    });
  }
});

function updateShareInkButton() {
  const btn = document.getElementById('btn-share-ink');
  if (!btn) return;
  if (state.shareTeacherInk) {
    btn.textContent = '내 판서 공유: ON';
    btn.className = 'btn btn-xs btn-primary';
  } else {
    btn.textContent = '내 판서 공유: OFF';
    btn.className = 'btn btn-xs';
  }
}

document.getElementById('btn-share-ink').addEventListener('click', () => {
  socket.emit('teacher:setShareInk', { enabled: !state.shareTeacherInk });
});

function updateAutoLaunchButton() {
  const btn = document.getElementById('btn-auto-launch');
  if (!btn) return;
  if (state.autoLaunchEnabled) {
    btn.textContent = '크롬 자동실행: ON';
    btn.className = 'btn btn-sm btn-primary';
  } else {
    btn.textContent = '크롬 자동실행: OFF';
    btn.className = 'btn btn-sm';
  }
}

document.getElementById('btn-auto-launch').addEventListener('click', () => {
  socket.emit('teacher:setAutoLaunch', { enabled: !state.autoLaunchEnabled });
});

function applyFullState(s) {
  state.remainingSec = s.remainingSec;
  state.isRunning = s.isRunning;
  state.isGlobalLocked = s.isGlobalLocked;
  state.isSessionEnded = s.isSessionEnded;
  state.shareTeacherInk = Boolean(s.shareTeacherInk);
  state.autoLaunchEnabled = Boolean(s.autoLaunchEnabled);
  state.activeBoardId = s.activeBoardId;
  state.boards = s.boards || [];
  state.doc = s.doc;
  state.teacherStrokesByPage = s.teacherStrokesByPage || {};
  state.sharedStudentOverlay = s.sharedStudentOverlay || null;
  state.students = s.students || [];
  state.submissions = s.submissions || [];

  updateTimerUI();
  updateShareInkButton();
  updateAutoLaunchButton();
  renderBoardTabs();
  renderCurrentDocument();
  renderMonitorGrid();
  renderSubmissionsGrid();
}

function renderBoardTabs() {
  const container = document.getElementById('board-tabs');
  if (!container) return;
  container.innerHTML = '';
  state.boards.forEach((b, idx) => {
    const tab = document.createElement('div');
    tab.className = `board-tab ${b.id === state.activeBoardId ? 'active' : ''}`;
    tab.dataset.boardId = b.id;
    const shortName = b.label.length > 18 ? `${b.label.slice(0, 17)}…` : b.label;
    tab.innerHTML = `
      <span>${idx + 1}. ${escapeHtml(shortName)}</span>
      ${state.boards.length > 1 ? `<button class="board-tab-close" data-del-board="${escapeHtml(b.id)}" title="보드 닫기">×</button>` : ''}
    `;
    container.appendChild(tab);
  });
}

document.getElementById('board-tabs').addEventListener('click', (e) => {
  const delBtn = e.target.closest('[data-del-board]');
  if (delBtn) {
    e.stopPropagation();
    if (confirm('이 보드와 해당 보드의 판서를 삭제할까요?')) {
      socket.emit('teacher:deleteBoard', { boardId: delBtn.dataset.delBoard });
    }
    return;
  }
  const tab = e.target.closest('[data-board-id]');
  if (tab && tab.dataset.boardId !== state.activeBoardId) {
    socket.emit('teacher:switchBoard', { boardId: tab.dataset.boardId });
  }
});

document.getElementById('btn-new-board').addEventListener('click', () => {
  socket.emit('teacher:createBoard');
});

// ==================== SOCKET EVENTS ====================
socket.on('timer:sync', (t) => {
  state.remainingSec = t.remainingSec;
  state.isRunning = t.isRunning;
  state.isGlobalLocked = t.isGlobalLocked;
  state.isSessionEnded = t.isSessionEnded;
  updateTimerUI();
  renderMonitorGrid();
});

socket.on('board:shareInkChanged', ({ shareTeacherInk }) => {
  state.shareTeacherInk = Boolean(shareTeacherInk);
  updateShareInkButton();
});

socket.on('room:autoLaunchChanged', ({ autoLaunchEnabled }) => {
  state.autoLaunchEnabled = Boolean(autoLaunchEnabled);
  updateAutoLaunchButton();
});

socket.on('board:activated', ({ activeBoardId, boards, doc, shareTeacherInk, teacherStrokesByPage, sharedStudentOverlay }) => {
  state.activeBoardId = activeBoardId;
  state.boards = boards || state.boards;
  state.doc = doc;
  if (typeof shareTeacherInk === 'boolean') {
    state.shareTeacherInk = shareTeacherInk;
    updateShareInkButton();
  }
  state.teacherStrokesByPage = teacherStrokesByPage || {};
  state.sharedStudentOverlay = sharedStudentOverlay || null;
  renderBoardTabs();
  renderCurrentDocument();
});

socket.on('doc:pageChanged', ({ boardId, currentPage, totalPages, boards }) => {
  if (boards) {
    state.boards = boards;
    renderBoardTabs();
  }
  if (boardId && boardId !== state.activeBoardId) return;
  state.doc.currentPage = currentPage;
  state.doc.totalPages = totalPages;
  state.sharedStudentOverlay = null;
  renderCurrentDocument();
});

socket.on('teacher:strokesReplaced', ({ boardId, page, strokes }) => {
  if (boardId && boardId !== state.activeBoardId) return;
  state.teacherStrokesByPage[String(page)] = strokes;
  redrawInk();
});

socket.on('board:sharedOverlay', (overlay) => {
  state.sharedStudentOverlay = overlay;
  renderSharedOverlay();
});

socket.on('students:list', (list) => {
  state.students = list || [];
  renderMonitorGrid();
});

socket.on('student:previewUpdated', ({ studentId, imageData, inkOnlyData, lastUpdated }) => {
  const st = state.students.find((x) => x.id === studentId);
  if (st) {
    st.lastPreview = imageData;
    st.lastInkOnly = inkOnlyData;
    st.lastUpdated = lastUpdated;
    const img = document.getElementById(`thumb-img-${CSS.escape(studentId)}`);
    if (img) img.src = imageData;
    if (state.zoomTarget && state.zoomTarget.type === 'live' && state.zoomTarget.studentId === studentId) {
      document.getElementById('zoom-img').src = imageData;
    }
  }
});

socket.on('submission:new', (sub) => {
  state.submissions.unshift(sub);
  renderSubmissionsGrid();
});

// ==================== TIMER & CONTROLS ====================
function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function updateTimerUI() {
  document.getElementById('timer-display').textContent = formatTime(state.remainingSec);
  const pill = document.getElementById('status-pill');
  const startBtn = document.getElementById('btn-start-pause');
  const lockBtn = document.getElementById('btn-global-lock');

  if (state.isSessionEnded) {
    pill.textContent = '수업 종료됨';
    pill.className = 'pill pill-danger';
    startBtn.textContent = '다시 시작';
    lockBtn.textContent = '전체 잠금 해제';
  } else if (state.isGlobalLocked || state.remainingSec <= 0) {
    pill.textContent = state.remainingSec <= 0 ? '시간 종료 (잠김)' : '전체 잠김';
    pill.className = 'pill pill-danger';
    startBtn.textContent = '시작';
    lockBtn.textContent = '전체 잠금 해제';
  } else if (state.isRunning) {
    pill.textContent = '사용 활성화 중';
    pill.className = 'pill pill-success';
    startBtn.textContent = '일시정지';
    lockBtn.textContent = '전체 즉시 잠금';
  } else {
    pill.textContent = '대기 / 일시정지';
    pill.className = 'pill pill-warning';
    startBtn.textContent = '시작';
    lockBtn.textContent = '전체 즉시 잠금';
  }
}

document.querySelectorAll('[data-delta]').forEach((btn) => {
  btn.addEventListener('click', () => {
    socket.emit('teacher:adjustTime', { deltaSec: Number(btn.dataset.delta) });
  });
});
document.getElementById('btn-start-pause').addEventListener('click', () => socket.emit('teacher:toggleTimer'));
document.getElementById('btn-global-lock').addEventListener('click', () => {
  socket.emit('teacher:toggleGlobalLock', (res) => {
    if (!res || !res.ok) {
      socket.emit('teacher:join', { roomCode: state.roomCode, pin: state.pin }, (j) => {
        if (j && j.ok) socket.emit('teacher:toggleGlobalLock');
      });
    }
  });
});

document.getElementById('btn-end-session').addEventListener('click', () => {
  const entered = prompt('수업을 종료하고 모든 학생 크롬북을 잠급니다.\n교사 PIN을 입력하세요:');
  if (entered === null) return;
  socket.emit('teacher:endSession', { pin: entered }, (res) => {
    if (!res || !res.ok) alert((res && res.error) || 'PIN이 올바르지 않습니다.');
  });
});

document.getElementById('btn-copy-link').addEventListener('click', async () => {
  const url = `${window.location.origin}/student?room=${encodeURIComponent(state.roomCode)}`;
  try {
    await navigator.clipboard.writeText(url);
    alert(`학생 접속 링크가 복사되었습니다:\n${url}`);
  } catch {
    prompt('학생 크롬북·태블릿에서 아래 주소로 접속하세요:', url);
  }
});

// ==================== DOCUMENT UPLOAD & RENDERING ====================
document.getElementById('doc-upload').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const statusEl = document.getElementById('upload-status');
  statusEl.textContent = '업로드 및 문서 변환 중...';
  const fd = new FormData();
  fd.append('file', file);

  try {
    const resp = await fetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/upload`, {
      method: 'POST',
      headers: { 'X-Teacher-Pin': state.pin },
      body: fd
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || '업로드 실패');
    if (data.boardState) {
      state.activeBoardId = data.boardState.activeBoardId;
      state.boards = data.boardState.boards || state.boards;
      state.doc = data.boardState.doc;
      state.teacherStrokesByPage = data.boardState.teacherStrokesByPage || {};
      state.sharedStudentOverlay = data.boardState.sharedStudentOverlay || null;
      renderBoardTabs();
      await renderCurrentDocument();
    }
    statusEl.textContent = '공유 완료!';
    setTimeout(() => { statusEl.textContent = ''; }, 3000);
  } catch (err) {
    statusEl.textContent = '';
    alert(err.message);
  } finally {
    e.target.value = '';
  }
});

document.getElementById('btn-prev-page').addEventListener('click', () => {
  if (state.doc.currentPage > 1) {
    socket.emit('teacher:setPage', { page: state.doc.currentPage - 1, totalPages: state.doc.totalPages });
  }
});
document.getElementById('btn-next-page').addEventListener('click', () => {
  if (state.doc.currentPage < state.doc.totalPages) {
    socket.emit('teacher:setPage', { page: state.doc.currentPage + 1, totalPages: state.doc.totalPages });
  }
});

function syncOverlayCanvasDimensions(w, h) {
  if (sharedCanvas.width !== w || sharedCanvas.height !== h) {
    sharedCanvas.width = w;
    sharedCanvas.height = h;
  }
  if (inkCanvas.width !== w || inkCanvas.height !== h) {
    inkCanvas.width = w;
    inkCanvas.height = h;
  }
  zoomCtrl.setDocumentSize(w, h);
}

async function renderCurrentDocument() {
  const { kind, url, currentPage, title } = state.doc;
  document.getElementById('doc-title').textContent = `현재 자료: ${title}`;

  try {
    let info;
    if (kind === 'pdf' && url) {
      info = await renderPdfPageToCanvas(url, currentPage, bgCanvas);
      if (info.numPages !== state.doc.totalPages) {
        state.doc.totalPages = info.numPages;
        socket.emit('teacher:setPage', { page: state.doc.currentPage, totalPages: info.numPages });
      }
    } else if (kind === 'image' && url) {
      info = await renderImageToCanvas(url, bgCanvas);
      state.doc.totalPages = 1;
    } else {
      info = renderBlankBoardToCanvas(bgCanvas);
      state.doc.totalPages = 1;
    }
    syncOverlayCanvasDimensions(info.width, info.height);
  } catch (err) {
    console.error('Document render error:', err);
    const info = renderBlankBoardToCanvas(bgCanvas);
    syncOverlayCanvasDimensions(info.width, info.height);
  }

  document.getElementById('page-indicator').textContent = `${state.doc.currentPage} / ${state.doc.totalPages} 쪽`;
  document.getElementById('btn-prev-page').disabled = state.doc.currentPage <= 1;
  document.getElementById('btn-next-page').disabled = state.doc.currentPage >= state.doc.totalPages;

  renderSharedOverlay();
  redrawInk();
}

function renderSharedOverlay() {
  const sCtx = sharedCanvas.getContext('2d');
  sCtx.clearRect(0, 0, sharedCanvas.width, sharedCanvas.height);
  const banner = document.getElementById('shared-banner');
  if (!state.sharedStudentOverlay || !state.sharedStudentOverlay.imageData) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  document.getElementById('shared-banner-text').textContent =
    `${state.sharedStudentOverlay.studentName} 학생의 필기를 전체 화면에 공유 중입니다.`;
  const img = new Image();
  img.onload = () => {
    sCtx.clearRect(0, 0, sharedCanvas.width, sharedCanvas.height);
    sCtx.drawImage(img, 0, 0, sharedCanvas.width, sharedCanvas.height);
  };
  img.src = state.sharedStudentOverlay.imageData;
}

document.getElementById('btn-stop-share-student').addEventListener('click', () => {
  socket.emit('teacher:shareStudentOverlay', { imageData: null });
});

// ==================== TEACHER WHITEBOARD INK ====================
const sizeSlider = document.getElementById('pen-width');
const sizeLabel = document.getElementById('size-label');
const sizeValue = document.getElementById('size-value');

function syncSizeSliderUI() {
  const isEraser = tool === 'eraser' || tool === 'stroke-eraser';
  if (isEraser) {
    sizeLabel.textContent = tool === 'stroke-eraser' ? '지우개 범위' : '지우개 크기';
    sizeSlider.min = '10';
    sizeSlider.max = '70';
    sizeSlider.value = String(eraserWidth);
    sizeValue.textContent = String(eraserWidth);
  } else {
    sizeLabel.textContent = '펜 굵기';
    sizeSlider.min = '2';
    sizeSlider.max = '14';
    sizeSlider.value = String(penWidth);
    sizeValue.textContent = String(penWidth);
  }
}

sizeSlider.addEventListener('input', () => {
  const val = Number(sizeSlider.value);
  if (tool === 'eraser' || tool === 'stroke-eraser') eraserWidth = val;
  else penWidth = val;
  sizeValue.textContent = String(val);
});

document.getElementById('teacher-tools').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tool]');
  if (!btn) return;
  tool = btn.dataset.tool;
  if (btn.dataset.color) color = btn.dataset.color;
  const isPan = tool === 'pan';
  zoomCtrl.setPanMode(isPan);
  inkCanvas.classList.toggle('pan-mode', isPan);

  document.querySelectorAll('#teacher-tools .swatch, #teacher-tools button').forEach((el) => {
    el.classList.remove('active', 'btn-primary');
  });
  if (btn.classList.contains('swatch')) btn.classList.add('active');
  else btn.classList.add('btn-primary');
  syncSizeSliderUI();
});

document.getElementById('btn-undo').addEventListener('click', () => {
  socket.emit('teacher:undoStroke', { page: state.doc.currentPage });
});
document.getElementById('btn-clear-ink').addEventListener('click', () => {
  socket.emit('teacher:clearStrokes', { page: state.doc.currentPage });
});

function getPageStrokes() {
  const key = String(state.doc.currentPage);
  if (!state.teacherStrokesByPage[key]) state.teacherStrokesByPage[key] = [];
  return state.teacherStrokesByPage[key];
}

function redrawInk() {
  inkCtx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
  for (const s of getPageStrokes()) drawNormalizedStroke(inkCtx, inkCanvas, s);
  if (currentStroke) drawNormalizedStroke(inkCtx, inkCanvas, currentStroke);
}

function getNormalizedPos(e) {
  const rect = inkCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) / rect.width,
    y: (e.clientY - rect.top) / rect.height
  };
}

inkCanvas.addEventListener('pointerdown', (e) => {
  if (tool === 'pan') return;
  inkCanvas.setPointerCapture(e.pointerId);
  drawing = true;
  const pos = getNormalizedPos(e);

  if (tool === 'stroke-eraser') {
    strokeErasedDirty = false;
    if (eraseStrokesAtPoint(getPageStrokes(), inkCanvas, pos.x, pos.y, eraserWidth * 0.55)) {
      strokeErasedDirty = true;
      redrawInk();
    }
    return;
  }

  currentStroke = {
    normalized: true,
    eraserSized: tool === 'eraser',
    tool,
    color,
    width: tool === 'eraser' ? eraserWidth : penWidth,
    points: [pos]
  };
  redrawInk();
});

inkCanvas.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  const pos = getNormalizedPos(e);
  if (tool === 'stroke-eraser') {
    if (eraseStrokesAtPoint(getPageStrokes(), inkCanvas, pos.x, pos.y, eraserWidth * 0.55)) {
      strokeErasedDirty = true;
      redrawInk();
    }
    return;
  }
  if (!currentStroke) return;
  currentStroke.points.push(pos);
  redrawInk();
});

function finishStroke() {
  if (!drawing) return;
  drawing = false;
  if (tool === 'stroke-eraser') {
    if (strokeErasedDirty) {
      strokeErasedDirty = false;
      socket.emit('teacher:replaceStrokes', {
        boardId: state.activeBoardId,
        page: state.doc.currentPage,
        strokes: getPageStrokes()
      });
    }
    return;
  }
  if (!currentStroke) return;
  const finished = currentStroke;
  currentStroke = null;
  getPageStrokes().push(finished);
  redrawInk();
  socket.emit('teacher:stroke', { boardId: state.activeBoardId, page: state.doc.currentPage, stroke: finished });
}
inkCanvas.addEventListener('pointerup', finishStroke);
inkCanvas.addEventListener('pointercancel', finishStroke);

// ==================== MONITORING GRID & SUBMISSIONS ====================
document.getElementById('tab-monitor').addEventListener('click', () => {
  document.getElementById('tab-monitor').className = 'btn btn-sm btn-primary';
  document.getElementById('tab-submissions').className = 'btn btn-sm';
  document.getElementById('monitor-grid').classList.remove('hidden');
  document.getElementById('submissions-grid').classList.add('hidden');
});

document.getElementById('tab-submissions').addEventListener('click', () => {
  document.getElementById('tab-submissions').className = 'btn btn-sm btn-primary';
  document.getElementById('tab-monitor').className = 'btn btn-sm';
  document.getElementById('submissions-grid').classList.remove('hidden');
  document.getElementById('monitor-grid').classList.add('hidden');
});

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderMonitorGrid() {
  const onlineCount = state.students.filter((s) => s.online).length;
  document.getElementById('conn-count').textContent = `학생 ${onlineCount}명 접속`;
  const grid = document.getElementById('monitor-grid');

  if (!state.students.length) {
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:32px 12px; color:var(--muted); font-size:13px;">아직 접속한 학생 크롬북·태블릿이 없습니다.<br />상단의 <strong>[학생 접속 링크 복사]</strong>로 학생 기기에서 입장하면 실시간 화면이 여기에 나타납니다.</div>`;
    return;
  }

  grid.innerHTML = '';
  for (const st of state.students) {
    const isLocked = state.isSessionEnded || st.locked || (!st.overrideUnlock && (state.isGlobalLocked || state.remainingSec <= 0));
    const card = document.createElement('div');
    card.className = 'monitor-card';
    card.innerHTML = `
      <div class="monitor-thumb" data-zoom-live="${escapeHtml(st.id)}">
        <img id="thumb-img-${escapeHtml(st.id)}" src="${st.lastPreview || ''}" alt="${escapeHtml(st.name)}" />
        ${isLocked ? '<div class="monitor-lock-tag">🔒 화면 잠김</div>' : ''}
      </div>
      <div class="row between" style="padding:7px 9px; font-size:12px;">
        <div style="min-width:0;">
          <div style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            ${st.online ? '🟢' : '⚪'} ${escapeHtml(st.name)}
          </div>
          <div style="font-size:11px; color:var(--muted);">${escapeHtml(st.device)}</div>
        </div>
        <div class="row" style="gap:4px;">
          <button class="btn btn-xs" style="color:var(--primary);" data-share-live="${escapeHtml(st.id)}">공유</button>
          <button class="btn btn-xs ${isLocked ? 'btn-danger' : ''}" data-lock-stu="${escapeHtml(st.id)}">${isLocked ? '해제' : '잠금'}</button>
        </div>
      </div>
    `;
    grid.appendChild(card);
  }
}

document.getElementById('monitor-grid').addEventListener('click', (e) => {
  const lockBtn = e.target.closest('[data-lock-stu]');
  if (lockBtn) {
    const sid = lockBtn.dataset.lockStu;
    socket.emit('teacher:toggleStudentLock', { studentId: sid }, (res) => {
      if (!res || !res.ok) {
        socket.emit('teacher:join', { roomCode: state.roomCode, pin: state.pin }, (j) => {
          if (j && j.ok) socket.emit('teacher:toggleStudentLock', { studentId: sid });
        });
      }
    });
    return;
  }
  const shareBtn = e.target.closest('[data-share-live]');
  if (shareBtn) {
    const st = state.students.find((x) => x.id === shareBtn.dataset.shareLive);
    if (st && (st.lastInkOnly || st.lastPreview)) {
      socket.emit('teacher:shareStudentOverlay', {
        studentName: st.name,
        page: state.doc.currentPage,
        imageData: st.lastInkOnly || st.lastPreview
      });
    }
    return;
  }
  const zoomEl = e.target.closest('[data-zoom-live]');
  if (zoomEl) {
    const st = state.students.find((x) => x.id === zoomEl.dataset.zoomLive);
    if (!st || !st.lastPreview) return;
    state.zoomTarget = { type: 'live', studentId: st.id };
    document.getElementById('zoom-title').textContent = `${st.name} · 실시간 화면 감시`;
    document.getElementById('zoom-sub').textContent = `${st.device} · 실시간 중계 중`;
    document.getElementById('zoom-img').src = st.lastPreview;
    document.getElementById('zoom-modal').classList.remove('hidden');
  }
});

function renderSubmissionsGrid() {
  document.getElementById('sub-count').textContent = state.submissions.length;
  const grid = document.getElementById('submissions-grid');
  if (!state.submissions.length) {
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:32px 12px; color:var(--muted); font-size:13px;">아직 제출된 터치펜 필기 응답이 없습니다.</div>`;
    return;
  }
  grid.innerHTML = '';
  state.submissions.forEach((sub, idx) => {
    const card = document.createElement('div');
    card.className = 'monitor-card';
    card.innerHTML = `
      <div class="monitor-thumb" data-zoom-sub="${idx}">
        <img src="${sub.imageData}" alt="${escapeHtml(sub.studentName)}" />
      </div>
      <div class="row between" style="padding:7px 9px; font-size:12px;">
        <div style="min-width:0;">
          <div style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(sub.studentName)}</div>
          <div style="font-size:11px; color:var(--muted);">${escapeHtml(sub.docTitle)} (${sub.page}쪽) · ${sub.time}</div>
        </div>
        <button class="btn btn-xs" style="color:var(--primary);" data-share-sub="${idx}">공유</button>
      </div>
    `;
    grid.appendChild(card);
  });
}

document.getElementById('submissions-grid').addEventListener('click', (e) => {
  const shareBtn = e.target.closest('[data-share-sub]');
  if (shareBtn) {
    const sub = state.submissions[Number(shareBtn.dataset.shareSub)];
    if (sub) {
      socket.emit('teacher:shareStudentOverlay', {
        studentName: sub.studentName,
        page: sub.page,
        imageData: sub.inkOnlyData || sub.imageData
      });
    }
    return;
  }
  const zoomEl = e.target.closest('[data-zoom-sub]');
  if (zoomEl) {
    const idx = Number(zoomEl.dataset.zoomSub);
    const sub = state.submissions[idx];
    if (!sub) return;
    state.zoomTarget = { type: 'sub', idx };
    document.getElementById('zoom-title').textContent = `${sub.studentName} · 제출된 필기 답안`;
    document.getElementById('zoom-sub').textContent = `${sub.docTitle} (${sub.page}쪽) · ${sub.time}`;
    document.getElementById('zoom-img').src = sub.imageData;
    document.getElementById('zoom-modal').classList.remove('hidden');
  }
});

document.getElementById('btn-zoom-close').addEventListener('click', () => {
  document.getElementById('zoom-modal').classList.add('hidden');
  state.zoomTarget = null;
});
document.getElementById('btn-zoom-share').addEventListener('click', () => {
  if (!state.zoomTarget) return;
  if (state.zoomTarget.type === 'live') {
    const st = state.students.find((x) => x.id === state.zoomTarget.studentId);
    if (st && (st.lastInkOnly || st.lastPreview)) {
      socket.emit('teacher:shareStudentOverlay', {
        studentName: st.name,
        page: state.doc.currentPage,
        imageData: st.lastInkOnly || st.lastPreview
      });
    }
  } else if (state.zoomTarget.type === 'sub') {
    const sub = state.submissions[state.zoomTarget.idx];
    if (sub) {
      socket.emit('teacher:shareStudentOverlay', {
        studentName: sub.studentName,
        page: sub.page,
        imageData: sub.inkOnlyData || sub.imageData
      });
    }
  }
  document.getElementById('zoom-modal').classList.add('hidden');
});
