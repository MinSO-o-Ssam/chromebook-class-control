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

/**
 * Keeps both canvas width and height <= 1500px so iPad Safari and low-RAM/ARM Chromebooks
 * never hit GPU texture size (2048px) or canvas memory limits that cause blank/cropped pages.
 */
export async function renderPdfPageToCanvas(url, pageNum, canvas) {
  const doc = await loadPdfDocument(url);
  const safePage = Math.max(1, Math.min(doc.numPages, Number(pageNum || 1)));
  const page = await doc.getPage(safePage);

  const baseViewport = page.getViewport({ scale: 1 });
  const maxDim = 1500;
  const scale = Math.min(maxDim / baseViewport.width, maxDim / baseViewport.height);
  const viewport = page.getViewport({ scale });

  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  return {
    numPages: doc.numPages,
    width: canvas.width,
    height: canvas.height
  };
}

export function renderImageToCanvas(url, canvas) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const natW = img.naturalWidth || 1280;
      const natH = img.naturalHeight || 720;
      const maxDim = 1500;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      canvas.width = Math.max(1, Math.round(natW * scale));
      canvas.height = Math.max(1, Math.round(natH * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ numPages: 1, width: canvas.width, height: canvas.height });
    };
    img.onerror = reject;
    img.src = url;
  });
}

export function renderBlankBoardToCanvas(canvas) {
  canvas.width = 1440;
  canvas.height = 810;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#cbd5e1';
  for (let x = 28; x < canvas.width; x += 32) {
    for (let y = 28; y < canvas.height; y += 32) {
      ctx.fillRect(x, y, 2, 2);
    }
  }
  return { numPages: 1, width: canvas.width, height: canvas.height };
}
