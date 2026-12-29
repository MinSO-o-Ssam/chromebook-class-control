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
  maxHttpBufferSize: 15 * 1024 * 1024, // 15MB for high-res canvas snapshots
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

// Static assets & bundled pdf.js (including Korean CID CMaps!)
app.use(express.static(PUBLIC_DIR));
app.use('/vendor/pdfjs/build', express.static(path.join(PDFJS_DIR, 'build')));
app.use('/vendor/pdfjs/cmaps', express.static(path.join(PDFJS_DIR, 'cmaps')));
app.use('/vendor/pdfjs/standard_fonts', express.static(path.join(PDFJS_DIR, 'standard_fonts')));
app.use('/files/uploads', express.static(UPLOADS_DIR));
app.use('/files/converted', express.static(CONVERTED_DIR));

// Multer storage for uploaded lesson files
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
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB max
});

// ==================== IN-MEMORY CLASSROOM STATE ====================
const rooms = new Map();

function getOrCreateRoom(rawCode) {
  const code = String(rawCode || '4829').trim().toUpperCase().slice(0, 16) || '4829';
  if (!rooms.has(code)) {
    rooms.set(code, {
      code,
      pin: DEFAULT_PIN,
      remainingSec: 60,
      isRunning: false,
      isGlobalLocked: false,
      isSessionEnded: false,
      doc: {
        kind: 'blank', // 'blank' | 'pdf' | 'image'
        title: '빈 화이트보드',
        url: null,
        currentPage: 1,
        totalPages: 1
      },
      teacherStrokesByPage: {},
      sharedStudentOverlay: null, // { studentName, page, imageData }
      students: new Map(),        // studentId -> student state
      submissions: []             // recent handwritten submissions
    });
  }
  return rooms.get(code);
}

function serializeRoomForTeacher(room) {
  return {
    code: room.code,
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded,
    doc: room.doc,
    teacherStrokesByPage: room.teacherStrokesByPage,
    sharedStudentOverlay: room.sharedStudentOverlay,
    students: Array.from(room.students.values()),
    submissions: room.submissions
  };
}

function serializeRoomForStudent(room, studentId) {
  const st = room.students.get(studentId);
  return {
    code: room.code,
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isGlobalLocked: room.isGlobalLocked,
    isSessionEnded: room.isSessionEnded,
    isIndividualLocked: st ? Boolean(st.locked) : false,
    doc: room.doc,
    teacherStrokesByPage: room.teacherStrokesByPage,
    sharedStudentOverlay: room.sharedStudentOverlay
  };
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
      }
      broadcastRoomTimer(room);
    }
  }
}, 1000);

// ==================== HTTP ROUTES ====================
app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/teacher', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'teacher.html')));
app.get('/student', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'student.html')));

