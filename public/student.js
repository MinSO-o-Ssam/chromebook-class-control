import { renderPdfPageToCanvas, renderImageToCanvas, renderBlankBoardToCanvas } from '/pdf-helper.js';
import { createZoomController, drawNormalizedStroke, eraseStrokesAtPoint } from '/board-zoom.js';

const socket = io();
const params = new URLSearchParams(window.location.search);

const state = {
  roomCode: (params.get('room') || localStorage.getItem('cc_room') || '4829').toUpperCase(),
  studentId: localStorage.getItem('cc_student_id') || `stu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  name: localStorage.getItem('cc_student_name') || '',
  device: /CrOS/i.test(navigator.userAgent) ? 'Chromebook' : (/iPad|Android|Tablet/i.test(navigator.userAgent) ? 'Tablet' : 'PC'),
  joined: false,
  remainingSec: 60,
  isRunning: false,
  isGlobalLocked: false,
  isSessionEnded: false,
  shareTeacherInk: false,
  isIndividualLocked: false,
  isOverrideUnlocked: false,
  activeBoardId: 'default',
  activeBoardLabel: '보드 1',
  doc: { kind: 'blank', title: '빈 화이트보드', url: null, currentPage: 1, totalPages: 1 },
  teacherStrokesByPage: {},
  studentStrokesByPage: {},
  sharedStudentOverlay: null
};

localStorage.setItem('cc_student_id', state.studentId);

const bgCanvas = document.getElementById('bg-canvas');
const sharedCanvas = document.getElementById('shared-canvas');
const teacherInkCanvas = document.getElementById('teacher-ink-canvas');
const teacherInkCtx = teacherInkCanvas.getContext('2d');
const studentInkCanvas = document.getElementById('student-ink-canvas');
const studentInkCtx = studentInkCanvas.getContext('2d');

const zoomCtrl = createZoomController({
  viewportEl: document.getElementById('stu-board-viewport'),
  stageEl: document.getElementById('stu-board-stage'),
  zoomLabelEl: document.getElementById('btn-stu-zoom-reset'),
  sectionEl: document.getElementById('student-board-section'),
  fullscreenBtnEl: document.getElementById('btn-stu-fullscreen')
});

document.getElementById('btn-stu-zoom-in').addEventListener('click', () => zoomCtrl.zoomBy(0.25));
document.getElementById('btn-stu-zoom-out').addEventListener('click', () => zoomCtrl.zoomBy(-0.25));
document.getElementById('btn-stu-zoom-reset').addEventListener('click', () => zoomCtrl.resetZoom());
document.getElementById('btn-stu-fit-page').addEventListener('click', () => zoomCtrl.fitPage());
document.getElementById('btn-stu-fit-width').addEventListener('click', () => zoomCtrl.fitWidth());
document.getElementById('btn-stu-fullscreen').addEventListener('click', () => zoomCtrl.toggleFullscreen());

let drawing = false;
let tool = 'pen';
let color = '#2563eb';
let penWidth = 4;
let eraserWidth = 24;
let currentStroke = null;
let previewTimer = null;

// Prefill join form
document.getElementById('join-room').value = state.roomCode;
document.getElementById('join-name').value = state.name;
document.getElementById('join-device').value = state.device;

document.getElementById('btn-join').addEventListener('click', joinClass);
document.getElementById('join-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinClass();
});

if (params.get('autolaunch') === '1' && state.name) {
  joinClass();
}

function applyStudentRoomState(s) {
  state.remainingSec = s.remainingSec;
  state.isRunning = s.isRunning;
  state.isGlobalLocked = s.isGlobalLocked;
  state.isSessionEnded = s.isSessionEnded;
  state.shareTeacherInk = Boolean(s.shareTeacherInk);
  state.isIndividualLocked = Boolean(s.isIndividualLocked);
  state.isOverrideUnlocked = Boolean(s.isOverrideUnlocked);
  state.activeBoardId = s.activeBoardId || 'default';
  state.activeBoardLabel = s.activeBoardLabel || '보드 1';
  state.doc = s.doc;
  state.teacherStrokesByPage = s.teacherStrokesByPage || {};
  state.sharedStudentOverlay = s.sharedStudentOverlay || null;
  updateLockAndTimerUI();
}

function joinClass() {
  const roomCode = document.getElementById('join-room').value.trim().toUpperCase() || '4829';
  const name = document.getElementById('join-name').value.trim() || `학생 (${state.studentId.slice(-4)})`;
  const device = document.getElementById('join-device').value || 'Chromebook';

  state.roomCode = roomCode;
  state.name = name;
  state.device = device;
  localStorage.setItem('cc_room', roomCode);
  localStorage.setItem('cc_student_name', name);

  socket.emit('student:join', {
    roomCode,
    studentId: state.studentId,
    name,
    device
  }, (res) => {
    if (!res || !res.ok) return;
    state.joined = true;
    document.getElementById('join-overlay').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    document.getElementById('stu-name-label').textContent = state.name;
    document.getElementById('stu-room-pill').textContent = `수업 ${state.roomCode}`;

    applyStudentRoomState(res.state);
    renderCurrentDocument().then(() => {
      sendLivePreviewNow();
    });
  });
}

socket.on('connect', () => {
  if (state.joined) {
    socket.emit('student:join', {
      roomCode: state.roomCode,
      studentId: state.studentId,
      name: state.name,
      device: state.device
    }, (res) => {
      if (res && res.ok && res.state) {
        applyStudentRoomState(res.state);
        renderCurrentDocument();
      }
    });
  }
});

// ==================== SOCKET EVENTS ====================
socket.on('timer:sync', (t) => {
  state.remainingSec = t.remainingSec;
  state.isRunning = t.isRunning;
  state.isGlobalLocked = t.isGlobalLocked;
  state.isSessionEnded = t.isSessionEnded;
  if (state.isSessionEnded || state.isGlobalLocked || state.remainingSec <= 0) {
    if (state.isRunning) state.isOverrideUnlocked = false;
  }
  updateLockAndTimerUI();
});

socket.on('board:shareInkChanged', ({ shareTeacherInk }) => {
  state.shareTeacherInk = Boolean(shareTeacherInk);
  redrawTeacherInk();
});

socket.on('student:individualLock', ({ locked, overrideUnlock }) => {
  state.isIndividualLocked = Boolean(locked);
  state.isOverrideUnlocked = Boolean(overrideUnlock);
  updateLockAndTimerUI();
});

socket.on('student:individualLockAllCleared', () => {
  state.isIndividualLocked = false;
  state.isOverrideUnlocked = false;
  updateLockAndTimerUI();
});

socket.on('board:activated', ({ activeBoardId, activeBoardLabel, doc, shareTeacherInk, teacherStrokesByPage, sharedStudentOverlay }) => {
  state.activeBoardId = activeBoardId || 'default';
  state.activeBoardLabel = activeBoardLabel || doc.title;
  state.doc = doc;
  if (typeof shareTeacherInk === 'boolean') state.shareTeacherInk = shareTeacherInk;
  state.teacherStrokesByPage = teacherStrokesByPage || {};
  state.sharedStudentOverlay = sharedStudentOverlay || null;
  renderCurrentDocument().then(() => sendLivePreviewNow());
});

socket.on('doc:pageChanged', ({ boardId, currentPage, totalPages }) => {
  if (boardId && boardId !== state.activeBoardId) return;
  state.doc.currentPage = currentPage;
  state.doc.totalPages = totalPages;
  state.sharedStudentOverlay = null;
  renderCurrentDocument().then(() => sendLivePreviewNow());
});

socket.on('teacher:stroke', ({ boardId, page, stroke }) => {
  if (boardId && boardId !== state.activeBoardId) return;
  const key = String(page);
  if (!state.teacherStrokesByPage[key]) state.teacherStrokesByPage[key] = [];
  state.teacherStrokesByPage[key].push(stroke);
  if (key === String(state.doc.currentPage)) {
    redrawTeacherInk();
    schedulePreview();
  }
});

socket.on('teacher:strokesReplaced', ({ boardId, page, strokes }) => {
  if (boardId && boardId !== state.activeBoardId) return;
  state.teacherStrokesByPage[String(page)] = strokes;
  if (String(page) === String(state.doc.currentPage)) {
    redrawTeacherInk();
    schedulePreview();
  }
});

socket.on('board:sharedOverlay', (overlay) => {
  state.sharedStudentOverlay = overlay;
  renderSharedOverlay();
});

// ==================== LOCK ENFORCEMENT ====================
function isLocked() {
  if (state.isSessionEnded) return true;
  if (state.isIndividualLocked) return true;
  if (state.isOverrideUnlocked) return false;
  return state.isGlobalLocked || state.remainingSec <= 0;
}

// Ultra-reliable HTTP backup sync every 3s while locked so unlock is NEVER missed
setInterval(async () => {
  if (!state.joined || !isLocked()) return;
  try {
    const resp = await fetch(`/api/rooms/${encodeURIComponent(state.roomCode)}/status?studentId=${encodeURIComponent(state.studentId)}`, { cache: 'no-store' });
    if (!resp.ok) return;
    const d = await resp.json();
    state.remainingSec = d.remainingSec;
    state.isRunning = d.isRunning;
    state.isGlobalLocked = Boolean(d.isGlobalLocked);
    state.isSessionEnded = Boolean(d.isSessionEnded);
    state.isIndividualLocked = Boolean(d.isIndividualLocked);
    state.isOverrideUnlocked = Boolean(d.isOverrideUnlocked);
    updateLockAndTimerUI();
  } catch {}
}, 3000);

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function updateLockAndTimerUI() {
  document.getElementById('stu-timer').textContent = formatTime(state.remainingSec);
  const statusPill = document.getElementById('stu-status-pill');
  const lockScreen = document.getElementById('lock-screen');
  const lockTitle = document.getElementById('lock-title');
  const lockDesc = document.getElementById('lock-desc');

  if (state.joined && isLocked()) {
    lockScreen.classList.remove('hidden');
    statusPill.textContent = '화면 잠김';
    statusPill.className = 'pill pill-danger';
    if (state.isSessionEnded) {
      lockTitle.textContent = '선생님이 수업을 종료했습니다';
      lockDesc.innerHTML = '화면 입력이 차단되었습니다.<br />교사 전용 PIN으로만 해제할 수 있습니다.';
    } else if (state.isIndividualLocked) {
      lockTitle.textContent = '선생님이 내 기기를 개별 잠갔습니다';
      lockDesc.innerHTML = '터치, 터치펜, 키보드 입력이 차단되었습니다.';
    } else if (state.isGlobalLocked) {
      lockTitle.textContent = '선생님이 전체 화면을 잠갔습니다';
      lockDesc.innerHTML = '선생님 설명에 집중해 주세요.<br />해제될 때까지 터치·키보드 입력이 차단됩니다.';
    } else {
      lockTitle.textContent = '사용 시간이 종료되어 화면이 잠겼습니다';
      lockDesc.innerHTML = '터치, 터치펜, 키보드 입력이 모두 차단되었습니다.<br />선생님이 시간을 추가(+5초~+1분)하면 바로 열립니다.';
    }
  } else {
    lockScreen.classList.add('hidden');
    statusPill.textContent = state.isRunning ? '사용 중' : '대기 중';
    statusPill.className = state.isRunning ? 'pill pill-success' : 'pill pill-warning';
  }
}

let blockMsgTimer = null;
function showBlockedFeedback() {
  const el = document.getElementById('blocked-msg');
  el.textContent = '입력이 차단되어 있습니다 (터치 · 터치펜 · 키보드 잠금)';
  if (blockMsgTimer) clearTimeout(blockMsgTimer);
  blockMsgTimer = setTimeout(() => { el.textContent = ''; }, 1600);
}

['keydown', 'keyup', 'keypress'].forEach((evt) => {
  window.addEventListener(evt, (e) => {
    if (state.joined && isLocked()) {
      e.preventDefault();
      e.stopPropagation();
      showBlockedFeedback();
    }
  }, true);
});

window.addEventListener('contextmenu', (e) => {
  if (state.joined && isLocked()) {
    e.preventDefault();
    showBlockedFeedback();
  }
}, true);

document.getElementById('lock-screen').addEventListener('pointerdown', (e) => {
  if (e.target.id !== 'btn-teacher-pin-unlock') {
    e.preventDefault();
    showBlockedFeedback();
  }
});

document.getElementById('btn-teacher-pin-unlock').addEventListener('click', () => {
  const pin = prompt('교사 전용 잠금 해제 PIN을 입력하세요:');
  if (pin === null) return;
  socket.emit('student:unlockWithPin', { pin }, (res) => {
    if (!res || !res.ok) alert((res && res.error) || 'PIN이 올바르지 않습니다.');
  });
});

// ==================== DOCUMENT & LAYER RENDERING ====================
function syncOverlayCanvasDimensions(w, h) {
  [sharedCanvas, teacherInkCanvas, studentInkCanvas].forEach((c) => {
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
  });
  zoomCtrl.setDocumentSize(w, h);
}

async function renderCurrentDocument() {
  const { kind, url, currentPage, totalPages, title } = state.doc;
  document.getElementById('stu-doc-title').textContent = `수업 자료: ${title} (${currentPage} / ${totalPages} 쪽)`;
  try {
    let info;
    if (kind === 'pdf' && url) {
      info = await renderPdfPageToCanvas(url, currentPage, bgCanvas);
      state.doc.totalPages = info.numPages;
      document.getElementById('stu-doc-title').textContent = `수업 자료: ${title} (${currentPage} / ${info.numPages} 쪽)`;
    } else if (kind === 'image' && url) {
      info = await renderImageToCanvas(url, bgCanvas);
    } else {
      info = renderBlankBoardToCanvas(bgCanvas);
    }
    syncOverlayCanvasDimensions(info.width, info.height);
  } catch (err) {
    console.error('Student doc render error:', err);
    const info = renderBlankBoardToCanvas(bgCanvas);
    syncOverlayCanvasDimensions(info.width, info.height);
  }
  renderSharedOverlay();
  redrawTeacherInk();
  redrawStudentInk();
}

function isViewingSharedScreen() {
  return Boolean(state.sharedStudentOverlay && state.sharedStudentOverlay.imageData);
}

function renderSharedOverlay() {
  const sCtx = sharedCanvas.getContext('2d');
  sCtx.clearRect(0, 0, sharedCanvas.width, sharedCanvas.height);
  const banner = document.getElementById('student-shared-banner');
  const textEl = document.getElementById('student-shared-text');

  if (!isViewingSharedScreen()) {
    if (banner) banner.classList.add('hidden');
    // Restore viewer's own handwriting layer untouched!
    studentInkCanvas.style.visibility = 'visible';
    return;
  }

  // While viewing shared student screen, hide viewer's own ink so strokes never overlap
  studentInkCanvas.style.visibility = 'hidden';
  if (banner && textEl) {
    textEl.textContent = `📢 ${state.sharedStudentOverlay.studentName} 학생의 공유 화면을 보고 있습니다`;
    banner.classList.remove('hidden');
  }

  const img = new Image();
  img.onload = () => {
    sCtx.clearRect(0, 0, sharedCanvas.width, sharedCanvas.height);
    sCtx.drawImage(img, 0, 0, sharedCanvas.width, sharedCanvas.height);
  };
  img.src = state.sharedStudentOverlay.imageData;
}

function redrawTeacherInk() {
  teacherInkCtx.clearRect(0, 0, teacherInkCanvas.width, teacherInkCanvas.height);
  // Only show teacher annotations when teacher explicitly enables shareTeacherInk
  if (!state.shareTeacherInk) return;
  if (!document.getElementById('toggle-teacher-ink').checked) return;
  const strokes = state.teacherStrokesByPage[String(state.doc.currentPage)] || [];
  for (const s of strokes) drawNormalizedStroke(teacherInkCtx, teacherInkCanvas, s);
}

document.getElementById('toggle-teacher-ink').addEventListener('change', () => {
  redrawTeacherInk();
  schedulePreview();
});

// ==================== STUDENT TOUCH-PEN DRAWING ====================
const stuSizeSlider = document.getElementById('stu-pen-width');
const stuSizeLabel = document.getElementById('stu-size-label');
const stuSizeValue = document.getElementById('stu-size-value');

function syncStudentSizeSliderUI() {
  const isEraser = tool === 'eraser' || tool === 'stroke-eraser';
  if (isEraser) {
    stuSizeLabel.textContent = tool === 'stroke-eraser' ? '지우개 범위' : '지우개 크기';
    stuSizeSlider.min = '10';
    stuSizeSlider.max = '70';
    stuSizeSlider.value = String(eraserWidth);
    stuSizeValue.textContent = String(eraserWidth);
  } else {
    stuSizeLabel.textContent = '펜 굵기';
    stuSizeSlider.min = '2';
    stuSizeSlider.max = '14';
    stuSizeSlider.value = String(penWidth);
    stuSizeValue.textContent = String(penWidth);
  }
}

stuSizeSlider.addEventListener('input', () => {
  const val = Number(stuSizeSlider.value);
  if (tool === 'eraser' || tool === 'stroke-eraser') eraserWidth = val;
  else penWidth = val;
  stuSizeValue.textContent = String(val);
});

function getStudentPageKey() {
  return `${state.activeBoardId}::${state.doc.currentPage}`;
}
function getStudentStrokes() {
  const key = getStudentPageKey();
  if (!state.studentStrokesByPage[key]) state.studentStrokesByPage[key] = [];
  return state.studentStrokesByPage[key];
}

function redrawStudentInk() {
  studentInkCtx.clearRect(0, 0, studentInkCanvas.width, studentInkCanvas.height);
  for (const s of getStudentStrokes()) drawNormalizedStroke(studentInkCtx, studentInkCanvas, s);
  if (currentStroke) drawNormalizedStroke(studentInkCtx, studentInkCanvas, currentStroke);
}

document.getElementById('student-tools').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tool]');
  if (!btn) return;
  tool = btn.dataset.tool;
  if (btn.dataset.color) color = btn.dataset.color;
  const isPan = tool === 'pan';
  zoomCtrl.setPanMode(isPan);
  studentInkCanvas.classList.toggle('pan-mode', isPan);

  document.querySelectorAll('#student-tools .swatch, #student-tools button').forEach((el) => {
    el.classList.remove('active', 'btn-primary');
  });
  if (btn.classList.contains('swatch')) btn.classList.add('active');
  else btn.classList.add('btn-primary');
  syncStudentSizeSliderUI();
});

document.getElementById('btn-stu-undo').addEventListener('click', () => {
  if (isLocked() || isViewingSharedScreen()) return;
  const arr = getStudentStrokes();
  if (arr.length) { arr.pop(); redrawStudentInk(); schedulePreview(); }
});
document.getElementById('btn-stu-clear').addEventListener('click', () => {
  if (isLocked() || isViewingSharedScreen()) return;
  state.studentStrokesByPage[getStudentPageKey()] = [];
  redrawStudentInk();
  schedulePreview();
});

function getNormalizedPos(e) {
  const rect = studentInkCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) / rect.width,
    y: (e.clientY - rect.top) / rect.height
  };
}

studentInkCanvas.addEventListener('pointerdown', (e) => {
  if (isLocked() || tool === 'pan' || isViewingSharedScreen()) return;
  studentInkCanvas.setPointerCapture(e.pointerId);
  drawing = true;
  const pos = getNormalizedPos(e);

  if (tool === 'stroke-eraser') {
    if (eraseStrokesAtPoint(getStudentStrokes(), studentInkCanvas, pos.x, pos.y, eraserWidth * 0.55)) {
      redrawStudentInk();
      schedulePreview();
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
  redrawStudentInk();
});

studentInkCanvas.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  if (isLocked() || isViewingSharedScreen()) { drawing = false; currentStroke = null; return; }
  const pos = getNormalizedPos(e);
  if (tool === 'stroke-eraser') {
    if (eraseStrokesAtPoint(getStudentStrokes(), studentInkCanvas, pos.x, pos.y, eraserWidth * 0.55)) {
      redrawStudentInk();
      schedulePreview();
    }
    return;
  }
  if (!currentStroke) return;
  currentStroke.points.push(pos);
  redrawStudentInk();
});

function finishStudentStroke() {
  if (!drawing) return;
  drawing = false;
  if (tool === 'stroke-eraser') return;
  if (!currentStroke) return;
  getStudentStrokes().push(currentStroke);
  currentStroke = null;
  redrawStudentInk();
  schedulePreview();
}
studentInkCanvas.addEventListener('pointerup', finishStudentStroke);
studentInkCanvas.addEventListener('pointercancel', finishStudentStroke);

// ==================== LIVE MONITORING STREAM & SUBMISSION ====================
function buildCompositeDataUrl(targetMaxWidth = 640, mime = 'image/jpeg', quality = 0.72) {
  const scale = Math.min(1, targetMaxWidth / (bgCanvas.width || 1600));
  const w = Math.max(1, Math.round(bgCanvas.width * scale));
  const h = Math.max(1, Math.round(bgCanvas.height * scale));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bgCanvas, 0, 0, w, h);
  ctx.drawImage(teacherInkCanvas, 0, 0, w, h);
  ctx.drawImage(studentInkCanvas, 0, 0, w, h);
  return out.toDataURL(mime, quality);
}

function sendLivePreviewNow() {
  if (!state.joined) return;
  const imageData = buildCompositeDataUrl(640, 'image/jpeg', 0.7);
  const inkOnlyData = studentInkCanvas.toDataURL('image/png');
  socket.emit('student:livePreview', { imageData, inkOnlyData });
}

function schedulePreview() {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(sendLivePreviewNow, 450);
}

setInterval(() => {
  if (state.joined) sendLivePreviewNow();
}, 5000);

document.getElementById('btn-submit-work').addEventListener('click', () => {
  if (isLocked()) return;
  if (!getStudentStrokes().length) {
    alert('먼저 수업 자료 위에 터치펜으로 필기를 작성해 주세요.');
    return;
  }
  const imageData = buildCompositeDataUrl(1400, 'image/png', 0.92);
  const inkOnlyData = studentInkCanvas.toDataURL('image/png');
  socket.emit('student:submitWork', {
    page: state.doc.currentPage,
    imageData,
    inkOnlyData
  }, (res) => {
    const toast = document.getElementById('submit-toast');
    if (res && res.ok) {
      toast.textContent = '선생님께 현재 쪽 필기 답안을 제출했습니다!';
      setTimeout(() => { toast.textContent = ''; }, 2500);
    } else {
      alert((res && res.error) || '제출에 실패했습니다.');
    }
  });
});
