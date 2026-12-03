// Reads a PDF (text layer first, OCR for scans) or photos of permit pages. All on this device.
import { letterCount, routeScore, pickRoutePages, normalizeText, cleanOcr, directionLineCount, findDirectionRuns } from "./parser.js";

const base = new URL("../", import.meta.url).href;
let pdfjs;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import("../vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  }
  return pdfjs;
}

let ocrWorker;
async function getOcr(progress) {
  if (!window.Tesseract) {
    await new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = base + "vendor/tesseract/tesseract.min.js";
      s.onload = res; s.onerror = () => rej(new Error("Couldn't load the text reader."));
      document.head.appendChild(s);
    });
  }
  if (!ocrWorker) {
    ocrWorker = await window.Tesseract.createWorker("eng", 1, {
      workerPath: base + "vendor/tesseract/worker.min.js",
      corePath: base + "vendor/tesseract",
      langPath: base + "vendor/tesseract/lang",
      gzip: true,
      cacheMethod: "none",
      logger: m => { if (m.status === "recognizing text") progress?.(Math.round(m.progress * 100)); }
    });
  }
  return ocrWorker;
}

async function ocrCanvas(canvas, label, onStatus) {
  onStatus(`${label}: loading the text reader (first time takes a bit)…`);
  const w = await getOcr(p => onStatus(`${label}: reading text ${p}%`));
  const { data } = await w.recognize(canvas);
  return normalizeText(cleanOcr(data.text || ""));
}

/** Line-aware text from pdf.js items. */
export function itemsToText(items) {
  let out = "";
  for (const it of items) {
    if (typeof it.str !== "string") continue;
    out += it.str;
    out += it.hasEOL ? "\n" : (it.str && !it.str.endsWith(" ") ? " " : "");
  }
  return normalizeText(out.replace(/[ \t]+\n/g, "\n"));
}

async function imageToCanvas(blob, maxSide = 2600) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

function finish(pages) {
  const letters = pages.reduce((n, p) => n + letterCount(p.text), 0);
  if (letters < 8) throw new Error("Couldn't read any text from that file. Try a clearer, flat, well-lit photo of the route page.");
  return { pages, routePageIndices: pickRoutePages(pages) };
}

/** files: File[]. One PDF, or one-or-more photos (each photo = one page). */
export async function extractFromFiles(files, onStatus = () => {}) {
  const pdf = files.find(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  if (pdf) {
    const lib = await loadPdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(await pdf.arrayBuffer()) }).promise;
    if (!doc.numPages) throw new Error("That PDF has no pages.");
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      onStatus(`Reading page ${i} of ${doc.numPages}…`);
      const page = await doc.getPage(i);
      let text = itemsToText((await page.getTextContent()).items);
      let usedOCR = false;
      if (letterCount(text) < 80) { // scanned page: no real text layer
        const vp = page.getViewport({ scale: 3 }); // scans are usually 200 dpi; 3x of 72 pt = 216 dpi
        const c = document.createElement("canvas");
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        await page.render({ canvasContext: c.getContext("2d"), viewport: vp, background: "#fff" }).promise;
        const ocr = await ocrCanvas(c, `Page ${i} of ${doc.numPages}`, onStatus);
        if (letterCount(ocr) > letterCount(text)) { text = ocr; usedOCR = true; }
      }
      pages.push({ index: i - 1, text, usedOCR, routeScore: routeScore(text), turnLines: directionLineCount(text) });
    }
    return finish(pages);
  }
  const pages = [];
  for (let i = 0; i < files.length; i++) {
    const label = files.length > 1 ? `Photo ${i + 1} of ${files.length}` : "Photo";
    onStatus(`${label}: preparing…`);
    const text = await ocrCanvas(await imageToCanvas(files[i]), label, onStatus);
    pages.push({ index: i, text, usedOCR: true, routeScore: routeScore(text), turnLines: directionLineCount(text) });
  }
  return finish(pages);
}

export function describeExtraction(pages, routeIdx) {
  const ocr = pages.some(p => p.usedOCR);
  const how = ocr ? "Read with on-device text recognition" : "Read from the PDF text";
  if (pages.length === 1) return how + ".";
  const runs = findDirectionRuns(pages);
  const dup = runs.length > 1 ? ` The same turn-by-turn list also appears on ${runs.filter(r => r !== runs[runs.length - 1]).map(r => "page" + (r.length > 1 ? "s " : " ") + r.map(i => i + 1).join("-")).join(" and ")}; tap a page number to switch.` : "";
  return `${how}. Used ${routeIdx.map(i => "page " + (i + 1)).join(", ")} of ${pages.length} as the route page${routeIdx.length === 1 ? "" : "s"}.${dup}`;
}