// Status endpoint polled by Chrome Extension to enforce browser-wide lock
app.get('/api/rooms/:roomCode/status', (req, res) => {
  const room = getOrCreateRoom(req.params.roomCode);
  const studentId = req.query.studentId;
  const st = studentId ? room.students.get(studentId) : null;
  const locked = room.isSessionEnded || room.isGlobalLocked || room.remainingSec <= 0 || Boolean(st && st.locked);
  res.json({
    roomCode: room.code,
    locked,
    remainingSec: room.remainingSec,
    isRunning: room.isRunning,
    isSessionEnded: room.isSessionEnded,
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

// Verify teacher PIN (used by Chrome Extension settings/unlock)
app.post('/api/rooms/:roomCode/verify-pin', (req, res) => {
  const room = getOrCreateRoom(req.params.roomCode);
  const pin = String((req.body && req.body.pin) || '').trim();
  res.json({ ok: pin === room.pin });
});

// Upload PDF / PPT / PPTX / HWP / HWPX / Image and broadcast to class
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
    room.doc = {
      kind: processed.kind,
      title: processed.title,
      url: processed.url,
      currentPage: 1,
      totalPages: 1
    };
    room.teacherStrokesByPage = {};
    room.sharedStudentOverlay = null;

    io.to(`room:${room.code}`).emit('doc:updated', {
      doc: room.doc,
      teacherStrokesByPage: room.teacherStrokesByPage,
      sharedStudentOverlay: null
    });

    res.json({ ok: true, doc: room.doc });
  } catch (err) {
    console.error('[upload error]', err);
    res.status(400).json({ error: err.message || '파일 처리 중 오류가 발생했습니다.' });
  }
});

// ==================== SOCKET.IO REAL-TIME EVENTS ====================
io.on('connection', (socket) => {
  // --- TEACHER JOIN ---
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

  // Helper to verify teacher socket
  function requireTeacher() {
    if (socket.data.role !== 'teacher' || !socket.data.roomCode) return null;
    return getOrCreateRoom(socket.data.roomCode);
  }

  // --- TEACHER TIMER & LOCK CONTROLS ---
  socket.on('teacher:adjustTime', ({ deltaSec }) => {
    const room = requireTeacher();
    if (!room) return;
    room.remainingSec = Math.max(0, room.remainingSec + Number(deltaSec || 0));
    if (room.remainingSec > 0 && room.isSessionEnded) room.isSessionEnded = false;
    if (room.remainingSec === 0) room.isRunning = false;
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
    room.isRunning = !room.isRunning;
    broadcastRoomTimer(room);
  });

  socket.on('teacher:toggleGlobalLock', () => {
    const room = requireTeacher();
    if (!room) return;
    if (room.isSessionEnded || room.isGlobalLocked || room.remainingSec <= 0) {
      room.isSessionEnded = false;
      room.isGlobalLocked = false;
      for (const st of room.students.values()) st.locked = false;
      if (room.remainingSec <= 0) room.remainingSec = 30;
      broadcastStudentsList(room);
      io.to(`room:${room.code}`).emit('student:individualLockAllCleared');
    } else {
      room.isGlobalLocked = true;
      room.isRunning = false;
    }
    broadcastRoomTimer(room);
  });

  socket.on('teacher:toggleStudentLock', ({ studentId }) => {
    const room = requireTeacher();
    if (!room) return;
    const st = room.students.get(studentId);
    if (!st) return;
    st.locked = !st.locked;
    broadcastStudentsList(room);
    if (st.socketId) {
      io.to(st.socketId).emit('student:individualLock', { locked: st.locked });
    }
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
    broadcastRoomTimer(room);
    if (ack) ack({ ok: true });
  });

  socket.on('teacher:changePin', ({ currentPin, newPin }, ack) => {
    const room = requireTeacher();
    if (!room) return;
    if (String(currentPin || '').trim() !== room.pin) {
      if (ack) ack({ ok: false, error: '현재 PIN이 일치하지 않습니다.' });
      return;
    }
    const clean = String(newPin || '').trim();
    if (clean.length < 4) {
      if (ack) ack({ ok: false, error: '새 PIN은 4자리 이상이어야 합니다.' });
      return;
    }
    room.pin = clean;
    if (ack) ack({ ok: true });
  });

  // --- TEACHER DOCUMENT & WHITEBOARD CONTROLS ---
  socket.on('teacher:setPage', ({ page, totalPages }) => {
    const room = requireTeacher();
    if (!room) return;
    if (totalPages) room.doc.totalPages = Math.max(1, Number(totalPages));
    room.doc.currentPage = Math.max(1, Math.min(room.doc.totalPages, Number(page || 1)));
    room.sharedStudentOverlay = null;
    io.to(`room:${room.code}`).emit('doc:pageChanged', {
      currentPage: room.doc.currentPage,
      totalPages: room.doc.totalPages
    });
  });

  socket.on('teacher:setBlankBoard', () => {
    const room = requireTeacher();
    if (!room) return;
    room.doc = { kind: 'blank', title: '빈 화이트보드', url: null, currentPage: 1, totalPages: 1 };
    room.teacherStrokesByPage = {};
    room.sharedStudentOverlay = null;
    io.to(`room:${room.code}`).emit('doc:updated', {
      doc: room.doc,
      teacherStrokesByPage: room.teacherStrokesByPage,
      sharedStudentOverlay: null
    });
  });

  socket.on('teacher:stroke', ({ page, stroke }) => {
    const room = requireTeacher();
    if (!room) return;
    const p = String(page || room.doc.currentPage);
    if (!room.teacherStrokesByPage[p]) room.teacherStrokesByPage[p] = [];
    room.teacherStrokesByPage[p].push(stroke);
    socket.to(`room:${room.code}`).emit('teacher:stroke', { page: p, stroke });
  });

  socket.on('teacher:undoStroke', ({ page }) => {
    const room = requireTeacher();
    if (!room) return;
    const p = String(page || room.doc.currentPage);
    if (room.teacherStrokesByPage[p] && room.teacherStrokesByPage[p].length > 0) {
      room.teacherStrokesByPage[p].pop();
    }
    io.to(`room:${room.code}`).emit('teacher:strokesReplaced', {
      page: p,
      strokes: room.teacherStrokesByPage[p] || []
    });
  });

  socket.on('teacher:clearStrokes', ({ page }) => {
    const room = requireTeacher();
    if (!room) return;
    const p = String(page || room.doc.currentPage);
    room.teacherStrokesByPage[p] = [];
    io.to(`room:${room.code}`).emit('teacher:strokesReplaced', { page: p, strokes: [] });
  });

  socket.on('teacher:shareStudentOverlay', ({ studentName, page, imageData }) => {
    const room = requireTeacher();
    if (!room) return;
    room.sharedStudentOverlay = imageData ? { studentName, page, imageData } : null;
    io.to(`room:${room.code}`).emit('board:sharedOverlay', room.sharedStudentOverlay);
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

  // Student live screen monitoring thumbnail update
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

  // Student formal handwritten submission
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
    const sub = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      studentId: st.id,
      studentName: st.name,
      docTitle: room.doc.title,
      page: page || room.doc.currentPage,
      time: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
      imageData,
      inkOnlyData
    };
    room.submissions.unshift(sub);
    if (room.submissions.length > 60) room.submissions.pop();
    io.to(`teacher:${room.code}`).emit('submission:new', sub);
    if (ack) ack({ ok: true });
  });

  // Student local teacher-PIN unlock (on student screen lock overlay)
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
