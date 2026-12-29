const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { Server } = require('socket.io');
const { processUploadedDocument } = require('./converter');

const PORT = process.env.PORT || 3000;
const DEFAULT_PIN = process.env.TEACHER_PIN || '1234';

const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const CONVERTED_DIR = path.join(ROOT_DIR, 'converted');
const PDFJS_DIR = path.join(ROOT_DIR, 'node_modules', 'pdfjs-dist');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(CONVERTED_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 15 * 1024 * 1024,
  cors: { origin: '*' }
});

app.use(express.json({ limit: '15mb' }));

// CORS headers for Chrome Extension status checks
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Teacher-Pin');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Static assets & bundled pdf.js (including Korean CID CMaps)
app.use(express.static(PUBLIC_DIR));
app.use('/vendor/pdfjs/build', express.static(path.join(PDFJS_DIR, 'build')));
app.use('/vendor/pdfjs/cmaps', express.static(path.join(PDFJS_DIR, 'cmaps')));
app.use('/vendor/pdfjs/standard_fonts', express.static(path.join(PDFJS_DIR, 'standard_fonts')));
app.use('/files/uploads', express.static(UPLOADS_DIR));
app.use('/files/converted', express.static(CONVERTED_DIR));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, unique);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }
});

// ==================== IN-MEMORY MULTI-BOARD CLASSROOM STATE ====================
const rooms = new Map();

