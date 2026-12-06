/**
 * PDF Processing & Rendering Engine powered by vendored PDF.js (v4.9.155)
 * Supports:
 * - Page-by-page text extraction with layout awareness
 * - Cover thumbnail & lazy page thumbnail rendering
 * - High-DPI page rendering with Smart Auto-Crop Margins & 2-Page Spread splitting
 * - Precision bounding-box search highlights (exact & fuzzy) aligned through crop/spread transforms
 */

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { findMatchesInPage } from './search-engine.js';
import { fragmentSeparator } from './pdf-text-utils.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  '../vendor/pdfjs/pdf.worker.min.mjs',
  import.meta.url
).toString();

const CMAP_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.9.155/cmaps/';

export async function loadPdfDocument(arrayBuffer) {
  const dataCopy = new Uint8Array(arrayBuffer).slice();
  const loadingTask = pdfjsLib.getDocument({
    data: dataCopy,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    useSystemFonts: true,
  });
  return loadingTask.promise;
}

export function reconstructPageText(textContent) {
  const items = textContent.items || [];
  if (!items.length) return '';

  const lines = [];
  let currentLine = '';
  let lastY = null;
  let lastXEnd = null;
  let lastFontSize = 12;

  for (const item of items) {
    if (!('str' in item)) continue;
    const str = item.str;
    const tx = item.transform || [1, 0, 0, 1, 0, 0];
    const x = tx[4];
    const y = tx[5];
    const fontSize = Math.hypot(tx[0], tx[1]) || Math.hypot(tx[2], tx[3]) || lastFontSize || 12;
    const width = item.width || 0;

    if (lastY !== null) {
      const yDiff = Math.abs(y - lastY);
      const lineThreshold = Math.max(fontSize * 0.6, 4);

      if (yDiff > lineThreshold) {
        if (currentLine.trim()) lines.push(currentLine.trimEnd());
        if (yDiff > fontSize * 1.75) lines.push('');
        currentLine = str;
      } else {
        const gap = lastXEnd !== null ? x - lastXEnd : 0;
        currentLine += fragmentSeparator(currentLine, str, gap, fontSize) + str;
      }
    } else {
      currentLine = str;
    }

    if (item.hasEOL) {
      if (currentLine.trim()) lines.push(currentLine.trimEnd());
      currentLine = '';
      lastY = null;
      lastXEnd = null;
    } else {
      lastY = y;
      lastXEnd = x + width;
      lastFontSize = fontSize;
    }
  }

  if (currentLine.trim()) lines.push(currentLine.trimEnd());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function renderCoverThumbnail(pdfDoc, maxWidth = 300) {
  try {
    const page = await pdfDoc.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(maxWidth / baseViewport.width, 1.5);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    page.cleanup();
    return dataUrl;
  } catch (err) {
    console.warn('Could not render cover thumbnail:', err);
    return null;
  }
}

/**
 * Render a fast lightweight thumbnail of any PDF page onto a target canvas (for Thumbnails Grid).
 */
export async function renderPageThumbnail(pdfDoc, pageNum, canvas, maxWidth = 170) {
  const page = await pdfDoc.getPage(pageNum);
  const baseVp = page.getViewport({ scale: 1 });
  const scale = Math.min(maxWidth / baseVp.width, 0.65);
  const viewport = page.getViewport({ scale });

  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
}

function titleFromFilename(filename) {
  return filename
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function generateBookId(title) {
  const slug = (title || 'liber')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${slug || 'liber'}-${Date.now().toString(36)}-${rand}`;
}

export async function computePdfHash(arrayBuffer) {
  try {
    if (crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
      return Array.from(new Uint8Array(digest))
        .slice(0, 12)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fallback if insecure context (plain LAN HTTP)
  }
  // Fast deterministic fallback fingerprint (size + sampled bytes)
  const bytes = new Uint8Array(arrayBuffer);
  let hash = bytes.length;
  const step = Math.max(1, Math.floor(bytes.length / 256));
  for (let i = 0; i < bytes.length; i += step) {
    hash = ((hash << 5) - hash + bytes[i]) | 0;
  }
  return `fb-${bytes.length}-${(hash >>> 0).toString(16)}`;
}

function pickCleanSuggestedTitle(metaTitle, fileName) {
  const trimmed = (metaTitle || '').trim();
  const isJunkMeta =
    !trimmed ||
    trimmed.length < 2 ||
    /^(microsoft word|untitled|document|slide|powerpoint|scan|img[_ -]|camscanner|adobe|acrobat|print|page|pdf|layout|presentation|\d+[\d\s._-]*)$/i.test(
      trimmed
    ) ||
    /\.(pdf|docx?|pptx?|txt)$/i.test(trimmed);
  return isJunkMeta ? titleFromFilename(fileName) : trimmed;
}

/**
 * Fast preview inspection of a PDF file BEFORE indexing/saving:
 * Returns { arrayBuffer, fileHash, pageCount, suggestedTitle, suggestedAuthor, coverDataUrl }
 * so the uploader can confirm or customize the book's name immediately.
 */
export async function inspectPdfForNaming(file) {
  const arrayBuffer = await file.arrayBuffer();
  const fileHash = await computePdfHash(arrayBuffer);
  const pdfDoc = await loadPdfDocument(arrayBuffer);
  const pageCount = pdfDoc.numPages;

  let metaTitle = '';
  let metaAuthor = '';
  try {
    const meta = await pdfDoc.getMetadata();
    if (meta?.info?.Title && typeof meta.info.Title === 'string') metaTitle = meta.info.Title.trim();
    if (meta?.info?.Author && typeof meta.info.Author === 'string') metaAuthor = meta.info.Author.trim();
  } catch {
    // ignore
  }

  const coverDataUrl = await renderCoverThumbnail(pdfDoc);
  await pdfDoc.destroy();

  return {
    arrayBuffer,
    fileHash,
    pageCount,
    suggestedTitle: pickCleanSuggestedTitle(metaTitle, file.name),
    suggestedAuthor: metaAuthor || '',
    coverDataUrl,
  };
}

export async function processPdfFile(file, onProgress = () => {}, overrides = null) {
  onProgress({ stage: 'Duke lexuar skedarin PDF...', percent: 5 });
  const arrayBuffer = overrides?.arrayBuffer || (await file.arrayBuffer());
  const fileHash = overrides?.fileHash || (await computePdfHash(arrayBuffer));

  const pdfDoc = await loadPdfDocument(arrayBuffer);
  const pageCount = pdfDoc.numPages;

  let metaTitle = '';
  let metaAuthor = '';
  if (!overrides?.title) {
    try {
      const meta = await pdfDoc.getMetadata();
      if (meta?.info?.Title && typeof meta.info.Title === 'string') {
        metaTitle = meta.info.Title.trim();
      }
      if (meta?.info?.Author && typeof meta.info.Author === 'string') {
        metaAuthor = meta.info.Author.trim();
      }
    } catch {
      // ignore
    }
  }

  const title = (overrides?.title || '').trim() || pickCleanSuggestedTitle(metaTitle, file.name);
  const author =
    overrides && typeof overrides.author === 'string' ? overrides.author.trim() : metaAuthor || '';
  const tags = Array.isArray(overrides?.tags) ? overrides.tags : [];

  onProgress({ stage: 'Duke krijuar kopertinën...', percent: 12 });
  const coverDataUrl = overrides?.coverDataUrl || (await renderCoverThumbnail(pdfDoc));

  const pages = [];
  let totalChars = 0;

  for (let p = 1; p <= pageCount; p++) {
    const page = await pdfDoc.getPage(p);
    const textContent = await page.getTextContent();
    const text = reconstructPageText(textContent);
    totalChars += text.length;
    pages.push({ page: p, text });
    page.cleanup();

    if (p === 1 || p % 5 === 0 || p === pageCount) {
      const pct = 15 + Math.round((p / pageCount) * 80);
      onProgress({
        stage: `Duke indeksuar tekstin (${p}/${pageCount})...`,
        percent: pct,
        currentPage: p,
        totalPages: pageCount,
      });
    }
  }

  await pdfDoc.destroy();

  const id = generateBookId(title);
  const now = Date.now();

  const book = {
    id,
    title,
    author,
    fileName: file.name,
    fileHash,
    pageCount,
    fileSize: file.size,
    uploadedAt: now,
    updatedAt: now,
    lastReadPage: 1,
    status: 'to-read', // 'to-read' | 'reading' | 'finished'
    favorite: false,
    tags,
    bookmarks: [],
    highlights: [],
    flashcards: [],
    coverDataUrl,
    hasText: totalChars > 20,
    pdfPath: `library/pdfs/${id}.pdf`,
    textPath: `library/texts/${id}.json`,
    syncedToGithub: false,
  };

  onProgress({ stage: 'Gati!', percent: 100 });
  return { book, pages, arrayBuffer };
}

/**
 * Detect non-white content bounding box inside an offscreen canvas (Smart Auto-Crop).
 * Returns normalized fractional crop rect { leftFrac, topFrac, rightFrac, bottomFrac } within [0..1].
 */
function detectContentBounds(offscreenCanvas, regionX = 0, regionW = offscreenCanvas.width) {
  const w = offscreenCanvas.width;
  const h = offscreenCanvas.height;
  const ctx = offscreenCanvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(regionX, 0, regionW, h).data;

  const stride = 2;
  const threshold = 244; // pixels darker than RGB(244,244,244) count as ink/content
  let minX = regionW;
  let maxX = 0;
  let minY = h;
  let maxY = 0;
  let foundInk = false;

  for (let y = 0; y < h; y += stride) {
    const rowOffset = y * regionW * 4;
    for (let x = 0; x < regionW; x += stride) {
      const idx = rowOffset + x * 4;
      if (imgData[idx] < threshold || imgData[idx + 1] < threshold || imgData[idx + 2] < threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        foundInk = true;
      }
    }
  }

  if (!foundInk || maxX - minX < regionW * 0.12) {
    // Blank or nearly blank page -> don't over-crop
    return {
      x: regionX,
      y: 0,
      w: regionW,
      h,
    };
  }

  // Add subtle comfortable breathing margin (~2.5% width, ~2% height)
  const padX = Math.round(regionW * 0.025);
  const padY = Math.round(h * 0.022);

  const cx = Math.max(0, minX - padX);
  const shortContent = maxY - minY < h * 0.08;
  const cy = shortContent ? 0 : Math.max(0, minY - padY);
  const cx2 = Math.min(regionW, maxX + padX);
  const cy2 = shortContent ? h : Math.min(h, maxY + padY);

  return {
    x: regionX + cx,
    y: cy,
    w: Math.max(40, cx2 - cx),
    h: Math.max(40, cy2 - cy),
  };
}

/**
 * Render a PDF page onto `canvas` with HiDPI scaling, optional Smart Auto-Crop Margins,
 * and optional 2-Page Spread splitting ('full' | 'left' | 'right').
 *
 * Returns { page, viewport, textContent, cropTransform } where cropTransform maps
 * full-page CSS viewport coordinates to displayed canvas CSS coordinates for highlights.
 */
export async function renderPdfPage(pdfDoc, pageNum, canvas, options = {}) {
  // Support legacy numeric scale argument as well as options object
  const opts = typeof options === 'number' ? { scale: options } : options;
  const {
    scale = 1,
    targetWidth = null,
    autoCrop = false,
    spreadHalf = 'full', // 'full' | 'left' | 'right'
  } = opts;

  const page = await pdfDoc.getPage(pageNum);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  // Fast path: standard full-page render without auto-crop or spread splitting
  if (!autoCrop && spreadHalf === 'full') {
    const viewport = page.getViewport({ scale });
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    const textContent = await page.getTextContent();

    return {
      page,
      viewport,
      textContent,
      cropTransform: { offsetX: 0, offsetY: 0, scaleRatio: 1, displayWidth: viewport.width, displayHeight: viewport.height },
    };
  }

  // Advanced path: Auto-Crop and/or 2-Page Spread splitting
  // 1. Detect crop region on a quick low-res probe canvas if autoCrop is active
  const baseVp = page.getViewport({ scale: 1 });
  let cropXFrac = spreadHalf === 'right' ? 0.5 : 0;
  let cropWFrac = spreadHalf === 'full' ? 1 : 0.5;
  let cropYFrac = 0;
  let cropHFrac = 1;

  if (autoCrop) {
    const probeScale = Math.min(0.6, 480 / baseVp.width);
    const probeVp = page.getViewport({ scale: probeScale });
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = Math.max(1, Math.round(probeVp.width));
    probeCanvas.height = Math.max(1, Math.round(probeVp.height));
    const pCtx = probeCanvas.getContext('2d', { alpha: false });
    pCtx.fillStyle = '#ffffff';
    pCtx.fillRect(0, 0, probeCanvas.width, probeCanvas.height);
    await page.render({ canvasContext: pCtx, viewport: probeVp }).promise;

    const regX = Math.round(probeCanvas.width * cropXFrac);
    const regW = Math.max(1, Math.round(probeCanvas.width * cropWFrac));
    const bounds = detectContentBounds(probeCanvas, regX, regW);

    cropXFrac = bounds.x / probeCanvas.width;
    cropYFrac = bounds.y / probeCanvas.height;
    cropWFrac = bounds.w / probeCanvas.width;
    cropHFrac = bounds.h / probeCanvas.height;
  }

  // 2. Compute effective render scale so the cropped/split region fits targetWidth (or respects custom zoom)
  const effectiveScale = targetWidth
    ? Math.max(0.5, Math.min(3.5, targetWidth / (baseVp.width * cropWFrac)))
    : scale;

  const fullVp = page.getViewport({ scale: effectiveScale });
  const cropCssX = fullVp.width * cropXFrac;
  const cropCssY = fullVp.height * cropYFrac;
  const cropCssW = fullVp.width * cropWFrac;
  const cropCssH = fullVp.height * cropHFrac;

  canvas.width = Math.max(1, Math.floor(cropCssW * dpr));
  canvas.height = Math.max(1, Math.floor(cropCssH * dpr));
  canvas.style.width = `${Math.floor(cropCssW)}px`;
  canvas.style.height = `${Math.floor(cropCssH)}px`;

  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cropCssW, cropCssH);

  // Translate canvas context so PDF.js draws ONLY the cropped/split region crisp at full HiDPI!
  ctx.translate(-cropCssX, -cropCssY);
  await page.render({ canvasContext: ctx, viewport: fullVp }).promise;
  const textContent = await page.getTextContent();

  return {
    page,
    viewport: fullVp,
    textContent,
    effectiveScale,
    cropTransform: {
      offsetX: cropCssX,
      offsetY: cropCssY,
      scaleRatio: 1,
      displayWidth: cropCssW,
      displayHeight: cropCssH,
    },
  };
}

let _measureCtx = null;
function getMeasureCtx() {
  if (!_measureCtx) {
    const c = document.createElement('canvas');
    _measureCtx = c.getContext('2d');
  }
  return _measureCtx;
}

/**
 * Resolve matching CSS font family & vertical metrics from PDF.js textContent.styles.
 */
function resolvePdfFontMetrics(textContent, fontName, fontHeight) {
  const style = textContent?.styles?.[fontName] || {};
  const rawFamily = String(style.fontFamily || fontName || 'sans-serif');
  const lower = rawFamily.toLowerCase();

  let family = 'sans-serif';
  if (lower.includes('mono') || lower.includes('courier') || lower.includes('consol')) {
    family = 'monospace';
  } else if (
    lower.includes('serif') && !lower.includes('sans') ||
    lower.includes('times') ||
    lower.includes('georgia') ||
    lower.includes('garamond') ||
    lower.includes('palatino') ||
    lower.includes('cambria')
  ) {
    family = 'Georgia, "Times New Roman", serif';
  } else if (lower.includes('helvetica') || lower.includes('arial') || lower.includes('sans')) {
    family = 'Helvetica, Arial, sans-serif';
  }

  const weight = /bold|black|heavy|semibold/i.test(rawFamily) ? '700 ' : '';
  const slant = /italic|oblique/i.test(rawFamily) ? 'italic ' : '';
  const cssFont = `${slant}${weight}${fontHeight}px ${family}`;

  const rawAscent = typeof style.ascent === 'number' ? style.ascent : 0.85;
  const rawDescent = typeof style.descent === 'number' ? style.descent : -0.2;
  const ascent = Math.max(0.7, Math.min(1.02, rawAscent));
  const descent = Math.max(-0.34, Math.min(-0.08, rawDescent));

  return { family, cssFont, ascent, descent };
}

/**
 * Measure exact proportional horizontal offset and width of [startChar..endChar]
 * inside `str`, calibrated to PDF.js's exact rendered run width `totalWidth`.
 */
function measureExactCharRange(str, startChar, endChar, cssFont, totalWidth) {
  if (!str || totalWidth <= 0) return { xOffset: 0, width: 0 };
  const mCtx = getMeasureCtx();
  mCtx.font = cssFont;

  const fullW = mCtx.measureText(str).width;
  if (fullW <= 0) {
    const len = Math.max(str.length, 1);
    return {
      xOffset: (startChar / len) * totalWidth,
      width: ((endChar - startChar + 1) / len) * totalWidth,
    };
  }

  const prefixW = startChar > 0 ? mCtx.measureText(str.slice(0, startChar)).width : 0;
  const endW = endChar + 1 >= str.length ? fullW : mCtx.measureText(str.slice(0, endChar + 1)).width;
  const scaleRatio = totalWidth / fullW;

  return {
    xOffset: prefixW * scaleRatio,
    width: Math.max((endW - prefixW) * scaleRatio, 2),
  };
}

/**
 * Compute pixel-exact highlight rectangles aligned to the exact matched letters on the PDF canvas.
 * Uses the unified smart search engine (`findMatchesInPage`) so exact phrases, Albanian diacritics,
 * multi-word AND queries, -exclusions, fuzzy typos, and multi-line user highlights ALL highlight
 * the exact letters with font-calibrated proportional widths!
 */
export function computePdfHighlightRects(
  textContent,
  viewport,
  query,
  normalizeFn,
  { diacriticInsensitive = true, fuzzy = false, exactLiteral = false, cropTransform = null } = {}
) {
  if (!query || !query.trim() || !textContent?.items?.length) return [];

  const items = textContent.items.filter((it) => typeof it.str === 'string' && it.str.length > 0);
  if (!items.length) return [];

  // Build combined page text using the exact same visual-gap rules as reconstructPageText & renderPdfTextLayer
  let combinedRaw = '';
  const charMeta = [];
  let prevTop = null;
  let prevRight = null;
  let prevFontH = 12;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const str = item.str;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontH = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || prevFontH || 12;
    const left = tx[4];
    const top = tx[5];
    const runW = (item.width || 0) * viewport.scale;

    if (prevTop !== null && combinedRaw.length > 0) {
      const yDiff = Math.abs(top - prevTop);
      const xGap = prevRight !== null ? left - prevRight : 0;
      const endsSpace = /\s$/.test(combinedRaw);
      const startsSpace = /^\s/.test(str);

      if (yDiff > fontH * 0.55) {
        if (!endsSpace && !startsSpace) {
          combinedRaw += '\n';
          charMeta.push(null);
        }
      } else if (xGap > fontH * 0.16 && !endsSpace && !startsSpace) {
        combinedRaw += ' ';
        charMeta.push(null);
      }
    }

    for (let c = 0; c < str.length; c++) {
      combinedRaw += str[c];
      charMeta.push({ itemIdx: i, charIdx: c, itemLen: str.length });
    }

    prevTop = top;
    prevRight = left + runW;
    prevFontH = fontH;
  }

  // Locate exact [start, end] ranges
  let foundRanges = [];
  if (exactLiteral) {
    // Used for saved user colored highlights (supports long multi-line & kerning-split sentences!)
    const { normalized: normQ } = normalizeFn(query.trim());
    const { normalized, map } = normalizeFn(combinedRaw);
    if (normQ) {
      let pos = 0;
      while (pos <= normalized.length - normQ.length) {
        const found = normalized.indexOf(normQ, pos);
        if (found === -1) break;
        foundRanges.push([map[found], map[found + normQ.length - 1]]);
        pos = found + Math.max(normQ.length, 1);
      }

      // Fallback 1: Space/punctuation-resilient compact matching (handles InDesign/Word kerning splits,
      // soft hyphens across line wraps, and differing whitespace in long multi-line sentences!)
      if (foundRanges.length === 0) {
        let compactPage = '';
        const compactMap = [];
        for (let k = 0; k < normalized.length; k++) {
          const ch = normalized[k];
          if (/\s|\u00ad|-/.test(ch)) continue;
          compactPage += ch;
          compactMap.push(map[k]);
        }
        const compactQ = normQ.replace(/[\s\u00ad-]+/g, '');
        if (compactQ.length >= 2) {
          let cPos = 0;
          while (cPos <= compactPage.length - compactQ.length) {
            const cFound = compactPage.indexOf(compactQ, cPos);
            if (cFound === -1) break;
            foundRanges.push([compactMap[cFound], compactMap[cFound + compactQ.length - 1]]);
            cPos = cFound + Math.max(compactQ.length, 1);
          }

          // Fallback 2: Anchor start + end matching for very long passages with interleaved headers/footnotes
          if (foundRanges.length === 0 && compactQ.length >= 16) {
            const anchorLen = Math.min(18, Math.floor(compactQ.length / 3));
            const head = compactQ.slice(0, anchorLen);
            const tail = compactQ.slice(-anchorLen);
            const hIdx = compactPage.indexOf(head);
            if (hIdx !== -1) {
              const tIdx = compactPage.indexOf(tail, hIdx);
              if (tIdx !== -1 && tIdx - hIdx <= compactQ.length * 1.45) {
                foundRanges.push([compactMap[hIdx], compactMap[tIdx + tail.length - 1]]);
              }
            }
          }
        }
      }
    }
  } else {
    // Unified smart search matching ("phrases", AND words, -exclude, diacritics, fuzzy)
    const hits = findMatchesInPage(combinedRaw, query, { diacriticInsensitive, fuzzy });
    foundRanges = hits.map((h) => [h.start, h.end]);
  }

  if (!foundRanges.length) return [];

  const offX = cropTransform?.offsetX || 0;
  const offY = cropTransform?.offsetY || 0;
  const maxW = cropTransform?.displayWidth || viewport.width;
  const maxH = cropTransform?.displayHeight || viewport.height;

  const rawRects = [];
  foundRanges.forEach(([origStart, origEnd], matchIndex) => {
    const itemSpans = new Map();
    for (let k = origStart; k <= origEnd; k++) {
      const meta = charMeta[k];
      if (!meta) continue;
      if (!itemSpans.has(meta.itemIdx)) {
        itemSpans.set(meta.itemIdx, { startChar: meta.charIdx, endChar: meta.charIdx, len: meta.itemLen });
      } else {
        itemSpans.get(meta.itemIdx).endChar = meta.charIdx;
      }
    }

    for (const [itemIdx, span] of itemSpans.entries()) {
      const item = items[itemIdx];
      const str = item.str || '';
      const slice = str.slice(span.startChar, span.endChar + 1);
      // Skip whitespace-only spans so empty spaces are never colored!
      if (!/\S/.test(slice)) continue;

      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12;
      const angle = Math.atan2(tx[1], tx[0]);
      const totalWidth = (item.width || 0) * viewport.scale;
      const metrics = resolvePdfFontMetrics(textContent, item.fontName, fontHeight);

      // Tighten vertical bounds so highlight hugs actual letters cleanly without bleeding into inter-line space
      const tightAscent = Math.min(metrics.ascent, 0.85);
      const tightDescent = Math.max(metrics.descent, -0.19);
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      // Split on wide whitespace (tabs or 2+ spaces) & trim leading/trailing spaces
      const segRe = /\S+(?: \S+)*/g;
      let segMatch;
      while ((segMatch = segRe.exec(slice))) {
        const segStart = span.startChar + segMatch.index;
        const segEnd = segStart + segMatch[0].length - 1;
        const { xOffset, width: measuredW } = measureExactCharRange(
          str,
          segStart,
          segEnd,
          metrics.cssFont,
          totalWidth
        );
        if (measuredW < 1) continue;

        const baseLeft = tx[4] + cosA * xOffset - offX;
        const baseTop = tx[5] + sinA * xOffset - offY;

        const left = baseLeft;
        const top = baseTop - fontHeight * tightAscent;
        const width = measuredW;
        const height = fontHeight * (tightAscent - tightDescent);

        if (left + width < 0 || left > maxW || top + height < 0 || top > maxH) continue;

        rawRects.push({
          matchIndex,
          left,
          top,
          width,
          height,
          fontHeight,
          angle: Math.abs(angle) > 0.01 ? angle : 0,
        });
      }
    }
  });

  // Merge adjacent/overlapping fragments on the same line (eliminates vertical double-alpha seams
  // while NEVER bridging across wide empty spaces, margins, indents, or separate columns!)
  const rects = [];
  const byMatch = new Map();
  for (const r of rawRects) {
    if (!byMatch.has(r.matchIndex)) byMatch.set(r.matchIndex, []);
    byMatch.get(r.matchIndex).push(r);
  }
  for (const list of byMatch.values()) {
    list.sort((a, b) => {
      const tol = Math.min(a.height, b.height) * 0.45;
      if (Math.abs(a.top - b.top) > tol) return a.top - b.top;
      return a.left - b.left;
    });
    const merged = [];
    for (const r of list) {
      const prev = merged[merged.length - 1];
      const maxGap = Math.max(2, Math.min(prev?.fontHeight || r.fontHeight, r.fontHeight) * 0.48);
      const sameLine =
        prev &&
        !prev.angle &&
        !r.angle &&
        Math.abs(prev.top - r.top) <= Math.min(prev.height, r.height) * 0.42 &&
        r.left <= prev.left + prev.width + maxGap &&
        r.left >= prev.left - 2;
      if (sameLine) {
        const right = Math.max(prev.left + prev.width, r.left + r.width);
        const bot = Math.max(prev.top + prev.height, r.top + r.height);
        prev.top = Math.min(prev.top, r.top);
        prev.width = right - prev.left;
        prev.height = bot - prev.top;
      } else {
        merged.push({ ...r });
      }
    }
    rects.push(...merged);
  }

  return rects;
}

/**
 * Render a transparent, pixel-aligned selectable text layer directly over the PDF canvas
 * using matching PDF font family & metrics so drag-selection lands on the exact letters.
 */
export function renderPdfTextLayer(textContent, viewport, containerEl, cropTransform = null) {
  if (!containerEl) return;
  containerEl.innerHTML = '';
  if (!textContent?.items?.length || !viewport) return;

  const offX = cropTransform?.offsetX || 0;
  const offY = cropTransform?.offsetY || 0;
  const maxW = cropTransform?.displayWidth || viewport.width;
  const maxH = cropTransform?.displayHeight || viewport.height;

  containerEl.style.width = `${Math.floor(maxW)}px`;
  containerEl.style.height = `${Math.floor(maxH)}px`;

  const mCtx = getMeasureCtx();
  const frag = document.createDocumentFragment();
  let lastY = null;
  let lastRight = null;

  for (const [itemIndex, item] of textContent.items.entries()) {
    if (typeof item.str !== 'string' || !item.str.length) continue;

    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12;
    const angle = Math.atan2(tx[1], tx[0]);
    const metrics = resolvePdfFontMetrics(textContent, item.fontName, fontHeight);
    const left = tx[4] - offX;
    const top = tx[5] - fontHeight * metrics.ascent - offY;
    const targetWidth = (item.width || 0) * viewport.scale;

    if (left + Math.max(targetWidth, 12) < 0 || left > maxW || top + fontHeight * 1.4 < 0 || top > maxH) {
      continue;
    }

    if (lastY !== null && Math.abs(top - lastY) > fontHeight * 0.55) {
      frag.appendChild(document.createTextNode('\n'));
    } else if (lastY !== null && lastRight !== null && left - lastRight > fontHeight * 0.08) {
      frag.appendChild(document.createTextNode(' '));
    }
    lastY = top;
    lastRight = left + targetWidth;

    const span = document.createElement('span');
    span.className = 'pdf-text-span';
    span.dataset.pdfItemIndex = String(itemIndex);
    span.textContent = item.str;
    span.style.left = `${left.toFixed(2)}px`;
    span.style.top = `${top.toFixed(2)}px`;
    span.style.fontSize = `${fontHeight.toFixed(2)}px`;
    span.style.fontFamily = metrics.family;

    const transforms = [];
    if (Math.abs(angle) > 0.01) {
      transforms.push(`rotate(${angle.toFixed(4)}rad)`);
    }
    if (targetWidth > 2) {
      mCtx.font = metrics.cssFont;
      const measured = mCtx.measureText(item.str).width;
      if (measured > 0) {
        const scaleX = targetWidth / measured;
        transforms.push(`scaleX(${scaleX.toFixed(4)})`);
      }
    }
    if (transforms.length) {
      span.style.transform = transforms.join(' ');
    }

    frag.appendChild(span);
  }

  containerEl.appendChild(frag);
}

