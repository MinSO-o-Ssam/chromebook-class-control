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
 * Renders a PDF page at high resolution (2000px wide) matching the page's natural aspect ratio
 * so A4 portrait worksheets and landscape PPT slides both stay razor-sharp even at 250%~300% zoom.
 */
export async function renderPdfPageToCanvas(url, pageNum, canvas) {
  const doc = await loadPdfDocument(url);
  const safePage = Math.max(1, Math.min(doc.numPages, Number(pageNum || 1)));
  const page = await doc.getPage(safePage);

  const baseViewport = page.getViewport({ scale: 1 });
  const targetWidth = 2000;
  const scale = targetWidth / baseViewport.width;
  const viewport = page.getViewport({ scale });

  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);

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
      const targetWidth = Math.min(2000, Math.max(1280, img.naturalWidth || 1280));
      const aspect = (img.naturalHeight || 720) / (img.naturalWidth || 1280);
      canvas.width = targetWidth;
      canvas.height = Math.round(targetWidth * aspect);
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
  canvas.width = 1600;
  canvas.height = 900;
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
