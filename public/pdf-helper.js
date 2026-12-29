import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';

const pdfCache = new Map();

export async function loadPdfDocument(url) {
  if (pdfCache.has(url)) return pdfCache.get(url);
  const loadingTask = pdfjsLib.getDocument({
    url,
    cMapUrl: '/vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/'
  });
  const doc = await loadingTask.promise;
  pdfCache.set(url, doc);
  return doc;
}

export async function renderPdfPageToCanvas(url, pageNum, canvas) {
  const doc = await loadPdfDocument(url);
  const safePage = Math.max(1, Math.min(doc.numPages, Number(pageNum || 1)));
  const page = await doc.getPage(safePage);

  const ctx = canvas.getContext('2d');
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);

  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(cw / baseViewport.width, ch / baseViewport.height);
  const viewport = page.getViewport({ scale });

  const off = document.createElement('canvas');
  off.width = Math.ceil(viewport.width);
  off.height = Math.ceil(viewport.height);
  const offCtx = off.getContext('2d');
  offCtx.fillStyle = '#ffffff';
  offCtx.fillRect(0, 0, off.width, off.height);

  await page.render({ canvasContext: offCtx, viewport }).promise;

  const dx = Math.floor((cw - off.width) / 2);
  const dy = Math.floor((ch - off.height) / 2);
  ctx.drawImage(off, dx, dy);

  return doc.numPages;
}

export function renderImageToCanvas(url, canvas) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const ctx = canvas.getContext('2d');
      const cw = canvas.width;
      const ch = canvas.height;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      const scale = Math.min(cw / img.width, ch / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
      resolve(1);
    };
    img.onerror = reject;
    img.src = url;
  });
}

export function renderBlankBoardToCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#cbd5e1';
  for (let x = 24; x < w; x += 28) {
    for (let y = 24; y < h; y += 28) {
      ctx.fillRect(x, y, 2, 2);
    }
  }
}
