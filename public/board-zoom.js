export function createZoomController({
  viewportEl,
  stageEl,
  zoomLabelEl,
  sectionEl,
  fullscreenBtnEl
}) {
  let zoom = 1.0;
  let docW = 1600;
  let docH = 900;
  let panMode = false;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panScrollL = 0;
  let panScrollT = 0;

  // Pinch-to-zoom state
  let pinchStartDist = 0;
  let pinchStartZoom = 1.0;

  function applyLayout(preserveCenter = false) {
    const prevW = stageEl.offsetWidth || 1;
    const prevH = stageEl.offsetHeight || 1;
    const centerRatioX = (viewportEl.scrollLeft + viewportEl.clientWidth / 2) / prevW;
    const centerRatioY = (viewportEl.scrollTop + viewportEl.clientHeight / 2) / prevH;

    const baseWidth = Math.max(280, viewportEl.clientWidth - 24);
    const stageW = Math.round(baseWidth * zoom);
    const stageH = Math.round(stageW * (docH / docW));

    stageEl.style.width = `${stageW}px`;
    stageEl.style.height = `${stageH}px`;

    if (zoomLabelEl) {
      zoomLabelEl.textContent = `${Math.round(zoom * 100)}%`;
    }

    if (preserveCenter && prevW > 1) {
      viewportEl.scrollLeft = Math.max(0, centerRatioX * stageW - viewportEl.clientWidth / 2);
      viewportEl.scrollTop = Math.max(0, centerRatioY * stageH - viewportEl.clientHeight / 2);
    }
  }

  function setZoom(next, preserveCenter = true) {
    zoom = Math.max(0.5, Math.min(3.5, Math.round(next * 100) / 100));
    applyLayout(preserveCenter);
  }

  function zoomBy(delta) {
    setZoom(zoom + delta, true);
  }

  function setDocumentSize(w, h) {
    docW = w || 1600;
    docH = h || 900;
    applyLayout(false);
  }

  function setPanMode(enabled) {
    panMode = Boolean(enabled);
  }

  function toggleFullscreen() {
    if (!sectionEl) return;
    const isFs = sectionEl.classList.toggle('board-section-fullscreen');
    if (fullscreenBtnEl) {
      fullscreenBtnEl.textContent = isFs ? '전체화면 닫기' : '전체화면';
    }
    requestAnimationFrame(() => applyLayout(false));
  }

  // Ctrl + Mouse Wheel zooms ONLY the lesson material, not the whole browser page
  viewportEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.15 : -0.15;
      zoomBy(step);
    }
  }, { passive: false });

  // Two-finger pinch-to-zoom on Chromebooks & tablets
  function touchDist(t1, t2) {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;
    return Math.hypot(dx, dy);
  }

  viewportEl.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      pinchStartDist = touchDist(e.touches[0], e.touches[1]);
      pinchStartZoom = zoom;
    }
  }, { passive: false });

  viewportEl.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = touchDist(e.touches[0], e.touches[1]);
      const ratio = dist / pinchStartDist;
      setZoom(pinchStartZoom * ratio, true);
    }
  }, { passive: false });

  viewportEl.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) pinchStartDist = 0;
  });

  // Mouse drag-to-pan when Hand (이동) mode is active
  viewportEl.addEventListener('pointerdown', (e) => {
    if (!panMode || e.pointerType === 'touch') return;
    isPanning = true;
    panStartX = e.clientX;
    panStartY = e.clientY;
    panScrollL = viewportEl.scrollLeft;
    panScrollT = viewportEl.scrollTop;
    viewportEl.setPointerCapture(e.pointerId);
  });

  viewportEl.addEventListener('pointermove', (e) => {
    if (!isPanning) return;
    viewportEl.scrollLeft = panScrollL - (e.clientX - panStartX);
    viewportEl.scrollTop = panScrollT - (e.clientY - panStartY);
  });

  function stopPan() { isPanning = false; }
  viewportEl.addEventListener('pointerup', stopPan);
  viewportEl.addEventListener('pointercancel', stopPan);

  window.addEventListener('resize', () => applyLayout(false));

  return {
    setZoom,
    zoomBy,
    resetZoom: () => setZoom(1.0, false),
    setDocumentSize,
    setPanMode,
    isPanMode: () => panMode,
    toggleFullscreen,
    getZoom: () => zoom,
    applyLayout
  };
}

/**
 * Draws a stroke stored in normalized 0..1 coordinates (also supports legacy pixel coords).
 */
export function drawNormalizedStroke(ctx, canvas, s) {
  if (!s || !s.points || !s.points.length) return;
  const cw = canvas.width;
  const ch = canvas.height;
  const isNormalized = s.normalized === true || (s.points[0].x <= 1.05 && s.points[0].y <= 1.05);
  const scaleW = isNormalized ? cw : 1;
  const scaleH = isNormalized ? ch : 1;
  const baseWidth = isNormalized ? Math.max(1, s.width * (cw / 1280)) : s.width;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.lineWidth = baseWidth * 4;
  } else if (s.tool === 'highlighter') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = s.color;
    ctx.lineWidth = baseWidth * 5;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = s.color;
    ctx.lineWidth = baseWidth;
  }

  ctx.beginPath();
  ctx.moveTo(s.points[0].x * scaleW, s.points[0].y * scaleH);
  if (s.points.length === 1) {
    ctx.lineTo(s.points[0].x * scaleW + 0.1, s.points[0].y * scaleH + 0.1);
  } else {
    for (let i = 1; i < s.points.length; i++) {
      ctx.lineTo(s.points[i].x * scaleW, s.points[i].y * scaleH);
    }
  }
  ctx.stroke();
  ctx.restore();
}
