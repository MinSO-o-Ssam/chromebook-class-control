export function createZoomController({
  viewportEl,
  stageEl,
  zoomLabelEl,
  sectionEl,
  fullscreenBtnEl
}) {
  let zoom = 1.0;
  let fitMode = 'page'; // 'page' (entire page fits inside viewport, zero cutoff) | 'width'
  let docW = 1440;
  let docH = 810;
  let panMode = false;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panScrollL = 0;
  let panScrollT = 0;

  // Two-finger pinch & pan state
  let pinchStartDist = 0;
  let pinchStartZoom = 1.0;
  let pinchMidX = 0;
  let pinchMidY = 0;
  let pinchScrollL = 0;
  let pinchScrollT = 0;

  function computeBaseSize() {
    const availW = Math.max(260, viewportEl.clientWidth - 28);
    const availH = Math.max(240, viewportEl.clientHeight - 28);
    if (fitMode === 'width') {
      return { baseW: availW, baseH: availW * (docH / docW) };
    }
    // Fit entire page inside viewport so nothing is ever cut off
    const scale = Math.min(availW / docW, availH / docH);
    return { baseW: docW * scale, baseH: docH * scale };
  }

  function applyLayout(preserveCenter = false) {
    if (!viewportEl.clientWidth || !viewportEl.clientHeight) return;

    const prevW = stageEl.offsetWidth || 1;
    const prevH = stageEl.offsetHeight || 1;
    const centerRatioX = (viewportEl.scrollLeft + viewportEl.clientWidth / 2) / prevW;
    const centerRatioY = (viewportEl.scrollTop + viewportEl.clientHeight / 2) / prevH;

    const { baseW, baseH } = computeBaseSize();
    const stageW = Math.max(120, Math.round(baseW * zoom));
    const stageH = Math.max(120, Math.round(baseH * zoom));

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
    zoom = Math.max(0.5, Math.min(4.0, Math.round(next * 100) / 100));
    applyLayout(preserveCenter);
  }

  function zoomBy(delta) {
    setZoom(zoom + delta, true);
  }

  function fitPage() {
    fitMode = 'page';
    zoom = 1.0;
    applyLayout(false);
    viewportEl.scrollLeft = 0;
    viewportEl.scrollTop = 0;
  }

  function fitWidth() {
    fitMode = 'width';
    zoom = 1.0;
    applyLayout(false);
    viewportEl.scrollLeft = 0;
    viewportEl.scrollTop = 0;
  }

  function setDocumentSize(w, h) {
    docW = w || 1440;
    docH = h || 810;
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

  // Ctrl + Mouse Wheel zooms ONLY the lesson material
  viewportEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 0.2 : -0.2);
    }
  }, { passive: false });

  // Two-finger pinch-to-zoom + two-finger pan on Chromebooks & tablets
  function touchDist(t1, t2) {
    return Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
  }

  viewportEl.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      pinchStartDist = touchDist(e.touches[0], e.touches[1]);
      pinchStartZoom = zoom;
      pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      pinchScrollL = viewportEl.scrollLeft;
      pinchScrollT = viewportEl.scrollTop;
    }
  }, { passive: false });

  viewportEl.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = touchDist(e.touches[0], e.touches[1]);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      setZoom(pinchStartZoom * (dist / pinchStartDist), true);
      viewportEl.scrollLeft = Math.max(0, pinchScrollL - (midX - pinchMidX));
      viewportEl.scrollTop = Math.max(0, pinchScrollT - (midY - pinchMidY));
    }
  }, { passive: false });

  viewportEl.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) pinchStartDist = 0;
  });

  // Mouse drag-to-pan in Hand (이동) mode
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

  // Recalculate automatically whenever viewport becomes visible or resizes
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => applyLayout(false));
    ro.observe(viewportEl);
  }
  window.addEventListener('resize', () => applyLayout(false));

  return {
    setZoom,
    zoomBy,
    fitPage,
    fitWidth,
    resetZoom: fitPage,
    setDocumentSize,
    setPanMode,
    isPanMode: () => panMode,
    toggleFullscreen,
    getZoom: () => zoom,
    applyLayout
  };
}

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
    ctx.lineWidth = s.eraserSized ? baseWidth : baseWidth * 4;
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

function distToSegmentSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

/**
 * Removes any non-eraser stroke whose path passes within hitRadiusPx of (normX, normY).
 * Returns true if at least one stroke was removed.
 */
export function eraseStrokesAtPoint(strokes, canvas, normX, normY, hitRadiusPx = 18) {
  if (!strokes || !strokes.length) return false;
  const cw = canvas.width;
  const ch = canvas.height;
  const px = normX * cw;
  const py = normY * ch;
  const scaledRadius = hitRadiusPx * (cw / 1280);
  let removed = false;

  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i];
    if (!s || !s.points || !s.points.length) continue;
    const isNorm = s.normalized === true || (s.points[0].x <= 1.05 && s.points[0].y <= 1.05);
    const sw = isNorm ? cw : 1;
    const sh = isNorm ? ch : 1;
    const strokeHalf = ((s.width || 4) * (cw / 1280)) * 0.5;
    const threshSq = (scaledRadius + strokeHalf) * (scaledRadius + strokeHalf);

    let hit = false;
    if (s.points.length === 1) {
      const dx = px - s.points[0].x * sw;
      const dy = py - s.points[0].y * sh;
      if (dx * dx + dy * dy <= threshSq) hit = true;
    } else {
      for (let j = 1; j < s.points.length; j++) {
        const dSq = distToSegmentSq(
          px, py,
          s.points[j - 1].x * sw, s.points[j - 1].y * sh,
          s.points[j].x * sw, s.points[j].y * sh
        );
        if (dSq <= threshSq) { hit = true; break; }
      }
    }

    if (hit) {
      strokes.splice(i, 1);
      removed = true;
    }
  }
  return removed;
}