function createBlankBoard(seq) {
  return {
    id: `board-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: `보드 ${seq}`,
    doc: {
      kind: 'blank', // 'blank' | 'pdf' | 'image'
      title: '빈 화이트보드',
      url: null,
      currentPage: 1,
      totalPages: 1
    },
    teacherStrokesByPage: {},
    sharedStudentOverlay: null
  };
}

function getOrCreateRoom(rawCode) {
  const code = String(rawCode || '4829').trim().toUpperCase().slice(0, 16) || '4829';
  if (!rooms.has(code)) {
    const firstBoard = createBlankBoard(1);
    rooms.set(code, {
      code,
      pin: DEFAULT_PIN,
      remainingSec: 60,
      isRunning: false,
      isGlobalLocked: false,
      isSessionEnded: false,
      shareTeacherInk: false,
      autoLaunchEnabled: false,
      boardSeq: 1,
      boards: [firstBoard],
      activeBoardId: firstBoard.id,
      students: new Map(),
      submissions: []
    });
  }
  return rooms.get(code);
}

function getActiveBoard(room) {
  let b = room.boards.find((x) => x.id === room.activeBoardId);
  if (!b) {
    if (!room.boards.length) {
      room.boardSeq += 1;
      room.boards.push(createBlankBoard(room.boardSeq));
    }
    b = room.boards[0];
    room.activeBoardId = b.id;
  }
  return b;
}

function hasAnyTeacherStrokes(board) {
  return Object.values(board.teacherStrokesByPage || {}).some((arr) => arr && arr.length > 0);
}

function serializeBoardsSummary(room) {
  return room.boards.map((b) => ({
    id: b.id,
    label: b.label,
    kind: b.doc.kind,
    title: b.doc.title,
    currentPage: b.doc.currentPage,
    totalPages: b.doc.totalPages
  }));
}

function serializeRoomForTeacher(room) {
  const active = getActiveBoard(room);
  return {
    code: room.code,
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded,
    shareTeacherInk: Boolean(room.shareTeacherInk),
    autoLaunchEnabled: Boolean(room.autoLaunchEnabled),
    activeBoardId: active.id,
    boards: serializeBoardsSummary(room),
    doc: active.doc,
    teacherStrokesByPage: active.teacherStrokesByPage,
    sharedStudentOverlay: active.sharedStudentOverlay,
    students: Array.from(room.students.values()),
    submissions: room.submissions
  };
}

function isStudentEffectivelyLocked(room, st) {
  if (room.isSessionEnded) return true;
  if (st && st.locked) return true;
  if (st && st.overrideUnlock) return false;
  return room.isGlobalLocked || room.remainingSec <= 0;
}

function serializeRoomForStudent(room, studentId) {
  const st = room.students.get(studentId);
  const active = getActiveBoard(room);
  return {
    code: room.code,
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded,
    shareTeacherInk: Boolean(room.shareTeacherInk),
    isIndividualLocked: st ? Boolean(st.locked) : false,
    isOverrideUnlocked: st ? Boolean(st.overrideUnlock) : false,
    activeBoardId: active.id,
    activeBoardLabel: active.label,
    doc: active.doc,
    teacherStrokesByPage: active.teacherStrokesByPage,
    sharedStudentOverlay: active.sharedStudentOverlay
  };
}

function broadcastBoardState(room) {
  const active = getActiveBoard(room);
  io.to(`room:${room.code}`).emit('board:activated', {
    activeBoardId: active.id,
    activeBoardLabel: active.label,
    boards: serializeBoardsSummary(room),
    doc: active.doc,
    shareTeacherInk: Boolean(room.shareTeacherInk),
    teacherStrokesByPage: active.teacherStrokesByPage,
    sharedStudentOverlay: active.sharedStudentOverlay
  });
}

function broadcastRoomTimer(room) {
  io.to(`room:${room.code}`).emit('timer:sync', {
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded
  });
}

function broadcastStudentsList(room) {
  io.to(`teacher:${room.code}`).emit('students:list', Array.from(room.students.values()));
}

// Authoritative 1-second server tick across all active rooms
setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.isRunning) continue;
    if (room.remainingSec > 0) {
      room.remainingSec -= 1;
      if (room.remainingSec === 0) {
        room.isRunning = false;
        for (const st of room.students.values()) st.overrideUnlock = false;
        broadcastStudentsList(room);
      }
      broadcastRoomTimer(room);
    }
  }
}, 1000);

// ==================== HTTP ROUTES ====================
app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/teacher', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'teacher.html')));
app.get('/student', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'student.html')));

app.get('/api/rooms/:roomCode/status', (req, res) => {
  const room = getOrCreateRoom(req.params.roomCode);
  const studentId = req.query.studentId;
  const st = studentId ? room.students.get(studentId) : null;
  const locked = isStudentEffectivelyLocked(room, st);
  res.json({
    roomCode: room.code,
    locked,
    autoLaunchEnabled: Boolean(room.autoLaunchEnabled),
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded,
    isIndividualLocked: st ? Boolean(st.locked) : false,
    isOverrideUnlocked: st ? Boolean(st.overrideUnlock) : false,
    reason: room.isSessionEnded
      ? '수업이 종료되었습니다.'
      : (st && st.locked)
        ? '선생님이 내 기기를 개별 잠갔습니다.'
        : room.isGlobalLocked
          ? '선생님이 전체 화면을 잠갔습니다.'
          : room.remainingSec <= 0
            ? '허용된 사용 시간이 종료되었습니다.'
            : ''
  });
});

app.post('/api/rooms/:roomCode/verify-pin', (req, res) => {
  const room = getOrCreateRoom(req.params.roomCode);
  const pin = String((req.body && req.body.pin) || '').trim();
  res.json({ ok: pin === room.pin });
});

// Upload PDF / PPT / PPTX / HWP / HWPX / Image -> preserves existing boards by opening in a new board if current board is in use
app.post('/api/rooms/:roomCode/upload', upload.single('file'), async (req, res) => {
  try {
    const room = getOrCreateRoom(req.params.roomCode);
    const pin = String(req.headers['x-teacher-pin'] || '').trim();
    if (pin !== room.pin) {
      return res.status(403).json({ error: '교사 PIN 인증에 실패했습니다.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: '파일이 첨부되지 않았습니다.' });
    }

    const processed = await processUploadedDocument(req.file, UPLOADS_DIR, CONVERTED_DIR);
    const active = getActiveBoard(room);
    const isCurrentEmptyBlank = active.doc.kind === 'blank' && !hasAnyTeacherStrokes(active);

    let targetBoard;
    if (isCurrentEmptyBlank) {
      targetBoard = active;
    } else {
      room.boardSeq += 1;
      targetBoard = createBlankBoard(room.boardSeq);
      room.boards.push(targetBoard);
      room.activeBoardId = targetBoard.id;
    }

    targetBoard.label = processed.title;
    targetBoard.doc = {
      kind: processed.kind,
      title: processed.title,
      url: processed.url,
      currentPage: 1,
      totalPages: 1
    };
    targetBoard.teacherStrokesByPage = {};
    targetBoard.sharedStudentOverlay = null;

    broadcastBoardState(room);
    res.json({
      ok: true,
      boardState: {
        activeBoardId: targetBoard.id,
        activeBoardLabel: targetBoard.label,
        boards: serializeBoardsSummary(room),
        doc: targetBoard.doc,
        teacherStrokesByPage: targetBoard.teacherStrokesByPage,
        sharedStudentOverlay: targetBoard.sharedStudentOverlay
      }
    });
  } catch (err) {
    console.error('[upload error]', err);
    res.status(400).json({ error: err.message || '파일 처리 중 오류가 발생했습니다.' });
  }
});

// ==================== SOCKET.IO REAL-TIME EVENTS ====================
io.on('connection', (socket) => {
  socket.on('teacher:join', ({ roomCode, pin }, ack) => {
    const room = getOrCreateRoom(roomCode);
    const enteredPin = String(pin || '').trim();
    if (enteredPin && enteredPin !== room.pin) {
      if (ack) ack({ ok: false, error: '교사 PIN이 일치하지 않습니다. (기본 PIN: 1234)' });
      return;
    }
    socket.data.role = 'teacher';
    socket.data.roomCode = room.code;
    socket.join(`room:${room.code}`);
    socket.join(`teacher:${room.code}`);
    if (ack) ack({ ok: true, state: serializeRoomForTeacher(room) });
  });

  function requireTeacher() {
    if (socket.data.role !== 'teacher' || !socket.data.roomCode) return null;
    return getOrCreateRoom(socket.data.roomCode);
  }

  // --- TIMER & LOCK CONTROLS ---
  socket.on('teacher:adjustTime', ({ deltaSec }) => {
    const room = requireTeacher();
    if (!room) return;
    room.remainingSec = Math.max(0, room.remainingSec + Number(deltaSec || 0));
    if (room.remainingSec > 0 && room.isSessionEnded) room.isSessionEnded = false;
    if (room.remainingSec === 0) {
      room.isRunning = false;
      for (const st of room.students.values()) st.overrideUnlock = false;
      broadcastStudentsList(room);
    }
    broadcastRoomTimer(room);
  });

  socket.on('teacher:toggleTimer', () => {
    const room = requireTeacher();
    if (!room) return;
    if (room.isSessionEnded) {
      room.isSessionEnded = false;
      room.isGlobalLocked = false;
      if (room.remainingSec <= 0) room.remainingSec = 30;
    }
    if (room.remainingSec <= 0) room.remainingSec = 10;
    room.isGlobalLocked = false;
    for (const st of room.students.values()) st.overrideUnlock = false;
    room.isRunning = !room.isRunning;
    broadcastStudentsList(room);
    broadcastRoomTimer(room);
  });

  socket.on('teacher:toggleGlobalLock', (ack) => {
    const room = requireTeacher();
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    if (room.isSessionEnded || room.isGlobalLocked || room.remainingSec <= 0) {
      room.isSessionEnded = false;
      room.isGlobalLocked = false;
      for (const st of room.students.values()) {
        st.locked = false;
        st.overrideUnlock = false;
      }
      if (room.remainingSec <= 0) room.remainingSec = 60;
      broadcastStudentsList(room);
      io.to(`room:${room.code}`).emit('student:individualLockAllCleared');
    } else {
      room.isGlobalLocked = true;
      room.isRunning = false;
      for (const st of room.students.values()) st.overrideUnlock = false;
      broadcastStudentsList(room);
    }
    broadcastRoomTimer(room);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('teacher:toggleStudentLock', ({ studentId }, ack) => {
    const room = requireTeacher();
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const st = room.students.get(studentId);
    if (!st) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const currentlyLocked = isStudentEffectivelyLocked(room, st);
    if (currentlyLocked) {
      // Unlock this student even if timer is 0 or global lock is active
      if (room.isSessionEnded) room.isSessionEnded = false;
      st.locked = false;
      st.overrideUnlock = true;
    } else {
      st.locked = true;
      st.overrideUnlock = false;
    }
    broadcastStudentsList(room);
    if (st.socketId) {
      io.to(st.socketId).emit('student:individualLock', {
        locked: st.locked,
        overrideUnlock: st.overrideUnlock
      });
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('teacher:endSession', ({ pin }, ack) => {
    const room = requireTeacher();
    if (!room) return;
    if (String(pin || '').trim() !== room.pin) {
      if (ack) ack({ ok: false, error: 'PIN이 올바르지 않습니다.' });
      return;
    }
    room.isRunning = false;
    room.isSessionEnded = true;
    room.isGlobalLocked = true;
    for (const st of room.students.values()) st.overrideUnlock = false;
    broadcastStudentsList(room);
    broadcastRoomTimer(room);
    if (ack) ack({ ok: true });
  });

  // --- MULTI-BOARD MANAGEMENT ---
  socket.on('teacher:createBoard', () => {
    const room = requireTeacher();
    if (!room) return;
    room.boardSeq += 1;
    const b = createBlankBoard(room.boardSeq);
    room.boards.push(b);
    room.activeBoardId = b.id;
    broadcastBoardState(room);
  });

  socket.on('teacher:switchBoard', ({ boardId }) => {
    const room = requireTeacher();
    if (!room) return;
    const found = room.boards.find((x) => x.id === boardId);
    if (!found) return;
    room.activeBoardId = found.id;
    broadcastBoardState(room);
  });

  socket.on('teacher:deleteBoard', ({ boardId }) => {
    const room = requireTeacher();
    if (!room || room.boards.length <= 1) return;
    const idx = room.boards.findIndex((x) => x.id === boardId);
    if (idx < 0) return;
    room.boards.splice(idx, 1);
    if (room.activeBoardId === boardId) {
      room.activeBoardId = room.boards[Math.max(0, idx - 1)].id;
    }
    broadcastBoardState(room);
  });

  // --- ACTIVE BOARD PAGE & WHITEBOARD CONTROLS ---
  socket.on('teacher:setPage', ({ page, totalPages }) => {
    const room = requireTeacher();
    if (!room) return;
    const active = getActiveBoard(room);
    if (totalPages) active.doc.totalPages = Math.max(1, Number(totalPages));
    active.doc.currentPage = Math.max(1, Math.min(active.doc.totalPages, Number(page || 1)));
    active.sharedStudentOverlay = null;
    io.to(`room:${room.code}`).emit('doc:pageChanged', {
      boardId: active.id,
      currentPage: active.doc.currentPage,
      totalPages: active.doc.totalPages,
      boards: serializeBoardsSummary(room)
    });
  });

  socket.on('teacher:stroke', ({ boardId, page, stroke }) => {
    const room = requireTeacher();
    if (!room) return;
    const board = (boardId && room.boards.find((x) => x.id === boardId)) || getActiveBoard(room);
    const p = String(page || board.doc.currentPage);
    if (!board.teacherStrokesByPage[p]) board.teacherStrokesByPage[p] = [];
    board.teacherStrokesByPage[p].push(stroke);
    socket.to(`room:${room.code}`).emit('teacher:stroke', { boardId: board.id, page: p, stroke });
  });

  socket.on('teacher:undoStroke', ({ page }) => {
    const room = requireTeacher();
    if (!room) return;
    const active = getActiveBoard(room);
    const p = String(page || active.doc.currentPage);
    if (active.teacherStrokesByPage[p] && active.teacherStrokesByPage[p].length > 0) {
      active.teacherStrokesByPage[p].pop();
    }
    io.to(`room:${room.code}`).emit('teacher:strokesReplaced', {
      boardId: active.id,
      page: p,
      strokes: active.teacherStrokesByPage[p] || []
    });
  });

  socket.on('teacher:clearStrokes', ({ page }) => {
    const room = requireTeacher();
    if (!room) return;
    const active = getActiveBoard(room);
    const p = String(page || active.doc.currentPage);
    active.teacherStrokesByPage[p] = [];
    io.to(`room:${room.code}`).emit('teacher:strokesReplaced', {
      boardId: active.id,
      page: p,
      strokes: []
    });
  });

  socket.on('teacher:replaceStrokes', ({ boardId, page, strokes }) => {
    const room = requireTeacher();
    if (!room) return;
    const board = (boardId && room.boards.find((x) => x.id === boardId)) || getActiveBoard(room);
    const p = String(page || board.doc.currentPage);
    board.teacherStrokesByPage[p] = Array.isArray(strokes) ? strokes : [];
    socket.to(`room:${room.code}`).emit('teacher:strokesReplaced', {
      boardId: board.id,
      page: p,
      strokes: board.teacherStrokesByPage[p]
    });
  });

  socket.on('teacher:setShareInk', ({ enabled }) => {
    const room = requireTeacher();
    if (!room) return;
    room.shareTeacherInk = Boolean(enabled);
    io.to(`room:${room.code}`).emit('board:shareInkChanged', {
      shareTeacherInk: room.shareTeacherInk
    });
  });

  socket.on('teacher:shareStudentOverlay', ({ studentName, page, imageData }) => {
    const room = requireTeacher();
    if (!room) return;
    const active = getActiveBoard(room);
    active.sharedStudentOverlay = imageData ? { studentName, page, imageData } : null;
    io.to(`room:${room.code}`).emit('board:sharedOverlay', active.sharedStudentOverlay);
  });

  // --- STUDENT JOIN & INTERACTIONS ---
  socket.on('student:join', ({ roomCode, studentId, name, device }, ack) => {
    const room = getOrCreateRoom(roomCode);
    const sid = String(studentId || socket.id);
    const prev = room.students.get(sid);
    const studentObj = {
      id: sid,
      socketId: socket.id,
      name: String(name || '학생').trim().slice(0, 30),
      device: String(device || 'Chromebook').slice(0, 24),
      locked: prev ? prev.locked : false,
      online: true,
      lastPreview: prev ? prev.lastPreview : null,
      lastInkOnly: prev ? prev.lastInkOnly : null,
      lastUpdated: Date.now()
    };
    room.students.set(sid, studentObj);
    socket.data.role = 'student';
    socket.data.roomCode = room.code;
    socket.data.studentId = sid;
    socket.join(`room:${room.code}`);

    broadcastStudentsList(room);
    if (ack) ack({ ok: true, studentId: sid, state: serializeRoomForStudent(room, sid) });
  });

  socket.on('student:livePreview', ({ imageData, inkOnlyData }) => {
    if (socket.data.role !== 'student') return;
    const room = getOrCreateRoom(socket.data.roomCode);
    const st = room.students.get(socket.data.studentId);
    if (!st) return;
    st.lastPreview = imageData;
    st.lastInkOnly = inkOnlyData || null;
    st.lastUpdated = Date.now();
    io.to(`teacher:${room.code}`).emit('student:previewUpdated', {
      studentId: st.id,
      imageData: st.lastPreview,
      inkOnlyData: st.lastInkOnly,
      lastUpdated: st.lastUpdated
    });
  });

  socket.on('student:submitWork', ({ page, imageData, inkOnlyData }, ack) => {
    if (socket.data.role !== 'student') return;
    const room = getOrCreateRoom(socket.data.roomCode);
    const st = room.students.get(socket.data.studentId);
    if (!st) return;
    const locked = room.isSessionEnded || room.isGlobalLocked || room.remainingSec <= 0 || st.locked;
    if (locked) {
      if (ack) ack({ ok: false, error: '화면이 잠겨 있어 제출할 수 없습니다.' });
      return;
    }
    const active = getActiveBoard(room);
    const sub = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      studentId: st.id,
      studentName: st.name,
      boardId: active.id,
      docTitle: active.doc.title,
      page: page || active.doc.currentPage,
      time: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
      imageData,
      inkOnlyData
    };
    room.submissions.unshift(sub);
    if (room.submissions.length > 60) room.submissions.pop();
    io.to(`teacher:${room.code}`).emit('submission:new', sub);
    if (ack) ack({ ok: true });
  });

  socket.on('student:unlockWithPin', ({ pin }, ack) => {
    if (socket.data.role !== 'student') return;
    const room = getOrCreateRoom(socket.data.roomCode);
    if (String(pin || '').trim() !== room.pin) {
      if (ack) ack({ ok: false, error: '교사 PIN이 올바르지 않습니다.' });
      return;
    }
    const st = room.students.get(socket.data.studentId);
    if (st) st.locked = false;
    room.isSessionEnded = false;
    room.isGlobalLocked = false;
    if (room.remainingSec <= 0) room.remainingSec = 30;
    broadcastStudentsList(room);
    broadcastRoomTimer(room);
    if (ack) ack({ ok: true });
  });

  socket.on('disconnect', () => {
    if (socket.data.role === 'student' && socket.data.roomCode && socket.data.studentId) {
      const room = rooms.get(socket.data.roomCode);
      if (!room) return;
      const st = room.students.get(socket.data.studentId);
      if (st && st.socketId === socket.id) {
        st.online = false;
        broadcastStudentsList(room);
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`Chromebook Class Control server running on http://localhost:${PORT}`);
});
