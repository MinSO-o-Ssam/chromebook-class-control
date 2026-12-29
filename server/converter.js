const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const OFFICE_EXTS = new Set(['.ppt', '.pptx', '.hwp', '.hwpx', '.doc', '.docx', '.odp', '.odt']);

function runSofficeConvert(inputPath, outDir) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless',
      '--nologo',
      '--nodefault',
      '--nofirststartwizard',
      '--convert-to',
      'pdf',
      '--outdir',
      outDir,
      inputPath
    ];
    execFile('soffice', args, { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(stderr || err.message || 'LibreOffice conversion failed'));
      }
      const base = path.basename(inputPath, path.extname(inputPath));
      const expectedPdf = path.join(outDir, `${base}.pdf`);
      if (!fs.existsSync(expectedPdf)) {
        return reject(new Error('Converted PDF file was not produced.'));
      }
      resolve(expectedPdf);
    });
  });
}

async function processUploadedDocument(file, uploadsDir, convertedDir) {
  const ext = path.extname(file.originalname || file.filename).toLowerCase();
  const safeOriginalName = Buffer.from(file.originalname, 'latin1').toString('utf8');

  if (ext === '.pdf') {
    return {
      kind: 'pdf',
      title: safeOriginalName,
      url: `/files/uploads/${encodeURIComponent(file.filename)}`
    };
  }

  if (IMAGE_EXTS.has(ext)) {
    return {
      kind: 'image',
      title: safeOriginalName,
      url: `/files/uploads/${encodeURIComponent(file.filename)}`
    };
  }

  if (OFFICE_EXTS.has(ext)) {
    const pdfFullPath = await runSofficeConvert(file.path, convertedDir);
    const pdfFilename = path.basename(pdfFullPath);
    return {
      kind: 'pdf',
      title: safeOriginalName,
      url: `/files/converted/${encodeURIComponent(pdfFilename)}`
    };
  }

  throw new Error(`지원하지 않는 파일 형식입니다: ${ext} (PDF, PPT, PPTX, HWP, HWPX, 이미지 지원)`);
}

module.exports = { processUploadedDocument };
