/**
 * Direct-on-PDF Whole-Page Visual Editor with Drag-to-Move & Universal Font Engine (100% Offline-Ready)
 *  - Whole-Page Instant Editing:
 *      Opens ALL paragraphs & standalone text elements on the current page at once in-place!
 *      Paragraphs flow naturally as multi-line editable blocks while headings, mixed-size lines,
 *      labels, table cells & footnotes remain clean standalone blocks.
 *      Untouched blocks stay 100% transparent over the original PDF canvas so originality is never disturbed.
 *  - Drag-to-Move Anything Inside the PDF (Mouse & Touch):
 *      1. Move ANY text block / paragraph / heading / added text smoothly via its drag handle or Move mode.
 *      2. Move ANY image / graphic / logo / diagram by dragging a selection box in Move mode (lifts a crisp
 *         full-DPR PNG cutout, clears original spot with exact sampled background color, and drops anywhere!).
 *  - Single-Letter / Partial-Selection Styling:
 *      Select even 1 single letter inside any block to change ONLY its size (A-/A+ or numeric input),
 *      color, or font while preserving the rest of the line/paragraph untouched.
 *  - Original-Preserving 3-Tier Universal Font Engine:
 *      1. Pixel-samples exact original background RGB, ink RGB, and printed ink height from #pdfCanvas.
 *      2. Dual width + ink-height calibration prevents substituted fonts from ever rendering oversized.
 *      3. Original PDF font -> PDF StandardFonts (full Albanian ë/Ë/ç/Ç) -> DejaVu Unicode TTF
 *         -> Automatic 3x HiDPI Canvas PNG fallback (Emoji/CJK) -> Custom + Font (.ttf/.otf) in IndexedDB.
 */

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { storage } from './storage.js?v=61';
import { fragmentSeparator, findOriginalPageFont } from './pdf-text-utils.js?v=61';

const BUILTIN_FONTS = {
  sans: {
    label: 'Sans (Unicode)',
    url: './vendor/fonts/DejaVuSans.ttf',
    cssFamily: '"LibrotekaDejaVuSans", Helvetica, Arial, sans-serif',
    cssWeight: '400',
    stdFallback: 'Helvetica',
  },
  'sans-bold': {
    label: 'Sans Bold (Unicode)',
    url: './vendor/fonts/DejaVuSans-Bold.ttf',
    cssFamily: '"LibrotekaDejaVuSansBold", Helvetica, Arial, sans-serif',
    cssWeight: '700',
    stdFallback: 'HelveticaBold',
  },
  serif: {
    label: 'Serif (Unicode)',
    url: './vendor/fonts/DejaVuSerif.ttf',
    cssFamily: '"LibrotekaDejaVuSerif", Georgia, "Times New Roman", serif',
    cssWeight: '400',
    stdFallback: 'TimesRoman',
  },
  mono: {
    label: 'Mono (Unicode)',
    url: './vendor/fonts/DejaVuSansMono.ttf',
    cssFamily: '"LibrotekaDejaVuMono", "Courier New", Courier, monospace',
    cssWeight: '400',
    stdFallback: 'Courier',
  },
};

let pdfLibPromise = null;
let fontkitPromise = null;
const fontBytesCache = new Map();
const cssLoadedFonts = new Set();

function loadScriptOnce(src, globalCheck) {
  if (globalCheck()) return Promise.resolve(globalCheck());
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve(globalCheck());
    s.onerror = () => reject(new Error(`Nuk u ngarkua moduli: ${src}`));
    document.head.appendChild(s);
  });
}

function ensurePdfLibAndFontkit() {
  if (!pdfLibPromise) {
    pdfLibPromise = loadScriptOnce('./vendor/pdf-lib.min.js', () => window.PDFLib);
  }
  if (!fontkitPromise) {
    fontkitPromise = loadScriptOnce('./vendor/fontkit.umd.min.js', () => window.fontkit);
  }
  return Promise.all([pdfLibPromise, fontkitPromise]).then(([PDFLib, fontkit]) => ({
    PDFLib,
    fontkit,
  }));
}

async function fetchBuiltinFontBytes(key) {
  if (fontBytesCache.has(key)) return fontBytesCache.get(key);
  const spec = BUILTIN_FONTS[key] || BUILTIN_FONTS.sans;
  const res = await fetch(spec.url);
  if (!res.ok) throw new Error(`Fonti ${spec.label} nuk u gjet (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  fontBytesCache.set(key, bytes);
  return bytes;
}

async function registerCssFontFace(faceName, bytes, descriptors = {}) {
  if (cssLoadedFonts.has(faceName) || typeof FontFace === 'undefined') return true;
  try {
    const ff = new FontFace(faceName, bytes.slice().buffer, descriptors);
    await ff.load();
    document.fonts.add(ff);
    cssLoadedFonts.add(faceName);
    return true;
  } catch {
    return false;
  }
}

function rgb255ToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function hexToRgb01(hex) {
  const clean = (hex || '#141414').replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return {
    r: Number.isFinite(r) ? r : 0.08,
    g: Number.isFinite(g) ? g : 0.08,
    b: Number.isFinite(b) ? b : 0.08,
  };
}

function medianOf(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Sample the exact original background color (perimeter around the box),
 * ink color (highest-contrast pixels inside), and true printed ink ascent above baseline.
 */
function sampleLineMetricsFromCanvas(
  canvas,
  cssLeft,
  cssTop,
  cssWidth,
  cssHeight,
  cssBaselineY,
  displayW,
  displayH,
  viewportScale = 1
) {
  const fallback = { bgHex: '#ffffff', inkHex: '#141414', visualAscentPdf: 0 };
  if (!canvas || !canvas.width || !canvas.height || !displayW || !displayH) return fallback;

  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallback;

    const sx = canvas.width / displayW;
    const sy = canvas.height / displayH;
    const padX = Math.max(3, Math.round(3 * sx));
    const padY = Math.max(3, Math.round(3 * sy));

    const ix0 = Math.max(0, Math.floor(cssLeft * sx));
    const iy0 = Math.max(0, Math.floor(cssTop * sy));
    const iw = Math.max(2, Math.ceil(cssWidth * sx));
    const ih = Math.max(2, Math.ceil(cssHeight * sy));

    const rx0 = Math.max(0, ix0 - padX);
    const ry0 = Math.max(0, iy0 - padY);
    const rx1 = Math.min(canvas.width, ix0 + iw + padX);
    const ry1 = Math.min(canvas.height, iy0 + ih + padY);
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw < 2 || rh < 2) return fallback;

    const data = ctx.getImageData(rx0, ry0, rw, rh).data;
    const bgR = [];
    const bgG = [];
    const bgB = [];

    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const isBorder = y < 2 || y >= rh - 2 || x < 2 || x >= rw - 2;
        if (!isBorder) continue;
        const idx = (y * rw + x) * 4;
        if (data[idx + 3] < 200) continue;
        bgR.push(data[idx]);
        bgG.push(data[idx + 1]);
        bgB.push(data[idx + 2]);
      }
    }

    const bR = bgR.length ? medianOf(bgR) : 255;
    const bG = bgG.length ? medianOf(bgG) : 255;
    const bB = bgB.length ? medianOf(bgB) : 255;
    const bgHex = rgb255ToHex(bR, bG, bB);

    const inkCandidates = [];
    const stepX = Math.max(1, Math.floor(rw / 120));
    const inX0 = Math.max(0, ix0 - rx0);
    const inY0 = Math.max(0, iy0 - ry0);
    const inX1 = Math.min(rw, inX0 + iw);
    const inY1 = Math.min(rh, inY0 + ih);
    let minInkY = Infinity;

    for (let y = inY0; y < inY1; y++) {
      for (let x = inX0; x < inX1; x += stepX) {
        const idx = (y * rw + x) * 4;
        if (data[idx + 3] < 200) continue;
        const dr = data[idx] - bR;
        const dg = data[idx + 1] - bG;
        const db = data[idx + 2] - bB;
        const dist = Math.hypot(dr, dg, db);
        if (dist > 36) {
          inkCandidates.push({ r: data[idx], g: data[idx + 1], b: data[idx + 2], dist });
          if (dist > 52 && y < minInkY) {
            minInkY = y;
          }
        }
      }
    }

    let inkHex = (bR + bG + bB) / 3 < 120 ? '#f5f5f5' : '#141414';
    if (inkCandidates.length >= 3) {
      inkCandidates.sort((a, b) => b.dist - a.dist);
      const topCount = Math.max(3, Math.floor(inkCandidates.length * 0.25));
      const top = inkCandidates.slice(0, topCount);
      inkHex = rgb255ToHex(
        medianOf(top.map((p) => p.r)),
        medianOf(top.map((p) => p.g)),
        medianOf(top.map((p) => p.b))
      );
    }

    let visualAscentPdf = 0;
    if (Number.isFinite(minInkY) && cssBaselineY > 0 && viewportScale > 0) {
      const topInkCss = (ry0 + minInkY) / sy;
      const ascCss = cssBaselineY - topInkCss;
      if (ascCss > 2 && ascCss <= cssHeight * 1.15) {
        visualAscentPdf = Math.round((ascCss / viewportScale) * 100) / 100;
      }
    }

    return { bgHex, inkHex, visualAscentPdf };
  } catch {
    return fallback;
  }
}

/**
 * Capture a crisp full-DPR PNG cutout of ANY rectangular area (image, logo, diagram, graphic)
 * directly from #pdfCanvas so it can be moved anywhere on the PDF page!
 */
async function captureCanvasRegionCutout(canvas, cssLeft, cssTop, cssWidth, cssHeight, displayW, displayH) {
  if (!canvas || !canvas.width || !canvas.height || !displayW || !displayH) return null;
  const sx = canvas.width / displayW;
  const sy = canvas.height / displayH;
  const pxX = Math.max(0, Math.floor(cssLeft * sx));
  const pxY = Math.max(0, Math.floor(cssTop * sy));
  const pxW = Math.min(canvas.width - pxX, Math.max(4, Math.ceil(cssWidth * sx)));
  const pxH = Math.min(canvas.height - pxY, Math.max(4, Math.ceil(cssHeight * sy)));
  if (pxW < 4 || pxH < 4) return null;

  const off = document.createElement('canvas');
  off.width = pxW;
  off.height = pxH;
  const octx = off.getContext('2d');
  octx.drawImage(canvas, pxX, pxY, pxW, pxH, 0, 0, pxW, pxH);

  const dataUrl = off.toDataURL('image/png');
  const blob = await new Promise((resolve) => off.toBlob(resolve, 'image/png'));
  const pngBytes = new Uint8Array(await blob.arrayBuffer());
  const sampled = sampleLineMetricsFromCanvas(canvas, cssLeft, cssTop, cssWidth, cssHeight, 0, displayW, displayH, 1);

  return { pngBytes, dataUrl, bgHex: sampled.bgHex };
}

let previewMeasureCtx = null;
function computeLivePreviewScaleFactor(text, cssFamily, cssWeight, cssStyle, nominalCssPx, targetCssWidth) {
  if (!text || !text.trim() || !targetCssWidth || targetCssWidth < 12 || nominalCssPx < 4) return 1;
  try {
    if (!previewMeasureCtx) {
      previewMeasureCtx = document.createElement('canvas').getContext('2d');
    }
    const stylePrefix = cssStyle === 'italic' ? 'italic ' : '';
    previewMeasureCtx.font = `${stylePrefix}${cssWeight || '400'} ${nominalCssPx}px ${cssFamily}`;
    const measured = previewMeasureCtx.measureText(text).width;
    if (measured > targetCssWidth * 1.03) {
      return Math.max(0.62, Math.min(1, targetCssWidth / measured));
    }
  } catch {
    // ignore
  }
  return 1;
}

/**
 * Calibrate a substituted PDF font's size against the original line's advance width
 * so edited text stays visually faithful to the original book without ever shrinking
 * 30% smaller (which happens if WinAscent heightAtSize is wrongly compared to CapHeight).
 */
function calibrateFontSizeToOriginal(font, patch, runSize) {
  const refOrigSize = patch.originalFontSize || patch.pdfFontSize || runSize;
  if (!font || !refOrigSize || refOrigSize <= 0) return runSize;
  if (patch.hasMixedOrigSizes) {
    const hz = patch.horizScale && patch.horizScale > 0.5 && patch.horizScale < 0.96 ? patch.horizScale : 1;
    return hz < 1 ? Math.max(5, Math.round(runSize * hz * 100) / 100) : runSize;
  }

  let widthRatio = 1;
  if (patch.originalText && patch.originalText.trim().length >= 4 && patch.originalWidthPdf > 8) {
    try {
      const measuredW = font.widthOfTextAtSize(patch.originalText, refOrigSize);
      if (measuredW > 0) {
        const rawW = patch.originalWidthPdf / measuredW;
        // Gently calibrate only if the substituted font is genuinely wider; never crush justified/short lines!
        if (rawW > 0.72 && rawW < 1.25) {
          widthRatio = Math.max(0.90, Math.min(1.03, rawW));
        }
      }
    } catch {
      // ignore if originalText contains chars outside this font
    }
  }

  let horizRatio = 1;
  if (patch.horizScale && patch.horizScale > 0.5 && patch.horizScale < 0.96) {
    horizRatio = patch.horizScale;
  }

  const fitRatio = Math.min(widthRatio, horizRatio);
  if (Math.abs(fitRatio - 1) < 0.015) return runSize;
  return Math.max(5, Math.round(runSize * fitRatio * 100) / 100);
}

const FONT_ALIAS_TO_FONTSOURCE = {
  timesnewroman: 'tinos',
  timesnewromanps: 'tinos',
  timesroman: 'tinos',
  times: 'tinos',
  canvatimes: 'tinos',
  arial: 'arimo',
  arialunicode: 'arimo',
  helvetica: 'inter',
  helveticaneue: 'inter',
  calibri: 'carlito',
  cambria: 'caladea',
  georgia: 'gelasio',
  garamond: 'eb-garamond',
  adobegaramond: 'eb-garamond',
  agaramond: 'eb-garamond',
  minion: 'crimson-pro',
  palatino: 'eb-garamond',
  palatinolinotype: 'eb-garamond',
  bookantiqua: 'eb-garamond',
  baskerville: 'libre-baskerville',
  caslon: 'libre-caslon-text',
  adobecasion: 'libre-caslon-text',
  didot: 'gfs-didot',
  bodoni: 'bodoni-moda',
  avenir: 'nunito-sans',
  avenirnext: 'nunito-sans',
  futura: 'jost',
  glacialindifference: 'jost',
  glacial: 'jost',
  gotham: 'montserrat',
  proximanova: 'montserrat',
  canvasans: 'inter',
  canvastudentfont: 'quicksand',
  '29ltriwaya': 'crimson-pro',
  riwaya: 'crimson-pro',
  '29ltbukra': 'montserrat',
  kollektif: 'dm-sans',
  garet: 'poppins',
  ttnorms: 'inter',
  ttcommons: 'inter',
  aileron: 'inter',
  tanmoncheri: 'playfair-display',
  theseasons: 'cormorant-garamond',
  hatton: 'playfair-display',
  lovelo: 'montserrat',
  spartan: 'league-spartan',
  verdana: 'open-sans',
  tahoma: 'open-sans',
  trebuchet: 'fira-sans',
  centurygothic: 'questrial',
  myriad: 'pt-sans',
  gill: 'lato',
  gillsans: 'lato',
  optima: 'belleza',
  couriernew: 'cousine',
  courier: 'cousine',
  consolas: 'inconsolata',
  ebgaramond: 'eb-garamond',
  ptserif: 'pt-serif',
  ptsans: 'pt-sans',
  opensans: 'open-sans',
  notoserif: 'noto-serif',
  notosans: 'noto-sans',
  notonaskharabic: 'noto-naskh-arabic',
  handyman: 'patrick-hand',
  sourceserif: 'source-serif-4',
  sourceserif4: 'source-serif-4',
  sourcesans: 'source-sans-3',
  sourcesans3: 'source-sans-3',
  playfairdisplay: 'playfair-display',
  librebaskerville: 'libre-baskerville',
  cormorantgaramond: 'cormorant-garamond',
  crimsontext: 'crimson-text',
  crimsonpro: 'crimson-pro',
  ibmplexserif: 'ibm-plex-serif',
  ibmplexsans: 'ibm-plex-sans',
  dmsans: 'dm-sans',
  dmserifdisplay: 'dm-serif-display',
  dmseriftext: 'dm-serif-text',
  leaguespartan: 'league-spartan',
  worksans: 'work-sans',
  josefinsans: 'josefin-sans',
  nunitosans: 'nunito-sans',
  firasans: 'fira-sans',
  alegreyasans: 'alegreya-sans',
  merriweathersans: 'merriweather-sans',
};

const SERIF_NAME_RE =
  /serif|times|tinos|georgia|gelasio|garamond|cambria|caladea|palatino|baskerville|book|lora|merriweather|playfair|crimson|cormorant|minion|bodoni|caslon|didot|charter|bitter|spectral|vollkorn|alegreya|domine|cardo|noticia|cinzel|prata|roman|antiqua|century|goudy|hoefler|sabon|trajan|newsreader|ebgaramond|riwaya|amiri|scheherazade|bembo|plantin|janson|fournier|utopia|hatton|theseasons|tanmoncheri/i;

const autoFontBytesCache = new Map(); // key: "slug:weight:style:subset" -> { bytes: Uint8Array, cssFaceName }
const autoFontPending = new Map();
const failedAutoFonts = new Set();

function stripPdfSubsetPrefix(name) {
  return String(name || '')
    .replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/^[A-Z]{6}(?:\+|_|(?=[0-9]|[A-Z][a-z]))/, '')
    .trim();
}

function parseFontNameToSourceSpec(cleanBase) {
  const raw = stripPdfSubsetPrefix(cleanBase);
  if (!raw || /^g_d\d+_f\d+$/i.test(raw)) return null;

  // PDF subset ids like "NotoSerif-Regular-6703" are not part of the real family name or weight.
  const rawNoId = raw.replace(/[-_]\d{3,}$/, '');
  const lower = rawNoId.toLowerCase();
  const isItalic = /italic|ital\b|oblique|\bobl\b/i.test(lower);
  let weight = 400;
  if (/black|heavy|900/i.test(lower)) weight = 900;
  else if (/extrabold|ultrabold|extrab|800/i.test(lower)) weight = 800;
  else if (/semibold|demibold|semib|demi|600/i.test(lower)) weight = 600;
  else if (/bold|700/i.test(lower)) weight = 700;
  else if (/medium|500/i.test(lower)) weight = 500;
  else if (/light|300/i.test(lower)) weight = 300;
  else if (/thin|hairline|100/i.test(lower)) weight = 100;

  // Iteratively strip Canva / PostScript / encoding / truncated style & weight suffixes
  let family = rawNoId
    .replace(/[_-]\d+pt/gi, '')
    .replace(/[-_](Identity-[HV]|WinAnsi|MacRoman|Uni[A-Z0-9-]+)$/i, '')
    .trim();
  const delimSuffixRe =
    /[-,_\s]+(Regular|Regul|Reg|Roman|Normal|Book|BoldItalic|BoldOblique|SemiBoldItalic|MediumItalic|LightItalic|ExtraBold|UltraBold|SemiBold|DemiBold|Bold|Italic|Ital|Oblique|Obl|Medium|Med|Light|Thin|Black|Heavy|Condensed|Narrow|Compressed|Extended|MT|PS|PSMT|Std|Pro|Display|Text|Caption|Subhead|Variable)$/i;
  const gluedSuffixRe =
    /(BoldItalic|BoldOblique|SemiBold|ExtraBold|UltraBold|DemiBold|Regular|Regul|Italic|Oblique|Medium|Bold|Light|Black|Heavy|PSMT|PS|MT|Std|Pro)$/i;

  for (let i = 0; i < 6; i++) {
    const prev = family;
    family = family.replace(delimSuffixRe, '').trim();
    if (family === prev) {
      const stripped = family.replace(gluedSuffixRe, '').trim();
      if (stripped.length >= 3) family = stripped;
    }
    if (family === prev) break;
  }

  if (!family) return null;

  const compactKey = family.toLowerCase().replace(/[^a-z0-9]/g, '');
  let slug = FONT_ALIAS_TO_FONTSOURCE[compactKey];
  if (!slug) {
    slug = family
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
      .replace(/[_\s]+/g, '-')
      .replace(/[^a-zA-Z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();
  }
  if (!slug || slug.length < 2) return null;

  return {
    slug,
    isSubstitute: slug.replace(/-/g, '') !== compactKey,
    weight,
    style: isItalic ? 'italic' : 'normal',
    displayName: family.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim(),
  };
}

/**
 * Fetch exact matching .ttf font from jsDelivr Fontsource CDN (CORS-enabled!) and cache
 * permanently offline inside IndexedDB so edited PDFs keep the EXACT original book font!
 */
async function fetchAutoMatchedFontBytes(spec, subset = 'latin') {
  if (!spec?.slug) return null;
  // Built-in DejaVu fonts are already bundled in ./vendor/fonts/ — serve them directly with zero CDN calls!
  const cleanSlug = String(spec.slug || '').toLowerCase();
  if (cleanSlug === 'deja-vu-sans' || cleanSlug === 'dejavusans' || cleanSlug === 'deja-vu-serif' || cleanSlug === 'dejavuserif' || cleanSlug === 'deja-vu-sans-mono' || cleanSlug === 'dejavusansmono') {
    const isBold = (spec.weight || 400) >= 600;
    const builtinUrl = cleanSlug.includes('mono')
      ? './vendor/fonts/DejaVuSansMono.ttf'
      : cleanSlug.includes('serif')
        ? './vendor/fonts/DejaVuSerif.ttf'
        : isBold
          ? './vendor/fonts/DejaVuSans-Bold.ttf'
          : './vendor/fonts/DejaVuSans.ttf';
    const cacheKey = `builtin-dejavu:${builtinUrl}`;
    if (autoFontBytesCache.has(cacheKey)) return autoFontBytesCache.get(cacheKey);
    try {
      const r = await fetch(builtinUrl);
      if (r.ok) {
        const buf = await r.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const cssFaceName = `LibrotekaAuto_${cleanSlug.replace(/[^a-z0-9]/g, '')}_${isBold ? 700 : 400}`;
        const record = { bytes, cssFaceName, slug: cleanSlug, weight: isBold ? 700 : 400, style: 'normal', subset: 'latin' };
        autoFontBytesCache.set(cacheKey, record);
        registerCssFontFace(cssFaceName, bytes, { weight: isBold ? '700' : '400', style: 'normal' });
        return record;
      }
    } catch {
      // fall through
    }
    return null;
  }

  const weightCandidates = [spec.weight];
  if (spec.weight >= 600 && !weightCandidates.includes(700)) weightCandidates.push(700);
  if (spec.weight < 600 && !weightCandidates.includes(400)) weightCandidates.push(400);
  if (!weightCandidates.includes(400)) weightCandidates.push(400);

  const styleCandidates = spec.style === 'italic' ? ['italic', 'normal'] : ['normal'];

  for (const w of weightCandidates) {
    for (const st of styleCandidates) {
      const cacheKey = `${spec.slug}:${w}:${st}:${subset}`;
      if (autoFontBytesCache.has(cacheKey)) return autoFontBytesCache.get(cacheKey);
      if (failedAutoFonts.has(cacheKey)) continue;

      if (!autoFontPending.has(cacheKey)) {
        autoFontPending.set(
          cacheKey,
          (async () => {
            try {
              // Prefer fonts bundled inside the app (works offline), then fall back to the CDN.
              const fileName = `${subset}-${w}-${st}.ttf`;
              let res = null;
              try {
                const local = await fetch(`./vendor/fonts/fontsource/${encodeURIComponent(spec.slug)}/${fileName}`);
                if (local.ok && /font|octet|ttf/i.test(local.headers.get('content-type') || 'font')) res = local;
              } catch {
                res = null;
              }
              if (!res) {
                res = await fetch(`https://cdn.jsdelivr.net/fontsource/fonts/${encodeURIComponent(spec.slug)}@latest/${fileName}`);
              }
              if (!res.ok) {
                failedAutoFonts.add(cacheKey);
                return null;
              }
              const buf = await res.arrayBuffer();
              if (!buf || buf.byteLength < 1024) {
                failedAutoFonts.add(cacheKey);
                return null;
              }
              const bytes = new Uint8Array(buf);
              const cssFaceName = `LibrotekaAuto_${spec.slug.replace(/[^a-z0-9]/g, '')}_${w}_${st}_${subset}`;
              const record = { bytes, cssFaceName, slug: spec.slug, weight: w, style: st, subset };
              autoFontBytesCache.set(cacheKey, record);
              registerCssFontFace(cssFaceName, bytes, { weight: String(w), style: st });

              // Persist permanently offline in IndexedDB!
              storage
                .saveCustomFont({
                  id: `auto:${cacheKey}`,
                  name: `${spec.displayName} ${w}`,
                  autoCached: true,
                  cacheKey,
                  cssFaceName,
                  weight: w,
                  style: st,
                  data: buf,
                })
                .catch(() => {});

              return record;
            } catch {
              failedAutoFonts.add(cacheKey);
              return null;
            } finally {
              autoFontPending.delete(cacheKey);
            }
          })()
        );
      }

      const found = await autoFontPending.get(cacheKey);
      if (found) return found;
    }
  }
  return null;
}

function detectFontProfile(fontName, styles, pdfPageObj = null) {
  let fontObj = null;
  try {
    if (pdfPageObj?.commonObjs?.has?.(fontName)) {
      fontObj = pdfPageObj.commonObjs.get(fontName);
    } else if (pdfPageObj?.objs?.has?.(fontName)) {
      fontObj = pdfPageObj.objs.get(fontName);
    }
  } catch {
    // ignore if font not in commonObjs/objs
  }

  const realPdfName = String(fontObj?.name || '').trim();
  const cleanName = stripPdfSubsetPrefix(realPdfName);
  const styleFamily = String(styles?.[fontName]?.fontFamily || '');
  const raw = `${cleanName} ${styleFamily} ${fontName || ''}`.toLowerCase();

  const isMono = /mono|courier|consol|code|inconsolata|cousine/i.test(raw);
  const isSerif =
    !isMono &&
    !/\bsans\b|sans-serif|helvetica|arial|inter|montserrat|roboto|lato|poppins|nunito|raleway|quicksand|worksans|dmsans|opensans|ptsans|notosans|firasans|carlito|arimo|jost/i.test(
      cleanName.toLowerCase()
    ) &&
    (SERIF_NAME_RE.test(cleanName) || (styleFamily.toLowerCase().includes('serif') && !styleFamily.toLowerCase().includes('sans')));
  const isBold = Boolean(fontObj?.bold) || /bold|black|heavy|semibold|demi|extrabold|700|800|900/i.test(cleanName);
  const isItalic = Boolean(fontObj?.italic) || /italic|oblique/i.test(cleanName);

  const sourceSpec = parseFontNameToSourceSpec(cleanName);

  let fontKey = 'sans';
  if (isMono) fontKey = 'mono';
  else if (isSerif) fontKey = 'serif';
  else if (isBold) fontKey = 'sans-bold';

  return {
    fontKey,
    isMono,
    isSerif,
    isBold,
    isItalic,
    realPdfName,
    cleanName,
    sourceSpec,
    rawFamily: raw,
  };
}

function mapProfileToStandardFontName(profile, baseName = '') {
  const combined = `${baseName} ${profile?.rawFamily || ''}`.toLowerCase();
  const isMono = Boolean(profile?.isMono) || /mono|courier|consol/i.test(combined);
  const isSerif =
    !isMono &&
    (Boolean(profile?.isSerif) || (SERIF_NAME_RE.test(combined) && !/\bsans\b|sans-serif/i.test(combined)));
  const isBold = Boolean(profile?.isBold) || /bold|black|heavy|semibold|demi/i.test(combined);
  const isItalic = Boolean(profile?.isItalic) || /italic|oblique/i.test(combined);

  if (isMono) {
    if (isBold && isItalic) return 'CourierBoldOblique';
    if (isBold) return 'CourierBold';
    if (isItalic) return 'CourierOblique';
    return 'Courier';
  }
  if (isSerif) {
    if (isBold && isItalic) return 'TimesRomanBoldItalic';
    if (isBold) return 'TimesRomanBold';
    if (isItalic) return 'TimesRomanItalic';
    return 'TimesRoman';
  }
  if (isBold && isItalic) return 'HelveticaBoldOblique';
  if (isBold) return 'HelveticaBold';
  if (isItalic) return 'HelveticaOblique';
  return 'Helvetica';
}

/**
 * Parse a PDF /ToUnicode CMap stream into a Map<cidNumber, unicodeCodePoint>.
 */
function parseToUnicodeCMap(cmapText) {
  const map = new Map();
  if (!cmapText) return map;

  const bfcharBlocks = cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const m of bfcharBlocks) {
    const pairs = m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const p of pairs) {
      const cid = parseInt(p[1], 16);
      const dstHex = p[2];
      if (dstHex.length <= 4) {
        const uni = parseInt(dstHex, 16);
        if (uni >= 0x20 && uni <= 0xfffd && !(uni >= 0xd800 && uni <= 0xdfff)) {
          map.set(cid, uni);
        }
      }
    }
  }

  const bfrangeBlocks = cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const m of bfrangeBlocks) {
    const body = m[1];
    const arrRanges = body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([^\]]+)\]/g);
    for (const r of arrRanges) {
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      const items = [...r[3].matchAll(/<([0-9a-fA-F]+)>/g)];
      for (let i = 0; i < items.length && start + i <= end; i++) {
        const dstHex = items[i][1];
        if (dstHex.length <= 4) {
          const uni = parseInt(dstHex, 16);
          if (uni >= 0x20 && uni <= 0xfffd && !(uni >= 0xd800 && uni <= 0xdfff)) {
            map.set(start + i, uni);
          }
        }
      }
    }
    const linRanges = body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const r of linRanges) {
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      if (r[3].length > 4 || end - start > 512) continue;
      const baseUni = parseInt(r[3], 16);
      for (let c = start; c <= end; c++) {
        const uni = baseUni + (c - start);
        if (uni >= 0x20 && uni <= 0xfffd && !(uni >= 0xd800 && uni <= 0xdfff)) {
          map.set(c, uni);
        }
      }
    }
  }
  return map;
}

function calcSfntChecksum(bytes) {
  let sum = 0;
  const len = bytes.length;
  for (let i = 0; i < len; i += 4) {
    const b0 = bytes[i] || 0;
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const b3 = i + 3 < len ? bytes[i + 3] : 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

/**
 * Rebuild a spec-compliant Windows Unicode (Platform 3, Encoding 1, Format 4) `cmap` table
 * inside a PDF's embedded TrueType font (`FontFile2`) from its `/ToUnicode` CMap so BOTH
 * the browser (`new FontFace`) and `pdf-lib`/`fontkit` render the EXACT original book font!
 */
function injectUnicodeCmapIntoTrueType(rawBytes, toUnicodeMap, cidToGidBytes = null) {
  if (!rawBytes || rawBytes.length < 32 || !toUnicodeMap || toUnicodeMap.size < 4) return null;
  const srcDv = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const sfntVersion = srcDv.getUint32(0, false);
  // TrueType SFNT only (0x00010000 or 'true')
  if (sfntVersion !== 0x00010000 && sfntVersion !== 0x74727565) return null;

  const numTables = srcDv.getUint16(4, false);
  if (numTables < 4 || numTables > 64 || 12 + numTables * 16 > rawBytes.length) return null;

  const tables = new Map();
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(
      rawBytes[off],
      rawBytes[off + 1],
      rawBytes[off + 2],
      rawBytes[off + 3]
    );
    const tblOff = srcDv.getUint32(off + 8, false);
    const tblLen = srcDv.getUint32(off + 12, false);
    if (tblOff + tblLen > rawBytes.length) return null;
    tables.set(tag, rawBytes.slice(tblOff, tblOff + tblLen));
  }

  const maxp = tables.get('maxp');
  if (!maxp || maxp.length < 6) return null;
  const numGlyphs = new DataView(maxp.buffer, maxp.byteOffset, maxp.byteLength).getUint16(4, false);
  if (numGlyphs < 2) return null;

  // Build unique unicode -> gid pairs (prefer first valid non-zero GID)
  const uniToGid = new Map();
  for (const [cid, uni] of toUnicodeMap.entries()) {
    let gid = cid;
    if (cidToGidBytes) {
      const idx = cid * 2;
      if (idx + 1 >= cidToGidBytes.length) continue;
      gid = (cidToGidBytes[idx] << 8) | cidToGidBytes[idx + 1];
    }
    if (gid > 0 && gid < numGlyphs && !uniToGid.has(uni)) {
      uniToGid.set(uni, gid);
    }
  }
  if (uniToGid.size < 4) return null;

  const pairs = Array.from(uniToGid.entries()).sort((a, b) => a[0] - b[0]);

  // Group into contiguous Format-4 segments where idRangeOffset = 0
  const segments = [];
  for (const [uni, gid] of pairs) {
    const last = segments[segments.length - 1];
    if (last && uni === last.end + 1 && gid === last.lastGid + 1) {
      last.end = uni;
      last.lastGid = gid;
    } else {
      segments.push({
        start: uni,
        end: uni,
        lastGid: gid,
        idDelta: (gid - uni) & 0xffff,
      });
    }
  }
  segments.push({ start: 0xffff, end: 0xffff, lastGid: 0, idDelta: 1 });

  const segCount = segments.length;
  const subLen = 16 + 8 * segCount;
  const cmapBytes = new Uint8Array(12 + subLen);
  const cdv = new DataView(cmapBytes.buffer);
  // cmap header: version=0, numTables=1
  cdv.setUint16(0, 0, false);
  cdv.setUint16(2, 1, false);
  // subtable record: platformID=3 (Windows), encodingID=1 (Unicode BMP), offset=12
  cdv.setUint16(4, 3, false);
  cdv.setUint16(6, 1, false);
  cdv.setUint32(8, 12, false);

  const pow2 = 1 << Math.floor(Math.log2(segCount));
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = 2 * pow2;
  const segCountX2 = segCount * 2;
  const rangeShift = segCountX2 - searchRange;

  cdv.setUint16(12, 4, false); // format 4
  cdv.setUint16(14, subLen, false);
  cdv.setUint16(16, 0, false); // language
  cdv.setUint16(18, segCountX2, false);
  cdv.setUint16(20, searchRange, false);
  cdv.setUint16(22, entrySelector, false);
  cdv.setUint16(24, rangeShift, false);

  let pos = 26;
  for (const seg of segments) {
    cdv.setUint16(pos, seg.end, false);
    pos += 2;
  }
  cdv.setUint16(pos, 0, false); // reservedPad
  pos += 2;
  for (const seg of segments) {
    cdv.setUint16(pos, seg.start, false);
    pos += 2;
  }
  for (const seg of segments) {
    cdv.setUint16(pos, seg.idDelta, false);
    pos += 2;
  }
  // idRangeOffset[] are all 0 (already zero-initialized)

  tables.set('cmap', cmapBytes);

  // Zero out head.checkSumAdjustment before calculating checksums
  const head = tables.get('head');
  if (head && head.length >= 12) {
    head[8] = 0;
    head[9] = 0;
    head[10] = 0;
    head[11] = 0;
  }

  const sortedTags = Array.from(tables.keys()).sort();
  const outNumTables = sortedTags.length;
  const headerSize = 12 + outNumTables * 16;
  let totalSize = headerSize;
  const offsets = new Map();
  for (const tag of sortedTags) {
    offsets.set(tag, totalSize);
    const len = tables.get(tag).length;
    totalSize += (len + 3) & ~3;
  }

  const out = new Uint8Array(totalSize);
  const odv = new DataView(out.buffer);
  const tPow2 = 1 << Math.floor(Math.log2(outNumTables));
  const tEntrySel = Math.floor(Math.log2(outNumTables));
  const tSearch = tPow2 * 16;
  const tRange = outNumTables * 16 - tSearch;

  odv.setUint32(0, sfntVersion, false);
  odv.setUint16(4, outNumTables, false);
  odv.setUint16(6, tSearch, false);
  odv.setUint16(8, tEntrySel, false);
  odv.setUint16(10, tRange, false);

  let dirPos = 12;
  for (const tag of sortedTags) {
    const tbl = tables.get(tag);
    const tblOff = offsets.get(tag);
    out[dirPos] = tag.charCodeAt(0);
    out[dirPos + 1] = tag.charCodeAt(1);
    out[dirPos + 2] = tag.charCodeAt(2);
    out[dirPos + 3] = tag.charCodeAt(3);
    odv.setUint32(dirPos + 4, calcSfntChecksum(tbl), false);
    odv.setUint32(dirPos + 8, tblOff, false);
    odv.setUint32(dirPos + 12, tbl.length, false);
    out.set(tbl, tblOff);
    dirPos += 16;
  }

  if (head && head.length >= 12) {
    const headOff = offsets.get('head');
    const adj = (0xb1b0afba - calcSfntChecksum(out)) >>> 0;
    odv.setUint32(headOff + 8, adj, false);
  }

  return out;
}

/**
 * Validate whether an embedded PDF font binary has an accurate Unicode cmap.
 * - For `/Type0` `/CIDFontType2` fonts (Identity-H / CIDToGIDMap), cross-check against `/ToUnicode`
 *   and synthesize a Windows Unicode `cmap` ONLY when `/Subtype === 'Type0'`.
 * - For simple `/TrueType` fonts (like NotoSerif-Regular/Bold with `/Encoding`), NEVER treat char codes
 *   as GIDs or overwrite `cmap`; require verified `post` glyph-name proof so shifted/garbled letters
 *   can NEVER happen (otherwise return `null` so the full Fontsource `.ttf` takes over seamlessly!).
 */
function prepareUsableEmbeddedFont(rawBytes, toUnicodeText, cidToGidBytes, fontkit, opts = {}) {
  if (!rawBytes || rawBytes.length < 256 || !fontkit) return null;
  const { isType0Cid = false, isCidFontType2 = false, rawBase = '' } = opts;
  const isSubsetName = /^[A-Z]{6}\+/.test(rawBase || '');

  // Cross-check glyph names from `post` table whenever present (catches +17/+20 shifted cmaps 100%!)
  const checkPostNames = (fk) => {
    const probes = [
      [0x20, ['space']],
      [0x61, ['a', 'uni0061']],
      [0x65, ['e', 'uni0065']],
      [0x69, ['i', 'uni0069']],
      [0x6f, ['o', 'uni006f']],
      [0x72, ['r', 'uni0072']],
      [0x73, ['s', 'uni0073']],
      [0x74, ['t', 'uni0074']],
      [0x41, ['A', 'uni0041']],
      [0x31, ['one', 'uni0031']],
    ];
    let namedFound = 0;
    let namedMatched = 0;
    for (const [cp, expectedNames] of probes) {
      let g = null;
      try {
        g = fk.glyphForCodePoint(cp);
      } catch {
        continue;
      }
      if (!g || g.id <= 0) continue;
      const gName = String(g.name || '').trim();
      // Ignore stripped/generic names like `.notdef`, `glyph00012`, `g12`, `cid00012`
      if (!gName || gName === '.notdef' || /^(glyph|gid|cid|g)\d+$/i.test(gName)) continue;
      namedFound++;
      if (expectedNames.includes(gName)) namedMatched++;
    }
    return { namedFound, namedMatched };
  };

  // CASE 1: Simple `/TrueType` (non-Type0) font — NEVER overwrite cmap using /ToUnicode char codes!
  if (!isType0Cid) {
    try {
      const fk = fontkit.create(rawBytes);
      if (!fk || typeof fk.glyphForCodePoint !== 'function') return null;
      const { namedFound, namedMatched } = checkPostNames(fk);
      // If post names exist, require 100% agreement (rejects any shifted cmap!)
      if (namedFound >= 3) {
        return namedMatched === namedFound ? rawBytes : null;
      }
      // If post names are stripped, trust ONLY full unsubsetted fonts with >= 180 glyphs
      if (!isSubsetName && (fk.numGlyphs || 0) >= 180) {
        const gids = new Set();
        for (const cp of [0x61, 0x65, 0x69, 0x6f, 0x72, 0x73, 0x74, 0x6e]) {
          const g = fk.glyphForCodePoint(cp);
          if (g && g.id > 0) gids.add(g.id);
        }
        return gids.size >= 7 ? rawBytes : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  // CASE 2: `/Type0` `/CIDFontType2` font — safe to verify & repair via `/ToUnicode` + `/CIDToGIDMap`
  if (!isCidFontType2) return null;
  const toUnicodeMap = parseToUnicodeCMap(toUnicodeText);
  if (toUnicodeMap.size < 4) return null;

  const verifyCidFontWithFontkit = (bytes) => {
    try {
      const fk = fontkit.create(bytes);
      if (!fk || typeof fk.glyphForCodePoint !== 'function') return false;

      // Reject immediately if post names contradict Unicode codepoints!
      const { namedFound, namedMatched } = checkPostNames(fk);
      if (namedFound >= 2 && namedMatched < namedFound) return false;

      let checked = 0;
      let matched = 0;
      for (const [cid, uni] of toUnicodeMap.entries()) {
        if (uni < 0x30) continue;
        let expectedGid = cid;
        if (cidToGidBytes) {
          const idx = cid * 2;
          if (idx + 1 >= cidToGidBytes.length) continue;
          expectedGid = (cidToGidBytes[idx] << 8) | cidToGidBytes[idx + 1];
        }
        if (expectedGid <= 0) continue;
        checked++;
        const g = fk.glyphForCodePoint(uni);
        if (g && g.id === expectedGid) matched++;
        if (checked >= 12) break;
      }
      return checked >= 3 && matched / checked >= 0.85;
    } catch {
      return false;
    }
  };

  if (verifyCidFontWithFontkit(rawBytes)) return rawBytes;

  const repaired = injectUnicodeCmapIntoTrueType(rawBytes, toUnicodeMap, cidToGidBytes);
  if (repaired && verifyCidFontWithFontkit(repaired)) {
    return repaired;
  }
  return null;
}

function inspectPageFonts(pdfPage, PDFLib, fontkit = null) {
  const results = [];
  try {
    const res = pdfPage?.node?.Resources?.();
    if (!res) return results;
    const fontDict =
      res.lookupMaybe?.(PDFLib.PDFName.of('Font'), PDFLib.PDFDict) ||
      res.lookup?.(PDFLib.PDFName.of('Font'));
    if (!fontDict || typeof fontDict.entries !== 'function') return results;

    const ctx = pdfPage.doc.context;
    for (const [keyObj, valRef] of fontDict.entries()) {
      const fDict = ctx.lookup(valRef);
      if (!fDict || typeof fDict.lookup !== 'function') continue;

      const subtypeObj = fDict.lookup(PDFLib.PDFName.of('Subtype'));
      const subtype = String(subtypeObj || '').replace(/^\//, '');
      const baseFontObj = fDict.lookup(PDFLib.PDFName.of('BaseFont'));
      const rawBase = baseFontObj?.decodeText?.() || String(baseFontObj || '').replace(/^\//, '');
      const cleanBase = stripPdfSubsetPrefix(rawBase);

      let descriptor = fDict.lookup(PDFLib.PDFName.of('FontDescriptor'));
      let cidToGidBytes = null;
      let isType0Cid = false;
      let isCidFontType2 = false;
      const descendants = fDict.lookup(PDFLib.PDFName.of('DescendantFonts'));
      if (subtype === 'Type0' && descendants && typeof descendants.get === 'function' && descendants.size() > 0) {
        const desc0 = ctx.lookup(descendants.get(0));
        if (desc0 && typeof desc0.lookup === 'function') {
          isType0Cid = true;
          const descSubtype = String(desc0.lookup(PDFLib.PDFName.of('Subtype')) || '').replace(/^\//, '');
          isCidFontType2 = descSubtype === 'CIDFontType2';
          if (!descriptor) {
            descriptor = desc0.lookup(PDFLib.PDFName.of('FontDescriptor'));
          }
          const cidMapObj = desc0.lookup(PDFLib.PDFName.of('CIDToGIDMap'));
          if (cidMapObj && typeof PDFLib.decodePDFRawStream === 'function' && cidMapObj.contents) {
            try {
              cidToGidBytes = PDFLib.decodePDFRawStream(cidMapObj).decode();
            } catch {
              // Identity or unsupported stream
            }
          }
        }
      }

      let toUnicodeText = '';
      const toUniObj = fDict.lookup(PDFLib.PDFName.of('ToUnicode'));
      if (toUniObj && typeof PDFLib.decodePDFRawStream === 'function') {
        try {
          const decodedUni = PDFLib.decodePDFRawStream(toUniObj).decode();
          if (decodedUni && decodedUni.length) {
            toUnicodeText = new TextDecoder('latin1').decode(decodedUni);
          }
        } catch {
          // ignore
        }
      }

      let rawFontBytes = null;
      let flags = 0;
      let fontWeightNum = 400;
      if (descriptor && typeof descriptor.lookup === 'function') {
        const flagsObj = descriptor.lookup(PDFLib.PDFName.of('Flags'));
        if (typeof flagsObj?.asNumber === 'function') flags = flagsObj.asNumber();
        const weightObj = descriptor.lookup(PDFLib.PDFName.of('FontWeight'));
        if (typeof weightObj?.asNumber === 'function') fontWeightNum = weightObj.asNumber();

        const stream =
          descriptor.lookup(PDFLib.PDFName.of('FontFile2')) ||
          descriptor.lookup(PDFLib.PDFName.of('FontFile3'));
        if (stream && typeof PDFLib.decodePDFRawStream === 'function') {
          try {
            const decoded = PDFLib.decodePDFRawStream(stream).decode();
            if (decoded && decoded.length > 256) {
              rawFontBytes = decoded;
            }
          } catch {
            // Unsupported filter; safe to skip
          }
        }
      }

      const usableFontBytes = rawFontBytes
        ? prepareUsableEmbeddedFont(rawFontBytes, toUnicodeText, cidToGidBytes, fontkit, {
            isType0Cid,
            isCidFontType2,
            rawBase,
          })
        : null;

      const lower = cleanBase.toLowerCase();
      const isMono = Boolean(flags & 1) || /mono|courier|consol/i.test(lower);
      const isSerif =
        !isMono &&
        (Boolean(flags & 2) ||
          (!/\bsans\b|sans-serif/i.test(lower) && SERIF_NAME_RE.test(lower)));
      const isBold = fontWeightNum >= 600 || /bold|black|heavy|semibold|demi/i.test(lower);
      const isItalic = Boolean(flags & 64) || /italic|oblique/i.test(lower);

      results.push({
        resName: String(keyObj || '').replace(/^\//, ''),
        rawBase,
        cleanBase,
        normKey: cleanBase
          .replace(/[-_](Identity-[HV]|WinAnsi|MacRoman)$/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, ''),
        isMono,
        isSerif,
        isBold,
        isItalic,
        rawFontBytes,
        usableFontBytes,
      });
    }
  } catch {
    // Non-fatal
  }
  return results;
}

function fontSupportsAllGlyphs(font, text, { allowMissingWhitespace = false } = {}) {
  if (!text) return true;
  const sample = allowMissingWhitespace ? String(text).replace(/\s+/g, '') : String(text);
  if (!sample) return true;

  try {
    if (/\p{Extended_Pictographic}/u.test(sample)) return false;
  } catch {
    // ignore
  }

  try {
    font.encodeText(sample);
  } catch {
    return false;
  }

  const fkFont = font?.embedder?.font;
  if (fkFont) {
    if (typeof fkFont.hasGlyphForCodePoint === 'function') {
      for (const ch of sample) {
        if (allowMissingWhitespace && /\s/.test(ch)) continue;
        const cp = ch.codePointAt(0);
        if (cp != null && !fkFont.hasGlyphForCodePoint(cp)) {
          return false;
        }
      }
    }
    if (typeof fkFont.layout === 'function') {
      try {
        const run = fkFont.layout(sample);
        if (run?.glyphs?.some((g) => g && g.id === 0)) {
          return false;
        }
      } catch {
        return false;
      }
    }
  }

  return true;
}

function fontHasSpaceGlyph(font) {
  if (!font) return false;
  return fontSupportsAllGlyphs(font, ' ', { allowMissingWhitespace: false });
}

function safeSpaceWidthPdf(font, size) {
  const fallback = (Number(size) || 12) * 0.25;
  if (!font) return fallback;
  if (fontHasSpaceGlyph(font)) {
    try {
      const w = font.widthOfTextAtSize(' ', size);
      if (Number.isFinite(w) && w > size * 0.08 && w < size * 0.52) return w;
    } catch {
      // fallback below
    }
  }
  return fallback;
}

function measurePdfTextSafe(font, text, size) {
  if (!text || !font) return 0;
  const norm = String(text).replace(/[\u00a0\u202f\u2007]/g, ' ');
  if (fontHasSpaceGlyph(font)) {
    try {
      return font.widthOfTextAtSize(norm, size);
    } catch {
      // split measurement fallback below
    }
  }
  const spW = safeSpaceWidthPdf(font, size);
  let total = 0;
  const parts = norm.match(/\s+|\S+/g) || [];
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      total += part.length * spW;
    } else {
      try {
        total += font.widthOfTextAtSize(part, size);
      } catch {
        total += part.length * size * 0.52;
      }
    }
  }
  return total;
}

function drawPdfTextSafe(pdfPage, text, opts) {
  if (!text) return opts.x;
  const norm = String(text).replace(/[\u00a0\u202f\u2007]/g, ' ');
  const { font, size } = opts;
  if (fontHasSpaceGlyph(font) && fontSupportsAllGlyphs(font, norm, { allowMissingWhitespace: false })) {
    pdfPage.drawText(norm, opts);
    return opts.x + font.widthOfTextAtSize(norm, size);
  }
  const spW = safeSpaceWidthPdf(font, size);
  let curX = opts.x;
  const parts = norm.match(/\s+|\S+/g) || [];
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      curX += part.length * spW;
    } else {
      pdfPage.drawText(part, { ...opts, x: curX });
      curX += font.widthOfTextAtSize(part, size);
    }
  }
  return curX;
}

async function renderTextFallbackPng(text, pdfFontSize, cssFamily, cssWeight, cssStyle, colorHex) {
  const scale = 3;
  const pxSize = Math.max(10, pdfFontSize * scale);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const stylePrefix = cssStyle === 'italic' ? 'italic ' : '';
  const fontSpec = `${stylePrefix}${cssWeight || '400'} ${pxSize}px ${cssFamily}, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif`;
  ctx.font = fontSpec;
  const metrics = ctx.measureText(text);

  const ascent = metrics.actualBoundingBoxAscent || pxSize * 0.85;
  const descent = metrics.actualBoundingBoxDescent || pxSize * 0.25;
  const pad = 4;
  const w = Math.max(8, Math.ceil(metrics.width + pad * 2));
  const h = Math.max(8, Math.ceil(ascent + descent + pad * 2));

  canvas.width = w;
  canvas.height = h;
  const ctx2 = canvas.getContext('2d');
  ctx2.font = fontSpec;
  ctx2.fillStyle = colorHex || '#141414';
  ctx2.textBaseline = 'alphabetic';
  ctx2.fillText(text, pad, pad + ascent);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const pngBytes = new Uint8Array(await blob.arrayBuffer());
  return {
    pngBytes,
    pdfWidth: w / scale,
    pdfHeight: h / scale,
    pdfDescent: (descent + pad) / scale,
  };
}

/**
 * Group PDF.js text items into exact lines while preserving per-item sizes & fonts.
 */
function buildEditableLines(textContent, viewport, cropTransform, pdfPageObj = null) {
  const items = (textContent?.items || []).filter(
    (it) => typeof it.str === 'string' && it.str.trim().length > 0
  );
  if (!items.length || !viewport) return [];

  const offX = cropTransform?.offsetX || 0;
  const offY = cropTransform?.offsetY || 0;
  const maxW = cropTransform?.displayWidth || viewport.width;
  const maxH = cropTransform?.displayHeight || viewport.height;

  const lines = [];

  for (let itemOrder = 0; itemOrder < items.length; itemOrder++) {
    const item = items[itemOrder];
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const scaleY = Math.hypot(tx[2], tx[3]);
    const scaleX = Math.hypot(tx[0], tx[1]);
    const fontH = scaleY || scaleX || 12;
    const horizScale = scaleX > 0 && scaleY > 0 ? Math.min(1, scaleX / scaleY) : 1;
    const style = textContent?.styles?.[item.fontName] || {};
    const ascent =
      typeof style.ascent === 'number' ? Math.max(0.72, Math.min(1.0, style.ascent)) : 0.85;
    const descent =
      typeof style.descent === 'number' ? Math.max(-0.32, Math.min(-0.1, style.descent)) : -0.2;

    const left = tx[4] - offX;
    const baselineY = tx[5] - offY;
    const top = baselineY - fontH * ascent;
    const width = Math.max((item.width || 0) * viewport.scale, 10);
    const height = fontH * (ascent - descent);
    const itemPdfSize = Math.max(5, Math.round((fontH / viewport.scale) * 100) / 100);
    const itemProfile = detectFontProfile(item.fontName, textContent?.styles, pdfPageObj);

    if (left + width < 0 || left > maxW || top + height < 0 || top > maxH) continue;

    const prev = lines[lines.length - 1];
    const prevRight = prev ? prev.left + prev.width : 0;
    const maxFH = prev ? Math.max(prev.fontH, fontH) : fontH;
    const sameBaseline =
      prev && Math.abs(prev.baselineY - baselineY) <= Math.min(prev.fontH, fontH) * 0.25;
    const reasonableGap =
      prev &&
      left - prevRight < maxFH * 2.0 &&
      left > prev.left + Math.min(2, prev.width * 0.45) &&
      left >= prevRight - Math.min(maxFH * 0.28, prev.width * 0.35);

    if (sameBaseline && reasonableGap) {
      const gap = left - (prev.left + prev.width);
      const sep = fragmentSeparator(prev.text, item.str, gap, fontH);
      prev.text += sep + item.str;
      prev.rawItems.push({
        str: item.str,
        left,
        top,
        baselineY,
        width,
        height,
        fontH,
        pdfFontSize: itemPdfSize,
        fontName: item.fontName || '',
        fontProfile: itemProfile,
        horizScale,
      });
      prev.itemRuns.push({
        text: sep + item.str,
        pdfFontSize: itemPdfSize,
        originalWidthPdf: width / viewport.scale,
        pdfJsFontName: item.fontName || '',
        fontProfile: itemProfile,
        fontKey: itemProfile.fontKey,
        horizScale,
      });
      const right = Math.max(prev.left + prev.width, left + width);
      prev.width = right - prev.left;
      prev.originalWidthPdf = prev.width / viewport.scale;
      prev.top = Math.min(prev.top, top);
      prev.height = Math.max(prev.height, height);
      prev.maxOrder = Math.max(prev.maxOrder || 0, itemOrder);
    } else {
      lines.push({
        id: `ln-${lines.length}`,
        maxOrder: itemOrder,
        text: item.str,
        left,
        top,
        baselineY,
        width,
        height,
        fontH,
        ascent,
        pdfFontSize: itemPdfSize,
        originalWidthPdf: width / viewport.scale,
        pdfJsFontName: item.fontName || '',
        fontProfile: itemProfile,
        fontKey: itemProfile.fontKey,
        horizScale,
        rawItems: [
          {
            str: item.str,
            left,
            top,
            baselineY,
            width,
            height,
            fontH,
            pdfFontSize: itemPdfSize,
            fontName: item.fontName || '',
            fontProfile: itemProfile,
            horizScale,
          },
        ],
        itemRuns: [
          {
            text: item.str,
            pdfFontSize: itemPdfSize,
            originalWidthPdf: width / viewport.scale,
            pdfJsFontName: item.fontName || '',
            fontProfile: itemProfile,
            fontKey: itemProfile.fontKey,
            horizScale,
          },
        ],
      });
    }
  }

  for (const line of lines) {
    if (line.itemRuns.length > 1) {
      let dom = line.itemRuns[0];
      let bestLen = dom.text.trim().length;
      for (const r of line.itemRuns) {
        const len = r.text.trim().length;
        if (len > bestLen) {
          bestLen = len;
          dom = r;
        }
      }
      line.pdfFontSize = dom.pdfFontSize;
      line.fontProfile = dom.fontProfile;
      line.pdfJsFontName = dom.pdfJsFontName;
      line.fontKey = dom.fontKey;
      line.horizScale = dom.horizScale;
    }
  }

  // Deduplicate occluded lines from previously saved edits (PDF painter's algorithm: later items sit ON TOP!)
  const visibleLines = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    let occluded = false;
    for (let j = 0; j < lines.length; j++) {
      if (i === j) continue;
      const b = lines[j];
      if ((b.maxOrder ?? j) <= (a.maxOrder ?? i)) continue;
      const yTol = Math.max(a.fontH, b.fontH) * 0.58;
      if (Math.abs(a.baselineY - b.baselineY) > yTol) continue;
      const xOverlap = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const minW = Math.max(4, Math.min(a.width, b.width));
      if (xOverlap / minW >= 0.42 || (b.width >= 8 && a.width > 0 && xOverlap / a.width >= 0.8)) {
        occluded = true;
        break;
      }
    }
    if (!occluded) visibleLines.push(a);
  }

  // Sort cleanly top-to-bottom, left-to-right so re-edited lines stay in natural reading order
  visibleLines.sort((a, b) => {
    const tol = Math.min(a.fontH, b.fontH) * 0.45;
    if (Math.abs(a.baselineY - b.baselineY) > tol) return a.baselineY - b.baselineY;
    return a.left - b.left;
  });

  return visibleLines;
}

/**
 * Build independent surgical 1-line editable blocks so editing a letter or word on one line
 * NEVER collapses, merges, reflows, or touches any other line of the book paragraph!
 */
function buildEditableBlocks(textContent, viewport, cropTransform, pdfPageObj = null) {
  const lines = buildEditableLines(textContent, viewport, cropTransform, pdfPageObj);
  if (!lines.length) return [];
  const maxW = cropTransform?.displayWidth || viewport.width;

  // Estimate page body column margins & typical line leading from actual body lines
  const bodyCandidates = lines.filter((l) => (l.text || '').trim().length >= 18);
  const refLines = bodyCandidates.length >= 2 ? bodyCandidates : lines;
  const sortedLefts = refLines.map((l) => l.left).sort((a, b) => a - b);
  const sortedRights = refLines.map((l) => l.left + l.width).sort((a, b) => a - b);
  const bodyLeftCss = sortedLefts[Math.floor(sortedLefts.length * 0.15)] || 0;
  const bodyRightCss = sortedRights[Math.floor(sortedRights.length * 0.85)] || maxW;
  const flushLeftCount = bodyCandidates.filter(
    (l) => Math.abs(l.left - bodyLeftCss) <= Math.max(5, l.fontH * 0.45)
  ).length;
  const hasFlushLeftBody = flushLeftCount >= 2;

  const pageStepDiffs = [];
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i].baselineY - lines[i - 1].baselineY;
    const avgH = (lines[i].fontH + lines[i - 1].fontH) * 0.5;
    if (dy > avgH * 0.72 && dy <= avgH * 1.95) pageStepDiffs.push(dy);
  }
  const defaultPageStepCss = pageStepDiffs.length ? medianOf(pageStepDiffs) : 0;

  const blocks = lines.map((line, idx) => {
    const stepCss = defaultPageStepCss > 4 ? defaultPageStepCss : line.fontH * 1.32;
    const centerX = line.left + line.width / 2;
    const rightMargin = maxW - (line.left + line.width);
    const insetFromBody = !hasFlushLeftBody || line.left > bodyLeftCss + line.fontH * 1.5;
    const isCentered =
      insetFromBody &&
      line.width < maxW * 0.62 &&
      Math.abs(centerX - maxW / 2) <= maxW * 0.065 &&
      Math.abs(line.left - rightMargin) <= maxW * 0.085;

    const isJustifiedFullLine =
      !isCentered &&
      bodyRightCss > bodyLeftCss + line.fontH * 8 &&
      Math.abs(line.left + line.width - bodyRightCss) <= Math.max(6, line.fontH * 0.55) &&
      (line.text.match(/ /g) || []).length >= 2;

    const safeRightMargin = Math.max(10, Math.min(28, line.left * 0.45));
    const colWidthCss = isCentered
      ? Math.min(maxW - 24, Math.max(line.width + 90, maxW * 0.72))
      : Math.max(line.width + 16, maxW - line.left - safeRightMargin, bodyRightCss - line.left + 8);

    return {
      id: `blk-${idx}`,
      lines: [line],
      left: line.left,
      top: line.top,
      width: line.width,
      height: line.height,
      lineStepCss: stepCss,
      pageWidthCss: maxW,
      bodyRightCss,
      isCentered,
      isJustifiedFullLine,
      isFlowParagraph: false,
      colWidthCss,
      pdfFontSize: line.pdfFontSize,
      fontProfile: line.fontProfile,
      pdfJsFontName: line.pdfJsFontName,
      fontKey: line.fontKey,
      horizScale: line.horizScale,
    };
  });

  return blocks;
}

function mergeAdjacentRuns(runs) {
  const out = [];
  for (const r of runs || []) {
    if (!r || typeof r.text !== 'string' || r.text.length === 0) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      Math.abs((prev.fontSize || 14) - (r.fontSize || 14)) < 0.05 &&
      (prev.colorHex || '#141414').toLowerCase() === (r.colorHex || '#141414').toLowerCase() &&
      (prev.fontKey || 'auto') === (r.fontKey || 'auto') &&
      (prev.originalFontName || '') === (r.originalFontName || '') &&
      Boolean(prev._customColor) === Boolean(r._customColor) &&
      Boolean(prev._customSize) === Boolean(r._customSize) &&
      Boolean(prev._customFont) === Boolean(r._customFont)
    ) {
      prev.text += r.text;
    } else {
      out.push({
        ...r,
        text: r.text,
        fontSize: r.fontSize,
        colorHex: r.colorHex,
        fontKey: r.fontKey,
      });
    }
  }
  return out;
}

function applyStyleToRunRange(runs, start, end, styleDelta) {
  const result = [];
  let pos = 0;
  for (const run of runs) {
    const len = run.text.length;
    const rStart = pos;
    const rEnd = pos + len;
    pos = rEnd;

    if (rEnd <= start || rStart >= end) {
      result.push({ ...run });
      continue;
    }

    const cutA = Math.max(0, start - rStart);
    const cutB = Math.min(len, end - rStart);

    if (cutA > 0) {
      result.push({ ...run, text: run.text.slice(0, cutA) });
    }
    if (cutB > cutA) {
      result.push({
        ...run,
        ...styleDelta,
        text: run.text.slice(cutA, cutB),
      });
    }
    if (cutB < len) {
      result.push({ ...run, text: run.text.slice(cutB) });
    }
  }
  return mergeAdjacentRuns(result);
}

/**
 * Compute exact text-node character offsets inside `editorEl` (100% consistent across multi-line divs!).
 */
function getEditorSelectionOffsets(editorEl) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editorEl.contains(range.startContainer) || !editorEl.contains(range.endContainer)) {
    return null;
  }

  const offsetFor = (targetNode, targetOffset) => {
    if (targetNode.nodeType === Node.TEXT_NODE) {
      const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
      let pos = 0;
      let n;
      while ((n = walker.nextNode())) {
        if (n === targetNode) return pos + Math.min(targetOffset, n.nodeValue.length);
        pos += n.nodeValue.length;
      }
      return pos;
    }
    // Element container: count text inside preceding child nodes up to targetOffset
    const preRange = document.createRange();
    preRange.setStart(editorEl, 0);
    preRange.setEnd(targetNode, targetOffset);
    const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
    let pos = 0;
    let n;
    while ((n = walker.nextNode())) {
      if (preRange.intersectsNode(n)) {
        // Check if text node is strictly before target boundary
        const cmp = preRange.comparePoint(n, n.nodeValue.length);
        if (cmp <= 0) pos += n.nodeValue.length;
      }
    }
    return pos;
  };

  const a = offsetFor(range.startContainer, range.startOffset);
  const b = offsetFor(range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function restoreEditorSelectionOffsets(editorEl, start, end) {
  const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
  let node;
  let pos = 0;
  let startNode = null;
  let startOff = 0;
  let endNode = null;
  let endOff = 0;
  let lastTextNode = null;

  while ((node = walker.nextNode())) {
    lastTextNode = node;
    const len = node.nodeValue.length;
    if (!startNode && start <= pos + len) {
      startNode = node;
      startOff = Math.max(0, start - pos);
    }
    if (!endNode && end <= pos + len) {
      endNode = node;
      endOff = Math.max(0, end - pos);
      break;
    }
    pos += len;
  }

  if (!startNode && lastTextNode) {
    startNode = lastTextNode;
    startOff = lastTextNode.nodeValue.length;
  }
  if (!endNode && lastTextNode) {
    endNode = lastTextNode;
    endOff = lastTextNode.nodeValue.length;
  }

  if (!startNode || !endNode) return;
  try {
    const range = document.createRange();
    range.setStart(startNode, startOff);
    range.setEnd(endNode, endOff);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // ignore
  }
}

function extractRunsFromContainer(containerEl, stopEl, baseRun) {
  const rawRuns = [];
  const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    // Normalize contentEditable NBSP (\u00A0) to standard ASCII space (' ') so fonts & diffs never fail!
    const cleanText = (node.nodeValue || '')
      .replace(/[\r\n]+/g, '')
      .replace(/[\u00a0\u202f\u2007]/g, ' ');
    if (!cleanText.length) continue;

    let el = node.parentElement;
    let fontSize = baseRun.fontSize;
    let colorHex = baseRun.colorHex;
    let fontKey = baseRun.fontKey;
    let originalFontName = baseRun.originalFontName || '';
    let customColor = false;
    let customSize = false;
    let customFont = false;
    const found = new Set();

    while (el && el !== stopEl) {
      if (el.dataset?.pdfSize && !found.has('size')) {
        const parsed = parseFloat(el.dataset.pdfSize);
        if (Number.isFinite(parsed) && parsed >= 4) { fontSize = parsed; found.add('size'); }
      }
      if (el.dataset?.pdfColor && !found.has('color')) { colorHex = el.dataset.pdfColor; found.add('color'); }
      if (el.dataset?.pdfFont && !found.has('font')) { fontKey = el.dataset.pdfFont; found.add('font'); }
      if (el.dataset?.pdfOriginalFont && !found.has('original')) {
        originalFontName = el.dataset.pdfOriginalFont; found.add('original');
      }
      if (el.dataset?.pdfCustomColor === '1') customColor = true;
      if (el.dataset?.pdfCustomSize === '1') customSize = true;
      if (el.dataset?.pdfCustomFont === '1') customFont = true;
      el = el.parentElement;
    }

    const runObj = { text: cleanText, fontSize, colorHex, fontKey, originalFontName };
    if (customColor) runObj._customColor = true;
    if (customSize) runObj._customSize = true;
    if (customFont) runObj._customFont = true;
    rawRuns.push(runObj);
  }
  return mergeAdjacentRuns(rawRuns);
}

/**
 * Extract an array of lines (each line = array of styled runs) from a multi-line contenteditable block.
 */
function extractLinesRunsFromBlockEditor(editorEl, baseRun) {
  const linesOut = [];
  let looseRuns = [];

  const flushLoose = () => {
    if (looseRuns.length) {
      linesOut.push(mergeAdjacentRuns(looseRuns));
      looseRuns = [];
    }
  };

  for (const child of Array.from(editorEl.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'DIV' || child.tagName === 'P')) {
      flushLoose();
      linesOut.push(extractRunsFromContainer(child, editorEl, baseRun));
    } else if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') {
      flushLoose();
      linesOut.push([]);
    } else if (child.nodeType === Node.TEXT_NODE) {
      const txt = (child.nodeValue || '').replace(/[\r\n]+/g, '').replace(/[\u00a0\u202f\u2007]/g, ' ');
      if (txt.length) looseRuns.push({ text: txt, ...baseRun });
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      looseRuns.push(...extractRunsFromContainer(child, editorEl, baseRun));
    }
  }
  flushLoose();

  if (!linesOut.length) linesOut.push([]);
  return linesOut;
}

function linesRunsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const la = a[i] || [];
    const lb = b[i] || [];
    if (la.length !== lb.length) return false;
    for (let j = 0; j < la.length; j++) {
      if (
        la[j].text !== lb[j].text ||
        Math.abs((la[j].fontSize || 14) - (lb[j].fontSize || 14)) >= 0.05 ||
        (la[j].colorHex || '').toLowerCase() !== (lb[j].colorHex || '').toLowerCase() ||
        (la[j].fontKey || 'auto') !== (lb[j].fontKey || 'auto') ||
        (la[j].originalFontName || '') !== (lb[j].originalFontName || '')
      ) {
        return false;
      }
    }
  }
  return true;
}

export class PdfDirectEditor {
  constructor(callbacks) {
    this.callbacks = callbacks;

    this.active = false;
    this.tool = 'edit-text'; // 'edit-text' | 'edit-page' | 'move' | 'add-text'

    this.pageBlocks = []; // Per-line states on the current page
    this.fullPageState = null; // Unified whole-page editor state when tool === 'edit-page'
    this.addedBlocks = []; // User-added "+ Shto tekst" blocks
    this.movedRegions = []; // User-moved image/graphic cutouts
    this.undoStack = []; // { type, id, snapshot }

    this.activeBlockState = null; // Currently focused blockState
    this._savedSelection = null;

    this.customFonts = new Map();
    this.selectedFontKey = 'auto';
    this.selectedFontSize = 14;
    this.selectedColor = 'auto';

    this.cacheDom();
    this.bindEvents();
    this.loadInstalledCustomFonts();
  }

  cacheDom() {
    this.el = {
      startChooser: document.getElementById('pdfEditStartChooser'),
      chooserCloseBtn: document.getElementById('pdfEditChooserCloseBtn'),
      toolbar: document.getElementById('pdfEditToolbar'),
      layer: document.getElementById('pdfDirectEditLayer'),
      modeEditBtn: document.getElementById('pdfEditModeReplaceBtn'),
      modeFullPageBtn: document.getElementById('pdfEditModeFullPageBtn'),
      modeMoveBtn: document.getElementById('pdfEditModeMoveBtn'),
      modeAddBtn: document.getElementById('pdfEditModeAddBtn'),
      fontSelect: document.getElementById('pdfEditFontSelect'),
      addFontBtn: document.getElementById('pdfEditAddFontBtn'),
      customFontInput: document.getElementById('pdfCustomFontInput'),
      sizeDecBtn: document.getElementById('pdfEditSizeDecBtn'),
      sizeInput: document.getElementById('pdfEditSizeInput'),
      sizeIncBtn: document.getElementById('pdfEditSizeIncBtn'),
      colorSelect: document.getElementById('pdfEditColorSelect'),
      undoBtn: document.getElementById('pdfEditUndoBtn'),
      patchCount: document.getElementById('pdfEditPatchCount'),
      downloadBtn: document.getElementById('pdfEditDownloadBtn'),
      cancelBtn: document.getElementById('pdfEditCancelBtn'),
      saveBtn: document.getElementById('pdfEditSaveBtn'),
      compareBtn: document.getElementById('pdfEditCompareBtn'),
      feedback: document.getElementById('pdfEditFeedback'),
    };
  }

  async loadInstalledCustomFonts() {
    try {
      const saved = await storage.getAllCustomFonts();
      for (const f of saved || []) {
        if (!f?.id || !f?.data) continue;
        const bytes = new Uint8Array(f.data);
        if (f.autoCached && f.cacheKey) {
          const cssFaceName = f.cssFaceName || `LibrotekaAuto_${f.cacheKey.replace(/[^a-z0-9]/gi, '_')}`;
          const parts = String(f.cacheKey).split(':');
          const weight = String(f.weight || parts[1] || '400');
          const style = f.style || parts[2] || 'normal';
          autoFontBytesCache.set(f.cacheKey, { bytes, cssFaceName, weight: Number(weight) || 400, style });
          registerCssFontFace(cssFaceName, bytes, { weight, style });
          continue;
        }
        const cssFaceName = `LibrotekaCustom_${f.id.replace(/[^a-zA-Z0-9]/g, '')}`;
        this.customFonts.set(f.id, { id: f.id, name: f.name, cssFaceName, bytes });
        registerCssFontFace(cssFaceName, bytes);
      }
      this.refreshFontSelectOptions();
    } catch {
      // ignore if IndexedDB not ready yet
    }
  }

  refreshFontSelectOptions() {
    const sel = this.el.fontSelect;
    if (!sel) return;
    const prev = sel.value || this.selectedFontKey;
    sel.innerHTML = '';

    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Origjinali (Auto)';
    sel.appendChild(autoOpt);

    for (const [key, spec] of Object.entries(BUILTIN_FONTS)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = spec.label;
      sel.appendChild(opt);
    }

    if (this.customFonts.size > 0) {
      const group = document.createElement('optgroup');
      group.label = 'Fontet e instaluara';
      for (const f of this.customFonts.values()) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name;
        group.appendChild(opt);
      }
      sel.appendChild(group);
    }

    const exists = Array.from(sel.options).some((o) => o.value === prev);
    sel.value = exists ? prev : 'auto';
    this.selectedFontKey = sel.value;
  }

  getFontVisualStyle(fontKey, blockCtx = null) {
    if (fontKey === 'auto' && blockCtx) {
      const prof = blockCtx.fontProfile || {};
      const detKey = prof.isMono
        ? 'mono'
        : prof.isSerif
          ? 'serif'
          : prof.isBold
            ? 'sans-bold'
            : blockCtx.detectedFontKey || 'sans';
      const fallbackSpec = BUILTIN_FONTS[detKey] || BUILTIN_FONTS.sans;
      const embFace = blockCtx.embeddedCssFaceName ? `"${blockCtx.embeddedCssFaceName}", ` : '';
      const autoFace = blockCtx.autoCssFaceName ? `"${blockCtx.autoCssFaceName}", ` : '';
      const stdCss = prof.isMono
        ? '"Courier New", Courier, monospace'
        : prof.isSerif
          ? '"Times New Roman", Times, Georgia, serif'
          : 'Helvetica, Arial, sans-serif';
      return {
        cssFamily: `${embFace}${autoFace}${stdCss}, ${fallbackSpec.cssFamily}`,
        cssWeight: prof.isBold ? '700' : '400',
        cssStyle: prof.isItalic ? 'italic' : 'normal',
      };
    }
    if (this.customFonts.has(fontKey)) {
      const cf = this.customFonts.get(fontKey);
      return { cssFamily: `"${cf.cssFaceName}", sans-serif`, cssWeight: '400', cssStyle: 'normal' };
    }
    const spec = BUILTIN_FONTS[fontKey] || BUILTIN_FONTS.sans;
    return { cssFamily: spec.cssFamily, cssWeight: spec.cssWeight, cssStyle: 'normal' };
  }

  async installCustomFontFile(file) {
    if (!file) return;
    if (!/\.(ttf|otf)$/i.test(file.name)) {
      this.callbacks.notify('Zgjidh një skedar fonti .ttf ose .otf.', 'error');
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const cleanName = file.name.replace(/\.(ttf|otf)$/i, '').replace(/[_-]+/g, ' ').trim();
      const id = `cf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const cssFaceName = `LibrotekaCustom_${id.replace(/[^a-zA-Z0-9]/g, '')}`;

      await storage.saveCustomFont({ id, name: cleanName, data: buf });
      this.customFonts.set(id, { id, name: cleanName, cssFaceName, bytes });
      await registerCssFontFace(cssFaceName, bytes);

      this.selectedFontKey = id;
      this.refreshFontSelectOptions();
      if (this.el.fontSelect) this.el.fontSelect.value = id;

      if (this.activeBlockState) {
        this.applyStyleToActiveBlock({ fontKey: id });
      }
      this.el.feedback.hidden = false;
      this.el.feedback.textContent = `Fonti “${cleanName}” u shtua. Kontrollo pamjen përpara se ta ruash PDF-në.`;

      this.callbacks.notify(`Fonti "${cleanName}" u instalua dhe është gati për PDF!`, 'success');
    } catch (err) {
      this.callbacks.notify(`Nuk u instalua fonti: ${err.message}`, 'error');
    }
  }

  getActiveBaseRun(state) {
    return {
      fontSize: state?.pdfFontSize || this.selectedFontSize || 14,
      colorHex: state?.inkHex || '#141414',
      fontKey: state?.fontKey || 'auto',
      originalFontName: state?.pdfJsFontName || '',
    };
  }

  /**
   * Lazily sample exact background RGB, ink RGB, visualAscentPdf & live previewScale from #pdfCanvas.
   */
  ensureBlockMetricsSampled(state) {
    if (state.metricsSampled) return;
    state.metricsSampled = true;

    const ctx = this.callbacks.getCurrentContext();
    if (!ctx?.viewport) return;
    const maxW = ctx.cropTransform?.displayWidth || ctx.viewport.width;
    const maxH = ctx.cropTransform?.displayHeight || ctx.viewport.height;

    const firstLine = state.origLines?.[0];
    const sampled = sampleLineMetricsFromCanvas(
      ctx.canvas,
      state.origLeft,
      state.origTop,
      state.origWidth,
      state.origHeight,
      firstLine ? firstLine.baselineY : state.origTop + state.origHeight * 0.8,
      maxW,
      maxH,
      ctx.viewport.scale
    );

    state.bgHex = sampled.bgHex;
    state.inkHex = sampled.inkHex;
    state.originalInkHex = sampled.inkHex;
    state.visualAscentPdf = sampled.visualAscentPdf;

    // Update untouched runs with the newly sampled true ink color
    for (const lineRuns of state.originalLinesRuns || []) {
      for (const r of lineRuns) r.colorHex = sampled.inkHex;
    }
    for (const lineRuns of state.currentLinesRuns || []) {
      for (const r of lineRuns) {
        if (!r._customColor) r.colorHex = sampled.inkHex;
      }
    }

    // Keep true 1:1 original vertical & horizontal font size (never shrink live preview font!)
    state.previewScale = 1;
    this.syncBlockLiveWordSpacing(state, ctx.viewport.scale);

    if (state.ghostEl) {
      state.ghostEl.style.backgroundColor = state.bgHex;
    }
    if (state.wrapEl) {
      state.wrapEl.style.setProperty('--block-bg', state.bgHex);
      state.wrapEl.style.setProperty('--block-ink', state.inkHex);
    }
  }

  /**
   * Preserve exact horizontal word spacing of justified/spaced book lines in live preview
   * so clicking or typing a letter never makes the words bunch/collapse leftward!
   */
  syncBlockLiveWordSpacing(state, viewportScale) {
    if (!state?.editorEl || state.isAdded || state.isCentered) return;
    const origLine = state.origLines?.[0];
    if (!origLine || state.origWidth < 20) return;

    const currentText = (state.currentLinesRuns?.[0] || []).map((r) => r.text).join('');
    const textToFit = currentText || origLine.text || '';
    const spaceCount = (textToFit.match(/ /g) || []).length;
    if (spaceCount < 1) {
      state.editorEl.style.wordSpacing = '0px';
      return;
    }

    try {
      if (!previewMeasureCtx) {
        previewMeasureCtx = document.createElement('canvas').getContext('2d');
      }
      const st = this.getFontVisualStyle(state.fontKey || 'auto', state);
      const fontPx = (state.pdfFontSize || origLine.pdfFontSize || 12) * (viewportScale || 1);
      const stylePrefix = st.cssStyle === 'italic' ? 'italic ' : '';
      previewMeasureCtx.font = `${stylePrefix}${st.cssWeight || '400'} ${fontPx}px ${st.cssFamily}`;

      const origSpaces = (origLine.text.match(/ /g) || []).length;
      const origNatW = previewMeasureCtx.measureText(origLine.text).width;
      const origSlack = state.origWidth - origNatW;
      const origPerSpace = origSpaces > 0 ? origSlack / origSpaces : 0;

      // If this line was justified/stretched (or slightly tightened) in the book, preserve its target layout!
      let wsPx = 0;
      if (state.isJustifiedFullLine || Math.abs(origPerSpace) > 0.35) {
        if (state.isJustifiedFullLine && spaceCount >= 2) {
          const curNatW = previewMeasureCtx.measureText(textToFit).width;
          const neededPerSpace = (state.origWidth - curNatW) / spaceCount;
          if (neededPerSpace >= -fontPx * 0.14 && neededPerSpace <= fontPx * 1.45) {
            wsPx = neededPerSpace;
          } else {
            wsPx = Math.max(-fontPx * 0.14, Math.min(fontPx * 1.2, origPerSpace));
          }
        } else {
          wsPx = Math.max(-fontPx * 0.14, Math.min(fontPx * 1.2, origPerSpace));
        }
      }
      state.editorEl.style.wordSpacing = Math.abs(wsPx) > 0.15 ? `${wsPx.toFixed(2)}px` : '0px';
    } catch {
      // ignore measurement error
    }
  }

  renderBlockLinesIntoEditor(editorEl, linesRuns, state, viewportScale) {
    editorEl.innerHTML = '';
    const pScale = state?.previewScale || 1;
    const safeLines = linesRuns && linesRuns.length ? linesRuns : [[]];

    safeLines.forEach((lineRuns, lineIdx) => {
      const div = document.createElement('div');
      div.className = 'pdf-block-line';
      const origLine = !state.isFlowParagraph ? state.origLines?.[lineIdx] : null;
      if (state.isFlowParagraph && lineIdx === 0 && state.origLines?.length > 1) {
        const firstIndent = Math.max(0, (state.origLines[0]?.left || state.origLeft) - state.origLeft);
        if (firstIndent > 1.5) div.style.textIndent = `${firstIndent.toFixed(1)}px`;
      } else if (origLine && state.origLines.length > 1) {
        div.style.minHeight = `${Math.max(10, state.lineStepCss).toFixed(1)}px`;
        const indentPx = Math.max(0, origLine.left - state.origLeft);
        if (indentPx > 1) div.style.paddingLeft = `${indentPx.toFixed(1)}px`;
      }

      if (!lineRuns || !lineRuns.length) {
        div.appendChild(document.createElement('br'));
      } else {
        for (const run of lineRuns) {
          const span = document.createElement('span');
          const fontContext = state.fontContexts?.[run.originalFontName] || state;
          const st = this.getFontVisualStyle(run.fontKey || 'auto', fontContext);
          span.dataset.pdfSize = String(run.fontSize);
          span.dataset.pdfColor = run.colorHex;
          span.dataset.pdfFont = run.fontKey || 'auto';
          span.dataset.pdfOriginalFont = run.originalFontName || '';
          if (run._customColor) span.dataset.pdfCustomColor = '1';
          if (run._customSize) span.dataset.pdfCustomSize = '1';
          if (run._customFont) span.dataset.pdfCustomFont = '1';
          span.style.fontFamily = st.cssFamily;
          span.style.fontWeight = st.cssWeight;
          span.style.fontStyle = st.cssStyle;
          span.style.fontSize = `${(run.fontSize * viewportScale * pScale).toFixed(2)}px`;
          span.style.color = run.colorHex;
          span.style.verticalAlign = 'baseline';
          span.textContent = run.text;
          div.appendChild(span);
        }
      }
      editorEl.appendChild(div);
    });
  }

  syncBlockStateFromDom(state, pushUndoIfFirst = true) {
    if (!state?.editorEl) return;
    if (state.isFullPage) {
      this.syncFullPageStateFromDom(pushUndoIfFirst);
      return;
    }
    this.ensureBlockMetricsSampled(state);

    const baseRun = this.getActiveBaseRun(state);
    const extracted = extractLinesRunsFromBlockEditor(state.editorEl, baseRun);
    const wasModified = state.modified;

    if (state.isAdded) {
      state.currentLinesRuns = extracted;
      state.modified = extracted.some((lr) => lr.some((r) => r.text.trim().length > 0));
    } else {
      const prevSnapshot = state.currentLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
      state.currentLinesRuns = extracted;
      state.modified = !linesRunsEqual(extracted, state.originalLinesRuns);
      if (pushUndoIfFirst && !wasModified && state.modified) {
        this.undoStack.push({
          type: 'block-edit',
          blockId: state.id,
          prevLinesRuns: prevSnapshot,
        });
      }
    }

    const ctx = this.callbacks.getCurrentContext();
    this.syncBlockLiveWordSpacing(state, ctx?.viewport?.scale || 1);
    this.applyBlockVisualState(state);
    this.updateBadge();
  }

  applyBlockVisualState(state) {
    if (!state?.wrapEl) return;
    const activeChange = state.modified || state.moved || state.isAdded;
    if (state.wrapEl) {
      state.wrapEl.classList.toggle('is-modified', activeChange);
      state.wrapEl.classList.toggle('is-moved', Boolean(state.moved));
      const baseLeft = Number.isFinite(state.wrapOrigLeft) ? state.wrapOrigLeft : state.origLeft;
      state.wrapEl.style.left = `${(baseLeft + state.offsetX).toFixed(1)}px`;
      state.wrapEl.style.top = `${(state.origTop + state.offsetY).toFixed(1)}px`;
    }

    if (state.ghostEl) {
      state.ghostEl.hidden = !activeChange || state.isAdded;
      state.ghostEl.style.backgroundColor = state.bgHex || '#ffffff';
    }
    if (state.editorEl) {
      state.editorEl.style.backgroundColor = activeChange
        ? state.isAdded
          ? 'transparent'
          : state.bgHex || '#ffffff'
        : 'transparent';
    }
  }

  captureEditorSelection() {
    const state = this.activeBlockState;
    if (!state?.editorEl) return;
    const offsets = getEditorSelectionOffsets(state.editorEl);
    if (!offsets) return;
    this._savedSelection = offsets;

    const baseRun = this.getActiveBaseRun(state);
    const linesRuns = extractLinesRunsFromBlockEditor(state.editorEl, baseRun);
    const flatRuns = linesRuns.flat();
    const fullText = flatRuns.map((r) => r.text).join('');

    let pos = 0;
    let activeRun = flatRuns[0] || baseRun;
    for (const r of flatRuns) {
      if (
        offsets.start < pos + r.text.length ||
        (offsets.start === pos + r.text.length && r === flatRuns[flatRuns.length - 1])
      ) {
        activeRun = r;
        break;
      }
      pos += r.text.length;
    }

    if (activeRun && this.el.sizeInput && document.activeElement !== this.el.sizeInput) {
      this.selectedFontSize = activeRun.fontSize;
      this.el.sizeInput.value = String(Math.round(activeRun.fontSize * 10) / 10);
    }

    if (this.el.patchCount) {
      if (offsets.end > offsets.start && offsets.end - offsets.start < fullText.length) {
        const snippet = fullText.slice(offsets.start, offsets.end);
        const short = snippet.length > 14 ? `${snippet.slice(0, 14)}…` : snippet;
        this.el.patchCount.textContent = `Selektuar: "${short}"`;
      } else {
        this.updateBadge();
      }
    }
  }

  applyStyleToActiveBlock(styleDelta) {
    const state = this.activeBlockState;
    if (!state?.editorEl) return;
    const ctx = this.callbacks.getCurrentContext();
    if (!ctx?.viewport) return;

    if (state.isFullPage) {
      const activeIdx = Math.max(0, Math.min(state.activeLineIdx || 0, this.pageBlocks.length - 1));
      if (this.pageBlocks[activeIdx]) this.ensureBlockMetricsSampled(this.pageBlocks[activeIdx]);
    } else {
      this.ensureBlockMetricsSampled(state);
    }
    const editorEl = state.editorEl;
    const baseRun = this.getActiveBaseRun(state);
    const prevSnapshot = state.currentLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
    const linesRuns = extractLinesRunsFromBlockEditor(editorEl, baseRun);
    const totalLen = linesRuns.reduce(
      (sum, lr) => sum + lr.reduce((s, r) => s + r.text.length, 0),
      0
    );
    const liveSel = getEditorSelectionOffsets(editorEl);
    const sel = liveSel || this._savedSelection;

    const deltaMarked = { ...styleDelta };
    if (styleDelta.colorHex) deltaMarked._customColor = true;
    if (styleDelta.fontSize != null) deltaMarked._customSize = true;
    if (styleDelta.fontKey != null) deltaMarked._customFont = styleDelta.fontKey !== 'auto';

    let updatedLinesRuns;
    if (sel && sel.end > sel.start && sel.end <= totalLen && totalLen > 0) {
      // Partial selection (1 letter, 1 word, multiple lines, or Ctrl+A whole page!) -> style ONLY selected characters!
      let pos = 0;
      updatedLinesRuns = linesRuns.map((lr) => {
        const lineLen = lr.reduce((s, r) => s + r.text.length, 0);
        const lStart = pos;
        const lEnd = pos + lineLen;
        pos = lEnd;
        if (lEnd <= sel.start || lStart >= sel.end) return lr;
        return applyStyleToRunRange(
          lr,
          Math.max(0, sel.start - lStart),
          Math.min(lineLen, sel.end - lStart),
          deltaMarked
        );
      });

      if (state.isFullPage) {
        state.currentLinesRuns = updatedLinesRuns;
        this.renderFullPageLinesIntoDom(ctx.viewport.scale);
      } else {
        this.renderBlockLinesIntoEditor(editorEl, updatedLinesRuns, state, ctx.viewport.scale);
      }
      editorEl.focus();
      restoreEditorSelectionOffsets(editorEl, sel.start, sel.end);
      this._savedSelection = { start: sel.start, end: sel.end };
    } else if (state.isFullPage) {
      // No selection inside whole-page editor -> style ONLY the single line under the caret (never alter the whole page on click!)
      const targetLine = Math.max(0, Math.min(state.activeLineIdx || 0, linesRuns.length - 1));
      updatedLinesRuns = linesRuns.map((lr, idx) =>
        idx === targetLine ? lr.map((r) => ({ ...r, ...deltaMarked })) : lr
      );
      state.currentLinesRuns = updatedLinesRuns;
      this.renderFullPageLinesIntoDom(ctx.viewport.scale);
      if (sel) {
        editorEl.focus();
        restoreEditorSelectionOffsets(editorEl, sel.start, sel.end);
      }
    } else {
      // Whole 1-line block style update
      if (styleDelta.fontSize != null) state.pdfFontSize = styleDelta.fontSize;
      if (styleDelta.colorHex != null) state.inkHex = styleDelta.colorHex;
      if (styleDelta.fontKey != null) state.fontKey = styleDelta.fontKey;

      updatedLinesRuns = linesRuns.map((lr) => lr.map((r) => ({ ...r, ...deltaMarked })));
      this.renderBlockLinesIntoEditor(editorEl, updatedLinesRuns, state, ctx.viewport.scale);
      if (sel) {
        editorEl.focus();
        restoreEditorSelectionOffsets(editorEl, sel.start, sel.end);
      }
    }

    if (!state.isAdded) {
      this.undoStack.push({
        type: state.isFullPage ? 'fullpage-edit' : 'block-edit',
        blockId: state.id,
        prevLinesRuns: prevSnapshot,
      });
    }
    this.syncBlockStateFromDom(state, false);
    this.captureEditorSelection();
  }

  adjustSelectedSize(delta) {
    const cur = parseFloat(this.el.sizeInput?.value) || this.selectedFontSize || 14;
    const next = Math.max(6, Math.min(72, Math.round((cur + delta) * 10) / 10));
    this.selectedFontSize = next;
    if (this.el.sizeInput) this.el.sizeInput.value = String(next);
    if (this.activeBlockState) {
      this.applyStyleToActiveBlock({ fontSize: next });
    }
  }

  getChangedCount() {
    let cnt = 0;
    if (this.tool === 'edit-page' && this.fullPageState) {
      cnt += this.fullPageState.modifiedLineCount || 0;
    } else {
      for (const b of this.pageBlocks) {
        if (b.modified || b.moved) cnt++;
      }
    }
    for (const a of this.addedBlocks) {
      if (a.modified) cnt++;
    }
    cnt += this.movedRegions.length;
    return cnt;
  }

  updateBadge() {
    const cnt = this.getChangedCount();
    this.el.cancelBtn.textContent = cnt > 0 ? 'Hidh ndryshimet' : 'Mbyll';
    if (this.el.patchCount) {
      if (cnt > 0) {
        this.el.patchCount.textContent = `${cnt} ndryshim${cnt === 1 ? '' : 'e'}`;
      } else if (this.tool === 'edit-page') {
        this.el.patchCount.textContent = 'Krejt faqja gati';
      } else if (this.tool === 'move') {
        this.el.patchCount.textContent = 'Zvarrit tekst ose imazh';
      } else if (this.tool === 'add-text') {
        this.el.patchCount.textContent = 'Kliko për tekst të ri';
      } else {
        this.el.patchCount.textContent = 'Kliko fjalën/rreshtin';
      }
    }
    if (this.el.undoBtn) this.el.undoBtn.disabled = this.undoStack.length === 0;
    if (this.el.saveBtn) this.el.saveBtn.disabled = cnt === 0;
  }

  isChooserOpen() {
    return Boolean(this.el.startChooser && !this.el.startChooser.hidden);
  }

  toggleStartChooser() {
    if (!this.el.startChooser) {
      this.open('edit-text');
      return true;
    }
    const willOpen = this.el.startChooser.hidden;
    this.el.startChooser.hidden = !willOpen;
    return willOpen;
  }

  hideStartChooser() {
    if (this.el.startChooser) this.el.startChooser.hidden = true;
  }

  bindEvents() {
    window.addEventListener('beforeunload', (event) => {
      if (this.active && this.getChangedCount() && !this.applyingSavedPdf) {
        event.preventDefault(); event.returnValue = '';
      }
    });
    this.el.chooserCloseBtn?.addEventListener('click', () => {
      this.hideStartChooser();
      this.callbacks.onExit?.();
    });
    this.el.startChooser?.querySelectorAll('[data-edit-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.editChoice || 'edit-text';
        this.hideStartChooser();
        this.callbacks.onModeChosen?.(mode);
      });
    });
    this.el.toolbar.querySelector('.pdf-edit-mode-options')?.addEventListener('click', (event) => {
      if (event.target.closest('button')) {
        const det = this.el.toolbar.querySelector('details');
        if (det) det.open = false;
      }
    });
    this.el.compareBtn.addEventListener('click', () => this.toggleOriginalPreview());
    this.el.modeEditBtn?.addEventListener('click', () => this.setTool('edit-text'));
    this.el.modeFullPageBtn?.addEventListener('click', () => this.setTool('edit-page'));
    this.el.modeMoveBtn?.addEventListener('click', () => this.setTool('move'));
    this.el.modeAddBtn?.addEventListener('click', () => this.setTool('add-text'));

    this.el.addFontBtn?.addEventListener('click', () => this.el.customFontInput?.click());
    this.el.customFontInput?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) {
        this.installCustomFontFile(e.target.files[0]);
        e.target.value = '';
      }
    });

    this.el.sizeDecBtn?.addEventListener('mousedown', (e) => e.preventDefault());
    this.el.sizeIncBtn?.addEventListener('mousedown', (e) => e.preventDefault());
    this.el.sizeDecBtn?.addEventListener('click', () => this.adjustSelectedSize(-1));
    this.el.sizeIncBtn?.addEventListener('click', () => this.adjustSelectedSize(1));

    this.el.fontSelect?.addEventListener('change', () => {
      this.el.feedback.hidden = true;
      if (this.previewingOriginal) this.toggleOriginalPreview();
      this.selectedFontKey = this.el.fontSelect.value;
      if (this.selectedFontKey in BUILTIN_FONTS) {
        const faceMap = {
          sans: 'LibrotekaDejaVuSans',
          'sans-bold': 'LibrotekaDejaVuSansBold',
          serif: 'LibrotekaDejaVuSerif',
          mono: 'LibrotekaDejaVuMono',
        };
        fetchBuiltinFontBytes(this.selectedFontKey)
          .then((b) => registerCssFontFace(faceMap[this.selectedFontKey], b))
          .catch(() => {});
      }
      if (this.activeBlockState) {
        this.applyStyleToActiveBlock({ fontKey: this.selectedFontKey });
      }
    });

    const applySizeFromInput = () => {
      const val = Math.max(6, Math.min(72, parseFloat(this.el.sizeInput.value) || 14));
      this.selectedFontSize = val;
      this.el.sizeInput.value = String(val);
      if (this.activeBlockState) {
        this.applyStyleToActiveBlock({ fontSize: val });
      }
    };
    this.el.sizeInput?.addEventListener('change', () => {
      setTimeout(() => applySizeFromInput(), 0);
    });
    this.el.sizeInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        setTimeout(() => applySizeFromInput(), 0);
      }
    });

    this.el.colorSelect?.addEventListener('change', () => {
      this.selectedColor = this.el.colorSelect.value;
      if (this.activeBlockState) {
        const resolved =
          this.selectedColor === 'auto'
            ? this.activeBlockState.originalInkHex || '#141414'
            : this.selectedColor;
        this.applyStyleToActiveBlock({ colorHex: resolved });
      }
    });

    document.addEventListener('selectionchange', () => {
      if (this.active && this.activeBlockState?.editorEl) {
        this.captureEditorSelection();
      }
    });

    this.el.undoBtn?.addEventListener('click', () => this.performUndo());
    this.el.cancelBtn?.addEventListener('click', () => this.close());
    this.el.saveBtn?.addEventListener('click', () => this.saveToPdf());
    this.el.downloadBtn?.addEventListener('click', () => this.downloadCurrentPdf());

    // Layer pointer handler:
    //  - In 'add-text' mode: clicking empty space creates a new live editable & draggable text block
    //  - In 'move' mode: dragging on non-text area (image/logo/diagram) draws a marquee & lifts a movable PNG cutout!
    this.el.layer?.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (e.target !== this.el.layer) return;

      if (this.tool === 'add-text') {
        this.spawnAddedTextBlock(e);
      } else if (this.tool === 'move') {
        this.startRegionMarquee(e);
      }
    });
  }

  performUndo() {
    const action = this.undoStack.pop();
    if (!action) return;
    const ctx = this.callbacks.getCurrentContext();
    const scale = ctx?.viewport?.scale || 1;

    if (action.type === 'fullpage-edit') {
      if (this.fullPageState && this.fullPageState.editorEl) {
        this.fullPageState.currentLinesRuns = action.prevLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
        this.renderFullPageLinesIntoDom(scale);
        this.syncFullPageStateFromDom(false);
      }
    } else if (action.type === 'block-edit') {
      const state = this.pageBlocks.find((b) => b.id === action.blockId);
      if (state && state.editorEl) {
        state.currentLinesRuns = action.prevLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
        state.modified = !linesRunsEqual(state.currentLinesRuns, state.originalLinesRuns);
        this.renderBlockLinesIntoEditor(state.editorEl, state.currentLinesRuns, state, scale);
        this.applyBlockVisualState(state);
      }
    } else if (action.type === 'block-move') {
      const state =
        this.pageBlocks.find((b) => b.id === action.blockId) ||
        this.addedBlocks.find((b) => b.id === action.blockId);
      if (state) {
        state.offsetX = action.prevOffsetX;
        state.offsetY = action.prevOffsetY;
        state.moved = Math.hypot(state.offsetX, state.offsetY) > 1;
        this.applyBlockVisualState(state);
      }
    } else if (action.type === 'added-block') {
      const idx = this.addedBlocks.findIndex((b) => b.id === action.blockId);
      if (idx !== -1) {
        const [removed] = this.addedBlocks.splice(idx, 1);
        removed.wrapEl?.remove();
        if (this.activeBlockState === removed) this.activeBlockState = null;
      }
    } else if (action.type === 'region-add') {
      const idx = this.movedRegions.findIndex((r) => r.id === action.regionId);
      if (idx !== -1) {
        const [removed] = this.movedRegions.splice(idx, 1);
        removed.ghostEl?.remove();
        removed.dragEl?.remove();
      }
    } else if (action.type === 'region-move') {
      const reg = this.movedRegions.find((r) => r.id === action.regionId);
      if (reg) {
        reg.offsetX = action.prevOffsetX;
        reg.offsetY = action.prevOffsetY;
        if (reg.dragEl) {
          reg.dragEl.style.left = `${(reg.origLeft + reg.offsetX).toFixed(1)}px`;
          reg.dragEl.style.top = `${(reg.origTop + reg.offsetY).toFixed(1)}px`;
        }
      }
    }

    this.updateBadge();
  }

  open(initialTool = 'edit-text') {
    this.hideStartChooser();
    this.active = true;
    this.tool = initialTool || 'edit-text';
    this.pageBlocks = [];
    this.fullPageState = null;
    this.addedBlocks = [];
    this.movedRegions = [];
    this.undoStack = [];
    this.activeBlockState = null;
    this._savedSelection = null;

    this.el.toolbar.hidden = false;
    this.previewingOriginal = false;
    this.el.layer.style.visibility = '';
    this.el.compareBtn.textContent = 'Shiko origjinalin';
    this.el.compareBtn.setAttribute('aria-pressed', 'false');
    this.el.feedback.hidden = false;
    this.el.feedback.setAttribute('role', 'status');
    this.el.feedback.textContent =
      this.tool === 'edit-page'
        ? 'Editim i krejt faqes aktiv: pamja origjinale ruhet dhe ndryshon vetëm teksti që shkruan.'
        : 'Kliko vetëm fjalën ose rreshtin që dëshiron të ndryshosh — pjesa tjetër nuk preket.';
    this.el.layer.hidden = false;
    this.refreshFontSelectOptions();
    if (this.el.colorSelect) {
      this.el.colorSelect.value = 'auto';
      this.selectedColor = 'auto';
    }
    this.setTool(this.tool, false);
    this.renderOverlay();

    fetchBuiltinFontBytes('sans')
      .then((b) => registerCssFontFace('LibrotekaDejaVuSans', b))
      .catch(() => {});
  }

  close() {
    this.hideStartChooser();
    this.active = false;
    this.pageBlocks = [];
    this.fullPageState = null;
    this.addedBlocks = [];
    this.movedRegions = [];
    this.undoStack = [];
    this.activeBlockState = null;
    this._savedSelection = null;
    this.el.toolbar.hidden = true;
    this.el.feedback.hidden = true;
    this.el.layer.style.visibility = '';
    this.previewingOriginal = false;
    this.el.layer.hidden = true;
    this.el.layer.innerHTML = '';
    this.callbacks.onExit?.();
  }

  closeInlineInput() {
    // Compatibility no-op called by reader.js on page navigation; blur active element cleanly
    if (this.activeBlockState?.editorEl) {
      this.activeBlockState.editorEl.blur();
    }
  }

  toggleOriginalPreview() {
    if (!this.active) return;
    this.previewingOriginal = !this.previewingOriginal;
    this.el.layer.style.visibility = this.previewingOriginal ? 'hidden' : '';
    this.el.compareBtn.textContent = this.previewingOriginal ? 'Shiko ndryshimet' : 'Shiko origjinalin';
    this.el.compareBtn.setAttribute('aria-pressed', String(this.previewingOriginal));
    this.el.feedback.hidden = false;
    this.el.feedback.textContent = this.previewingOriginal
      ? 'Po sheh faqen origjinale. Ndryshimet e tua ruhen në redaktor derisa të zgjedhësh “Ruaj në PDF”.'
      : 'Po sheh ndryshimet e tua. Skedari përditësohet vetëm kur zgjedh “Ruaj në PDF”.';
  }

  setTool(tool, keepBlocks = true) {
    const prevTool = this.tool;
    if (keepBlocks && this.active && prevTool !== tool) {
      if (this.activeBlockState) {
        this.syncBlockStateFromDom(this.activeBlockState, false);
      }
      const switchingFullPage = prevTool === 'edit-page' || tool === 'edit-page';
      if (switchingFullPage) {
        let carried = null;
        if (prevTool === 'edit-page' && this.fullPageState) {
          if (
            this.fullPageState.currentLinesRuns.length === this.pageBlocks.length &&
            !this.fullPageState.hasStructuralReflow
          ) {
            carried = this.fullPageState.currentLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
          } else if (this.fullPageState.modified) {
            const ok = window.confirm(
              'Ke shtuar ose bashkuar rreshta në modalitetin "Krejt faqen". Ruaji me "Ruaj në PDF" ose konfirmo për të kaluar pa ato ndryshime?'
            );
            if (!ok) return;
          }
        } else if (tool === 'edit-page' && this.pageBlocks.length) {
          carried = this.pageBlocks.map((b) => (b.currentLinesRuns?.[0] || []).map((r) => ({ ...r })));
        }

        this.tool = tool;
        this.el.modeEditBtn?.classList.toggle('active', tool === 'edit-text');
        this.el.modeFullPageBtn?.classList.toggle('active', tool === 'edit-page');
        this.el.modeMoveBtn?.classList.toggle('active', tool === 'move');
        this.el.modeAddBtn?.classList.toggle('active', tool === 'add-text');
        this.el.layer.classList.toggle('move-mode', tool === 'move');
        this.el.layer.classList.toggle('add-mode', tool === 'add-text');
        if (this.el.feedback) {
          this.el.feedback.hidden = false;
          this.el.feedback.textContent =
            tool === 'edit-page'
              ? 'Editim i krejt faqes aktiv: kliko kudo në faqe — pamja origjinale nuk ndryshon derisa të shkruash.'
              : 'Kliko vetëm fjalën ose rreshtin që dëshiron të ndryshosh — pjesa tjetër nuk preket.';
        }
        this.renderOverlay(carried);
        return;
      }
    }

    this.tool = tool;
    this.el.modeEditBtn?.classList.toggle('active', tool === 'edit-text');
    this.el.modeFullPageBtn?.classList.toggle('active', tool === 'edit-page');
    this.el.modeMoveBtn?.classList.toggle('active', tool === 'move');
    this.el.modeAddBtn?.classList.toggle('active', tool === 'add-text');
    this.el.layer.classList.toggle('move-mode', tool === 'move');
    this.el.layer.classList.toggle('add-mode', tool === 'add-text');

    // Toggle contentEditable when entering/leaving Move mode so dragging anywhere on a text block works cleanly!
    const editable = tool !== 'move';
    for (const blk of [...this.pageBlocks, ...this.addedBlocks]) {
      if (blk.editorEl) {
        blk.editorEl.contentEditable = editable ? 'true' : 'false';
      }
    }

    if (!keepBlocks) return;
    this.updateBadge();
  }

  /**
   * Render editable overlay in either surgical 1-line mode ('edit-text') or unified whole-page mode ('edit-page')!
   */
  renderOverlay(carriedLineRuns = null) {
    if (!this.active) return;
    const ctx = this.callbacks.getCurrentContext();
    const layer = this.el.layer;
    layer.innerHTML = '';
    this.pageBlocks = [];
    this.fullPageState = null;
    this.addedBlocks = [];
    this.movedRegions = [];
    this.undoStack = [];
    this.activeBlockState = null;

    if (!ctx?.viewport || !ctx?.textContent) {
      this.updateBadge();
      return;
    }

    const maxW = ctx.cropTransform?.displayWidth || ctx.viewport.width;
    const maxH = ctx.cropTransform?.displayHeight || ctx.viewport.height;
    layer.style.width = `${Math.floor(maxW)}px`;
    layer.style.height = `${Math.floor(maxH)}px`;

    const blocks = buildEditableBlocks(ctx.textContent, ctx.viewport, ctx.cropTransform, ctx.pdfPageObj);
    const frag = document.createDocumentFragment();

    for (let idx = 0; idx < blocks.length; idx++) {
      const blk = blocks[idx];
      const perLineRuns = blk.lines.map((ln) =>
        mergeAdjacentRuns(
          (ln.itemRuns && ln.itemRuns.length ? ln.itemRuns : [{ text: ln.text, pdfFontSize: ln.pdfFontSize }]).map(
            (ir) => ({
              text: ir.text,
              fontSize: ir.pdfFontSize,
              colorHex: '#141414',
              fontKey: 'auto',
              originalFontName: ir.pdfJsFontName || ln.pdfJsFontName || '',
            })
          )
        )
      );

      const initialLinesRuns = perLineRuns;
      const carriedForLine =
        Array.isArray(carriedLineRuns) && carriedLineRuns.length === blocks.length && carriedLineRuns[idx]
          ? [carriedLineRuns[idx].map((r) => ({ ...r }))]
          : null;

      const wrapOrigLeft = blk.isCentered
        ? Math.max(8, blk.left + blk.width / 2 - blk.colWidthCss / 2)
        : blk.left;

      const state = {
        id: blk.id,
        isAdded: false,
        isFlowParagraph: false,
        isCentered: Boolean(blk.isCentered),
        isJustifiedFullLine: Boolean(blk.isJustifiedFullLine),
        bodyRightCss: blk.bodyRightCss || maxW,
        colWidthCss: blk.colWidthCss || blk.width,
        pageWidthCss: blk.pageWidthCss || maxW,
        wrapOrigLeft,
        pageNum: ctx.pageNum,
        origLines: blk.lines,
        origLeft: blk.left,
        origTop: blk.top,
        origWidth: blk.width,
        origHeight: blk.height,
        lineStepCss: blk.lineStepCss,
        offsetX: 0,
        offsetY: 0,
        pdfFontSize: blk.pdfFontSize,
        originalFontSize: blk.pdfFontSize,
        fontProfile: blk.fontProfile,
        pdfJsFontName: blk.pdfJsFontName,
        fontContexts: Object.fromEntries(blk.lines.flatMap((line) => (line.itemRuns || []).map((run) => [
          run.pdfJsFontName, { ...run, originalFontSize: run.pdfFontSize, originalText: run.text },
        ]))),
        detectedFontKey: blk.fontKey,
        fontKey: 'auto',
        horizScale: blk.horizScale || 1,
        previewScale: 1,
        bgHex: '#ffffff',
        inkHex: '#141414',
        originalInkHex: '#141414',
        visualAscentPdf: 0,
        metricsSampled: false,
        modified: false,
        moved: false,
        originalLinesRuns: initialLinesRuns.map((lr) => lr.map((r) => ({ ...r }))),
        currentLinesRuns: (carriedForLine || initialLinesRuns).map((lr) => lr.map((r) => ({ ...r }))),
        ghostEl: null,
        wrapEl: null,
        editorEl: null,
      };
      state.modified = !linesRunsEqual(state.currentLinesRuns, state.originalLinesRuns);

      if (this.tool !== 'edit-page') {
        this.mountBlockDom(state, frag, ctx.viewport.scale);
        if (state.modified) {
          this.ensureBlockMetricsSampled(state);
          this.applyBlockVisualState(state);
        }
      }
      this.pageBlocks.push(state);
    }

    if (this.tool === 'edit-page') {
      this.mountFullPageDom(frag, ctx, maxW, maxH);
    }

    layer.appendChild(frag);
    if (this.tool === 'edit-page' && this.fullPageState) {
      this.syncFullPageStateFromDom(false);
    }
    this.updateBadge();
    this.warmUpAutoMatchedPageFonts();
  }

  /**
   * Mount ONE unified whole-page contentEditable directly over #pdfCanvas.
   * Untouched lines remain 100% transparent so clicking anywhere NEVER changes the page's appearance!
   */
  mountFullPageDom(parentContainer, ctx, maxW, maxH) {
    for (const ls of this.pageBlocks) {
      const ghost = document.createElement('div');
      ghost.className = 'pdf-block-ghost';
      ghost.hidden = true;
      ghost.style.left = `${(ls.origLeft - 2.0).toFixed(1)}px`;
      ghost.style.top = `${(ls.origTop - 1.0).toFixed(1)}px`;
      ghost.style.width = `${(ls.origWidth + 4.0).toFixed(1)}px`;
      ghost.style.height = `${(ls.origHeight + 2.0).toFixed(1)}px`;
      ls.ghostEl = ghost;
      parentContainer.appendChild(ghost);
    }

    const fullEditor = document.createElement('div');
    fullEditor.className = 'pdf-fullpage-editor';
    fullEditor.contentEditable = 'true';
    fullEditor.spellcheck = false;
    fullEditor.setAttribute('role', 'textbox');
    fullEditor.setAttribute('aria-multiline', 'true');
    fullEditor.setAttribute('aria-label', 'Edito krejt faqen PDF');
    fullEditor.style.minHeight = `${Math.floor(maxH)}px`;

    const refFirst = this.pageBlocks[0];
    const origLinesRuns = this.pageBlocks.length
      ? this.pageBlocks.map((b) => b.originalLinesRuns[0].map((r) => ({ ...r })))
      : [[]];
    const curLinesRuns = this.pageBlocks.length
      ? this.pageBlocks.map((b) => b.currentLinesRuns[0].map((r) => ({ ...r })))
      : [[]];

    this.fullPageState = {
      id: 'fullpage-editor',
      isFullPage: true,
      isAdded: false,
      pageNum: ctx.pageNum,
      pageWidthCss: maxW,
      pageHeightCss: maxH,
      activeLineIdx: 0,
      hasStructuralReflow: false,
      modified: false,
      modifiedLineCount: 0,
      pdfFontSize: refFirst?.pdfFontSize || 12,
      originalFontSize: refFirst?.pdfFontSize || 12,
      fontProfile: refFirst?.fontProfile || { fontKey: 'sans', isSerif: false, isBold: false, isItalic: false, isMono: false },
      pdfJsFontName: refFirst?.pdfJsFontName || '',
      detectedFontKey: refFirst?.detectedFontKey || 'sans',
      fontKey: 'auto',
      bgHex: '#ffffff',
      inkHex: '#141414',
      originalInkHex: '#141414',
      originalLinesRuns: origLinesRuns,
      currentLinesRuns: curLinesRuns,
      fontContexts: Object.assign({}, ...this.pageBlocks.map((b) => b.fontContexts || {})),
      editorEl: fullEditor,
    };

    this.renderFullPageLinesIntoDom(ctx.viewport.scale);
    parentContainer.appendChild(fullEditor);

    const syncActiveCaretLine = () => {
      this.activeBlockState = this.fullPageState;
      const sel = window.getSelection();
      const anchor = sel?.anchorNode;
      const lineDiv =
        anchor?.nodeType === 1
          ? anchor.closest?.('.pdf-fullpage-line')
          : anchor?.parentElement?.closest?.('.pdf-fullpage-line');
      if (lineDiv?.dataset?.origIdx != null) {
        const idx = Number(lineDiv.dataset.origIdx);
        const ls = this.pageBlocks[idx];
        if (ls) {
          this.fullPageState.activeLineIdx = idx;
          const wasSampled = ls.metricsSampled;
          this.ensureBlockMetricsSampled(ls);
          if (!wasSampled && !ls.modified) {
            for (const sp of lineDiv.querySelectorAll('span[data-pdf-size]')) {
              sp.dataset.pdfColor = ls.inkHex;
              sp.style.color = ls.inkHex;
            }
          }
          this.fullPageState.pdfFontSize = ls.pdfFontSize;
          this.fullPageState.originalInkHex = ls.originalInkHex;
          this.fullPageState.inkHex = ls.inkHex;
          this.fullPageState.bgHex = ls.bgHex;
          if (!this.customFonts.has(this.selectedFontKey)) {
            this.selectedFontKey = 'auto';
            if (this.el.fontSelect) this.el.fontSelect.value = 'auto';
          }
          if (this.el.sizeInput && document.activeElement !== this.el.sizeInput) {
            this.selectedFontSize = ls.pdfFontSize;
            this.el.sizeInput.value = String(Math.round(ls.pdfFontSize * 10) / 10);
          }
        }
      }
    };

    fullEditor.addEventListener('focus', syncActiveCaretLine);
    fullEditor.addEventListener('mouseup', () => {
      syncActiveCaretLine();
      this.captureEditorSelection();
    });
    fullEditor.addEventListener('keyup', (e) => {
      syncActiveCaretLine();
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Shift', 'Control', 'Alt', 'Meta', 'Escape'].includes(e.key)) {
        this.syncFullPageStateFromDom(true);
      }
      this.captureEditorSelection();
    });
    fullEditor.addEventListener('input', () => {
      this.syncFullPageStateFromDom(true);
    });
    fullEditor.addEventListener('compositionend', () => {
      this.syncFullPageStateFromDom(true);
    });
    fullEditor.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
      document.execCommand('insertText', false, text);
    });
    fullEditor.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') fullEditor.blur();
    });
  }

  computeWordSpacingForLineText(ls, textStr, viewportScale) {
    if (!ls || ls.isCentered || ls.origWidth < 20) return '0px';
    const origLine = ls.origLines?.[0];
    if (!origLine) return '0px';
    const spaceCount = (String(textStr || '').match(/ /g) || []).length;
    if (spaceCount < 1) return '0px';
    try {
      if (!previewMeasureCtx) {
        previewMeasureCtx = document.createElement('canvas').getContext('2d');
      }
      const st = this.getFontVisualStyle(ls.fontKey || 'auto', ls);
      const fontPx = (ls.pdfFontSize || origLine.pdfFontSize || 12) * (viewportScale || 1);
      const stylePrefix = st.cssStyle === 'italic' ? 'italic ' : '';
      previewMeasureCtx.font = `${stylePrefix}${st.cssWeight || '400'} ${fontPx}px ${st.cssFamily}`;

      const origSpaces = (origLine.text.match(/ /g) || []).length;
      const origNatW = previewMeasureCtx.measureText(origLine.text).width;
      const origPerSpace = origSpaces > 0 ? (ls.origWidth - origNatW) / origSpaces : 0;
      let wsPx = 0;
      if (ls.isJustifiedFullLine || Math.abs(origPerSpace) > 0.35) {
        if (ls.isJustifiedFullLine && spaceCount >= 2) {
          const curNatW = previewMeasureCtx.measureText(textStr).width;
          const needed = (ls.origWidth - curNatW) / spaceCount;
          wsPx =
            needed >= -fontPx * 0.14 && needed <= fontPx * 1.45
              ? needed
              : Math.max(-fontPx * 0.14, Math.min(fontPx * 1.2, origPerSpace));
        } else {
          wsPx = Math.max(-fontPx * 0.14, Math.min(fontPx * 1.2, origPerSpace));
        }
      }
      return Math.abs(wsPx) > 0.15 ? `${wsPx.toFixed(2)}px` : '0px';
    } catch {
      return '0px';
    }
  }

  renderFullPageLinesIntoDom(viewportScale) {
    const fp = this.fullPageState;
    if (!fp?.editorEl) return;
    const editorEl = fp.editorEl;
    editorEl.innerHTML = '';

    const N = this.pageBlocks.length;
    const linesRuns = fp.currentLinesRuns?.length ? fp.currentLinesRuns : [[]];
    const M = linesRuns.length;
    let prevBottom = 0;

    for (let d = 0; d < M; d++) {
      const lr = linesRuns[d] || [];
      const refLs = N > 0 ? this.pageBlocks[Math.min(d, N - 1)] : null;
      const exactLs = d < N && M === N ? this.pageBlocks[d] : null;
      const origLn = exactLs?.origLines?.[0] || (d < N ? this.pageBlocks[d].origLines?.[0] : null);

      const lineBoxH = origLn
        ? Math.max(10, Math.round(origLn.height * 100) / 100)
        : Math.max(14, Math.round((refLs?.lineStepCss || 18) * 100) / 100);
      const topCss = origLn
        ? origLn.top
        : prevBottom + Math.max(2, (refLs?.lineStepCss || lineBoxH) - lineBoxH);
      const marginTop = d === 0 && !origLn ? 36 : topCss - prevBottom;
      prevBottom = (d === 0 && !origLn ? 36 : topCss) + lineBoxH;

      const leftCss = origLn ? origLn.left : refLs?.origLeft || 40;
      const colW = Math.max(
        60,
        (exactLs ? exactLs.colWidthCss : refLs?.colWidthCss) || fp.pageWidthCss - leftCss - 24
      );

      const div = document.createElement('div');
      div.className = `pdf-block-line pdf-fullpage-line${exactLs?.isCentered ? ' is-centered' : ''}`;
      if (exactLs) div.dataset.origIdx = String(d);
      div.dataset.expectedH = String(lineBoxH);
      div.style.marginTop = `${marginTop.toFixed(2)}px`;
      div.style.marginLeft = `${leftCss.toFixed(2)}px`;
      div.style.width = `${colW.toFixed(1)}px`;
      div.style.lineHeight = `${lineBoxH.toFixed(2)}px`;
      div.style.minHeight = `${lineBoxH.toFixed(2)}px`;

      const refFontState = exactLs || refLs || fp;
      const baseSt = this.getFontVisualStyle(refFontState.fontKey || 'auto', refFontState);
      div.style.fontFamily = baseSt.cssFamily;
      div.style.fontWeight = baseSt.cssWeight;
      div.style.fontStyle = baseSt.cssStyle;
      div.style.fontSize = `${((refFontState.pdfFontSize || 12) * viewportScale).toFixed(2)}px`;

      if (!lr.length) {
        div.appendChild(document.createElement('br'));
      } else {
        for (const run of lr) {
          const span = document.createElement('span');
          const fontContext =
            refFontState.fontContexts?.[run.originalFontName] ||
            fp.fontContexts?.[run.originalFontName] ||
            refFontState;
          const st = this.getFontVisualStyle(run.fontKey || 'auto', fontContext);
          span.dataset.pdfSize = String(run.fontSize || refFontState.pdfFontSize || 12);
          span.dataset.pdfColor = run.colorHex || refFontState.inkHex || '#141414';
          span.dataset.pdfFont = run.fontKey || 'auto';
          span.dataset.pdfOriginalFont = run.originalFontName || '';
          if (run._customColor) span.dataset.pdfCustomColor = '1';
          if (run._customSize) span.dataset.pdfCustomSize = '1';
          if (run._customFont) span.dataset.pdfCustomFont = '1';
          span.style.fontFamily = st.cssFamily;
          span.style.fontWeight = st.cssWeight;
          span.style.fontStyle = st.cssStyle;
          span.style.fontSize = `${((run.fontSize || refFontState.pdfFontSize || 12) * viewportScale).toFixed(2)}px`;
          span.style.color = run.colorHex || refFontState.inkHex || '#141414';
          span.style.verticalAlign = 'baseline';
          span.textContent = run.text;
          div.appendChild(span);
        }
      }

      if (exactLs) {
        const plain = lr.map((r) => r.text).join('');
        div.style.wordSpacing = this.computeWordSpacingForLineText(exactLs, plain, viewportScale);
      }
      editorEl.appendChild(div);
    }
  }

  syncFullPageStateFromDom(pushUndoIfChanged = true) {
    const fp = this.fullPageState;
    if (!fp?.editorEl) return;
    const ctx = this.callbacks.getCurrentContext();
    const scale = ctx?.viewport?.scale || 1;

    const baseRun = this.getActiveBaseRun(this.pageBlocks[fp.activeLineIdx] || fp);
    const extracted = extractLinesRunsFromBlockEditor(fp.editorEl, baseRun);
    const prevSnapshot = fp.currentLinesRuns.map((lr) => lr.map((r) => ({ ...r })));
    const changedFromPrev = !linesRunsEqual(extracted, prevSnapshot);

    fp.currentLinesRuns = extracted;
    const N = this.pageBlocks.length;
    const M = extracted.length;

    const domDivs = Array.from(fp.editorEl.children).filter(
      (c) => c.tagName === 'DIV' || c.tagName === 'P'
    );

    const isOrigLineUnchanged = (curRuns, ls) => {
      const origPlain = (ls.origLines?.[0]?.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
      const curPlain = (curRuns || []).map((r) => r.text).join('').replace(/[\u00a0\u202f\u2007]/g, ' ');
      if (curPlain !== origPlain) return false;
      return !(curRuns || []).some(
        (r) =>
          Boolean(r._customColor) ||
          Boolean(r._customSize) ||
          Boolean(r._customFont) ||
          (r.fontKey && r.fontKey !== 'auto')
      );
    };

    // Structural reflow ONLY happens when user explicitly inserted or merged lines (M !== N)!
    // NEVER trigger structural full-page redraw when M === N (e.g. CSS line height / font differences on untouched lines)!
    let firstReflowIdx = Infinity;
    if (M !== N) {
      let topSame = 0;
      while (topSame < N && topSame < M && isOrigLineUnchanged(extracted[topSame], this.pageBlocks[topSame])) {
        topSame++;
      }
      firstReflowIdx = topSame;
    }

    fp.hasStructuralReflow = M !== N;
    let modifiedCount = 0;

    if (M === N) {
      for (let i = 0; i < N; i++) {
        const ls = this.pageBlocks[i];
        ls.currentLinesRuns = [extracted[i]];
        const lineDiff = !isOrigLineUnchanged(extracted[i], ls);
        ls.modified = lineDiff;
        const dEl = domDivs[i];
        if (lineDiff) {
          modifiedCount++;
          const wasSampled = ls.metricsSampled;
          this.ensureBlockMetricsSampled(ls);
          if (!wasSampled && dEl) {
            for (const sp of dEl.querySelectorAll('span[data-pdf-size]')) {
              if (!sp.dataset.pdfCustomColor) {
                sp.dataset.pdfColor = ls.inkHex;
                sp.style.color = ls.inkHex;
              }
            }
          }
          if (dEl) {
            dEl.classList.add('is-line-modified');
            dEl.classList.remove('is-reflowed-below');
            dEl.style.backgroundColor = ls.bgHex || '#ffffff';
            const plain = (extracted[i] || []).map((r) => r.text).join('');
            dEl.style.wordSpacing = this.computeWordSpacingForLineText(ls, plain, scale);
          }
          if (ls.ghostEl) {
            ls.ghostEl.style.backgroundColor = ls.bgHex || '#ffffff';
            ls.ghostEl.hidden = false;
          }
        } else {
          if (dEl) {
            dEl.classList.remove('is-line-modified', 'is-reflowed-below');
            dEl.style.backgroundColor = 'transparent';
            dEl.style.wordSpacing = this.computeWordSpacingForLineText(ls, ls.origLines[0]?.text || '', scale);
          }
          if (ls.ghostEl) ls.ghostEl.hidden = true;
        }
      }
    } else {
      // Structural multi-line edit (Enter / merged lines / wrapped paragraph expansion):
      // Keep lines 0 .. firstReflowIdx - 1 100% transparent original PDF; display reflowed lower lines cleanly!
      const safeTop = Math.min(firstReflowIdx, N, M);
      for (let i = 0; i < safeTop; i++) {
        const ls = this.pageBlocks[i];
        ls.currentLinesRuns = [extracted[i]];
        ls.modified = false;
        const dEl = domDivs[i];
        if (dEl) {
          dEl.classList.remove('is-line-modified', 'is-reflowed-below');
          dEl.style.backgroundColor = 'transparent';
        }
        if (ls.ghostEl) ls.ghostEl.hidden = true;
      }

      const refLs = this.pageBlocks[Math.min(safeTop, Math.max(0, N - 1))];
      if (refLs) this.ensureBlockMetricsSampled(refLs);
      const fallbackBg = refLs?.bgHex || '#ffffff';
      const fallbackInk = refLs?.inkHex || '#141414';

      for (let k = safeTop; k < N; k++) {
        const ls = this.pageBlocks[k];
        this.ensureBlockMetricsSampled(ls);
        ls.modified = true;
        if (ls.ghostEl) {
          ls.ghostEl.style.backgroundColor = ls.bgHex || fallbackBg;
          ls.ghostEl.hidden = false;
        }
      }

      let liveBotSame = 0;
      while (
        liveBotSame < N - safeTop &&
        liveBotSame < M - safeTop &&
        isOrigLineUnchanged(extracted[M - 1 - liveBotSame], this.pageBlocks[N - 1 - liveBotSame])
      ) {
        liveBotSame++;
      }

      for (let d = safeTop; d < domDivs.length; d++) {
        const dEl = domDivs[d];
        dEl.classList.remove('is-line-modified');
        dEl.classList.add('is-reflowed-below');
        dEl.style.backgroundColor = fallbackBg;
        const botOffset = M - d;
        const matchedBotLs = botOffset <= liveBotSame ? this.pageBlocks[N - botOffset] : null;
        dEl.style.wordSpacing = matchedBotLs
          ? this.computeWordSpacingForLineText(matchedBotLs, matchedBotLs.origLines[0]?.text || '', scale)
          : '0px';
        if (!dEl.style.marginLeft && refLs) {
          dEl.style.marginLeft = `${(refLs.origLeft || 40).toFixed(2)}px`;
          dEl.style.width = `${Math.max(60, refLs.colWidthCss || fp.pageWidthCss - 80).toFixed(1)}px`;
          dEl.style.lineHeight = `${Math.max(14, refLs.lineStepCss || 18).toFixed(2)}px`;
          dEl.style.marginTop = '2px';
        }
        for (const sp of dEl.querySelectorAll('span')) {
          if (!sp.style.color || sp.style.color === 'rgb(20, 20, 20)') {
            sp.style.color = fallbackInk;
          }
        }
      }

      const nonEmptyNew = extracted.some((lr) => lr.some((r) => r.text.trim().length > 0));
      modifiedCount = N > 0 ? Math.max(1, Math.abs(M - N) + (N - safeTop)) : nonEmptyNew ? 1 : 0;
    }

    const wasModified = fp.modified;
    fp.modified = modifiedCount > 0;
    fp.modifiedLineCount = modifiedCount;

    if (pushUndoIfChanged && changedFromPrev && (!wasModified ? fp.modified : true)) {
      const lastUndo = this.undoStack[this.undoStack.length - 1];
      const now = Date.now();
      if (!lastUndo || lastUndo.type !== 'fullpage-edit' || now - (lastUndo.ts || 0) > 900) {
        this.undoStack.push({
          type: 'fullpage-edit',
          blockId: fp.id,
          prevLinesRuns: prevSnapshot,
          ts: now,
        });
      }
    }

    this.updateBadge();
  }

  /**
   * 1. Extract & verify/repair the PDF's OWN embedded TrueType fonts (including /ToUnicode -> cmap synthesis!)
   *    and TRUE /FontDescriptor /Flags directly from the current page for 100% pixel-identical live editing!
   * 2. Simultaneously pre-fetch & offline-cache exact matching Fontsource TTFs for full-alphabet coverage!
   */
  warmUpAutoMatchedPageFonts() {
    const refreshBlockFontDom = (blk) => {
      const owner = blk.ownerBlock || blk;
      if (!this.active) return;
      const curCtx = this.callbacks.getCurrentContext();
      const scale = curCtx?.viewport?.scale || 1;

      if (owner?.editorEl) {
        const st = this.getFontVisualStyle(owner.fontKey || 'auto', owner);
        owner.editorEl.style.fontFamily = st.cssFamily;
        owner.editorEl.style.fontWeight = st.cssWeight;
        owner.editorEl.style.fontStyle = st.cssStyle;
        for (const span of owner.editorEl.querySelectorAll('span[data-pdf-font="auto"]')) {
          const runCtx = owner.fontContexts?.[span.dataset.pdfOriginalFont] || owner;
          const runStyle = this.getFontVisualStyle('auto', runCtx);
          span.style.fontFamily = runStyle.cssFamily;
          span.style.fontWeight = runStyle.cssWeight;
          span.style.fontStyle = runStyle.cssStyle;
        }
        this.syncBlockLiveWordSpacing(owner, scale);
      }

      // Also refresh corresponding line inside whole-page editor when active!
      if (this.fullPageState?.editorEl && owner) {
        const lineIdx = this.pageBlocks.indexOf(owner);
        if (lineIdx !== -1) {
          const lineDiv = this.fullPageState.editorEl.querySelector(
            `.pdf-fullpage-line[data-orig-idx="${lineIdx}"]`
          );
          if (lineDiv) {
            const st = this.getFontVisualStyle(owner.fontKey || 'auto', owner);
            lineDiv.style.fontFamily = st.cssFamily;
            lineDiv.style.fontWeight = st.cssWeight;
            lineDiv.style.fontStyle = st.cssStyle;
            for (const span of lineDiv.querySelectorAll('span[data-pdf-font="auto"]')) {
              const runCtx = owner.fontContexts?.[span.dataset.pdfOriginalFont] || owner;
              const runStyle = this.getFontVisualStyle('auto', runCtx);
              span.style.fontFamily = runStyle.cssFamily;
              span.style.fontWeight = runStyle.cssWeight;
              span.style.fontStyle = runStyle.cssStyle;
            }
            if (!this.fullPageState.hasStructuralReflow) {
              const curText = (owner.currentLinesRuns?.[0] || []).map((r) => r.text).join('');
              lineDiv.style.wordSpacing = this.computeWordSpacingForLineText(
                owner,
                curText || owner.origLines?.[0]?.text || '',
                scale
              );
            }
          }
        }
      }
    };

    // Layer A: Extract the book's OWN embedded fonts + true /FontDescriptor /Flags from the current PDF page
    const ctx = this.callbacks.getCurrentContext();
    const targetPageNum = ctx?.pageNum || 1;
    const blocksSnapshot = this.pageBlocks.flatMap((blk) => [blk, ...Object.values(blk.fontContexts || {}).map((fontCtx) => {
      fontCtx.ownerBlock = blk;
      return fontCtx;
    })]);
    (async () => {
      try {
        const [{ PDFLib, fontkit }, rawBuf] = await Promise.all([
          ensurePdfLibAndFontkit(),
          this.callbacks.getCurrentPdfBuffer(),
        ]);
        if (!this.active || !rawBuf || !PDFLib) return;
        const pdfLibDoc = await PDFLib.PDFDocument.load(new Uint8Array(rawBuf), {
          ignoreEncryption: true,
        });
        const pdfPage = pdfLibDoc.getPage(targetPageNum - 1);
        if (!pdfPage || !this.active) return;

        const pageFonts = inspectPageFonts(pdfPage, PDFLib, fontkit);
        for (const pf of pageFonts) {
          if (pf.usableFontBytes) {
            const safeId = `${ctx.book?.id || 'book'}_${ctx.book?.fileSize || 0}_${targetPageNum}_${pf.resName}_${pf.normKey.slice(0, 18)}`.replace(/[^a-zA-Z0-9_]/g, '');
            const faceName = `LibrotekaEmb_${safeId}`;
            const ok = await registerCssFontFace(faceName, pf.usableFontBytes, {
              weight: pf.isBold ? '700' : '400',
              style: pf.isItalic ? 'italic' : 'normal',
            });
            if (ok) pf.cssFaceName = faceName;
          }
        }

        if (!this.active) return;
        for (const blk of blocksSnapshot) {
          const prof = blk.fontProfile || {};
          const matched = findOriginalPageFont(pageFonts, prof);
          if (!matched) continue;

          // Enrich live block profile with TRUE PDF /FontDescriptor /Flags & sourceSpec
          const resolvedCleanName = prof.cleanName || matched.cleanBase || '';
          const enrichedSpec = prof.sourceSpec || parseFontNameToSourceSpec(resolvedCleanName);
          blk.fontProfile = {
            ...prof,
            isMono: matched.isMono,
            isSerif: matched.isSerif,
            isBold: matched.isBold,
            isItalic: matched.isItalic,
            cleanName: resolvedCleanName,
            sourceSpec: enrichedSpec,
          };
          blk.detectedFontKey = matched.isMono
            ? 'mono'
            : matched.isSerif
              ? 'serif'
              : matched.isBold
                ? 'sans-bold'
                : 'sans';
          if (matched.cssFaceName) {
            blk.embeddedCssFaceName = matched.cssFaceName;
          }
          if (!blk.autoCssFaceName && enrichedSpec?.slug) {
            fetchAutoMatchedFontBytes(enrichedSpec, 'latin')
              .then((rec) => {
                if (!rec?.cssFaceName || !this.active) return;
                blk.autoCssFaceName = rec.cssFaceName;
                refreshBlockFontDom(blk);
              })
              .catch(() => {});
          }
          refreshBlockFontDom(blk);
        }
      } catch {
        // Non-fatal: Fontsource & DejaVu layers still apply
      }
    })();

    // Layer B: Pre-fetch & permanently cache matching bundled/Fontsource TTFs for full-alphabet coverage
    const seen = new Map();
    for (const blk of blocksSnapshot) {
      const spec = blk.fontProfile?.sourceSpec;
      if (!spec?.slug) continue;
      const key = `${spec.slug}:${spec.weight}:${spec.style}`;
      if (!seen.has(key)) seen.set(key, { spec, blocks: [] });
      seen.get(key).blocks.push(blk);
    }

    for (const { spec, blocks } of seen.values()) {
      fetchAutoMatchedFontBytes(spec, 'latin')
        .then((rec) => {
          if (!rec?.cssFaceName || !this.active) return;
          for (const blk of blocks) {
            blk.autoCssFaceName = rec.cssFaceName;
            refreshBlockFontDom(blk);
          }
        })
        .catch(() => {});
    }
  }

  mountBlockDom(state, parentContainer, viewportScale) {
    // 1. Razor-tight single-line background cover ghost (hidden until this specific line is modified or moved)
    if (!state.isAdded) {
      const ghost = document.createElement('div');
      ghost.className = 'pdf-block-ghost';
      ghost.hidden = true;
      ghost.style.left = `${(state.origLeft - 2.0).toFixed(1)}px`;
      ghost.style.top = `${(state.origTop - 1.0).toFixed(1)}px`;
      ghost.style.width = `${(state.origWidth + 4.0).toFixed(1)}px`;
      ghost.style.height = `${(state.origHeight + 2.0).toFixed(1)}px`;
      state.ghostEl = ghost;
      parentContainer.appendChild(ghost);
    }

    // 2. Draggable + live editable block wrapper (column-constrained for natural word-wrap!)
    const wrap = document.createElement('div');
    wrap.className = `pdf-block-wrap${state.isAdded ? ' is-added is-modified' : ''}${state.isCentered ? ' is-centered' : ''}`;
    wrap.dataset.blockId = state.id;
    const baseLeft = Number.isFinite(state.wrapOrigLeft) ? state.wrapOrigLeft : state.origLeft;
    wrap.style.left = `${baseLeft.toFixed(1)}px`;
    wrap.style.top = `${state.origTop.toFixed(1)}px`;
    if (state.isFlowParagraph || state.isCentered) {
      wrap.style.width = `${Math.max(40, state.colWidthCss || state.origWidth).toFixed(1)}px`;
    } else if (!state.isAdded) {
      wrap.style.minWidth = `${Math.max(24, state.origWidth + 2).toFixed(1)}px`;
      if (state.colWidthCss) {
        wrap.style.maxWidth = `${Math.max(state.origWidth + 8, state.colWidthCss).toFixed(1)}px`;
      }
    } else {
      wrap.style.minWidth = '80px';
      if (state.pageWidthCss) {
        wrap.style.maxWidth = `${Math.max(80, state.pageWidthCss - baseLeft - 12).toFixed(1)}px`;
      }
    }
    wrap.style.minHeight = `${Math.max(14, state.origHeight).toFixed(1)}px`;

    // Drag handle (always works in Edit mode on hover/focus; entire block drags in Move mode)
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'pdf-block-handle';
    handle.title = 'Zvarrit për ta lëvizur';
    handle.setAttribute('aria-label', 'Lëviz tekstin');
    handle.textContent = '✥';

    const editor = document.createElement('div');
    editor.className = 'pdf-block-editor';
    editor.contentEditable = this.tool === 'move' ? 'false' : 'true';
    editor.spellcheck = false;
    editor.setAttribute('role', 'textbox');
    editor.setAttribute('aria-multiline', state.origLines?.length > 1 ? 'true' : 'false');
    editor.dataset.placeholder = state.isAdded ? 'Shkruaj tekstin...' : '';

    const st = this.getFontVisualStyle(state.fontKey || 'auto', state);
    editor.style.fontFamily = st.cssFamily;
    editor.style.fontWeight = st.cssWeight;
    editor.style.fontStyle = st.cssStyle;
    editor.style.fontSize = `${(state.pdfFontSize * viewportScale * (state.previewScale || 1)).toFixed(2)}px`;
    editor.style.lineHeight =
      state.origLines?.length > 1
        ? `${(state.lineStepCss / Math.max(8, state.pdfFontSize * viewportScale)).toFixed(3)}`
        : '1.08';

    this.renderBlockLinesIntoEditor(editor, state.currentLinesRuns, state, viewportScale);

    wrap.appendChild(handle);
    wrap.appendChild(editor);
    parentContainer.appendChild(wrap);

    state.wrapEl = wrap;
    state.editorEl = editor;
    this.syncBlockLiveWordSpacing(state, viewportScale);

    // Focus -> sync toolbar & sample original colors lazily (update styles IN-PLACE so first-click caret is never lost!)
    editor.addEventListener('focus', () => {
      this.activeBlockState = state;
      const wasSampled = state.metricsSampled;
      this.ensureBlockMetricsSampled(state);
      if (!wasSampled && !state.modified && !state.isAdded) {
        const ctx = this.callbacks.getCurrentContext();
        const scale = ctx?.viewport?.scale || 1;
        const pScale = state.previewScale || 1;
        for (const span of editor.querySelectorAll('span[data-pdf-size]')) {
          const sz = parseFloat(span.dataset.pdfSize) || state.pdfFontSize;
          span.dataset.pdfColor = state.inkHex;
          span.style.color = state.inkHex;
          span.style.fontSize = `${(sz * scale * pScale).toFixed(2)}px`;
        }
      }
      if (!this.customFonts.has(this.selectedFontKey)) {
        this.selectedFontKey = state.fontKey || 'auto';
        if (this.el.fontSelect) this.el.fontSelect.value = this.selectedFontKey;
      }
      this.selectedFontSize = state.pdfFontSize;
      if (this.el.sizeInput) this.el.sizeInput.value = String(Math.round(state.pdfFontSize * 10) / 10);
      if (this.el.colorSelect) {
        this.el.colorSelect.value = 'auto';
        this.selectedColor = 'auto';
      }
    });

    editor.addEventListener('input', () => {
      this.syncBlockStateFromDom(state, true);
    });
    editor.addEventListener('compositionend', () => {
      this.syncBlockStateFromDom(state, true);
    });
    editor.addEventListener('mouseup', () => this.captureEditorSelection());
    editor.addEventListener('keyup', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Shift', 'Control', 'Alt', 'Meta', 'Escape'].includes(e.key)) {
        this.syncBlockStateFromDom(state, true);
      }
      this.captureEditorSelection();
    });
    editor.addEventListener('beforeinput', (e) => {
      // Allow Enter/new lines inside multi-line paragraphs, block accidental Enter inside single-line boxes when sizeInput just submitted
      if (
        (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') &&
        state.origLines?.length <= 1 &&
        !state.isAdded
      ) {
        e.preventDefault();
      }
    });
    editor.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
      const cleaned = state.origLines?.length > 1 ? text : text.replace(/[\r\n]+/g, ' ');
      document.execCommand('insertText', false, cleaned);
    });
    editor.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        editor.blur();
      }
    });

    // Drag-to-move wiring: handle always drags; whole wrap drags in Move mode!
    const startDrag = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.ensureBlockMetricsSampled(state);
      this.activeBlockState = state;

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startOffX = state.offsetX;
      const startOffY = state.offsetY;
      let dragged = false;

      wrap.classList.add('is-dragging');
      if (state.ghostEl && !state.isAdded) state.ghostEl.hidden = false;

      const onMove = (ev) => {
        const dx = ev.clientX - startClientX;
        const dy = ev.clientY - startClientY;
        if (!dragged && Math.hypot(dx, dy) > 2) dragged = true;
        state.offsetX = startOffX + dx;
        state.offsetY = startOffY + dy;
        state.moved = Math.hypot(state.offsetX, state.offsetY) > 1;
        this.applyBlockVisualState(state);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        wrap.classList.remove('is-dragging');
        if (dragged) {
          this.undoStack.push({
            type: 'block-move',
            blockId: state.id,
            prevOffsetX: startOffX,
            prevOffsetY: startOffY,
          });
        }
        this.applyBlockVisualState(state);
        this.updateBadge();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    };

    handle.addEventListener('pointerdown', startDrag);
    wrap.addEventListener('pointerdown', (e) => {
      if (this.tool === 'move' && e.target !== handle) {
        startDrag(e);
      }
    });
  }

  /**
   * Add a brand-new live editable & draggable text block where the user clicked in "+ Shto tekst" mode.
   */
  spawnAddedTextBlock(e) {
    const ctx = this.callbacks.getCurrentContext();
    if (!ctx?.viewport) return;

    const rect = this.el.layer.getBoundingClientRect();
    const cssX = Math.max(4, e.clientX - rect.left);
    const cssY = Math.max(4, e.clientY - rect.top);
    const maxW = ctx.cropTransform?.displayWidth || ctx.viewport.width;
    const maxH = ctx.cropTransform?.displayHeight || ctx.viewport.height;
    const sizePt = this.selectedFontSize || 14;
    const cssFontH = sizePt * ctx.viewport.scale;

    const sampled = sampleLineMetricsFromCanvas(
      ctx.canvas,
      cssX,
      Math.max(4, cssY - cssFontH * 0.85),
      100,
      cssFontH * 1.2,
      Math.max(cssFontH, cssY),
      maxW,
      maxH,
      ctx.viewport.scale
    );

    const inkHex = this.selectedColor === 'auto' ? sampled.inkHex : this.selectedColor;
    const fontKey = this.selectedFontKey || 'auto';

    const state = {
      id: `add-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      isAdded: true,
      pageNum: ctx.pageNum,
      origLines: [
        {
          left: cssX,
          top: Math.max(4, cssY - cssFontH * 0.85),
          baselineY: Math.max(cssFontH, cssY),
          width: 120,
          height: cssFontH * 1.2,
          fontH: cssFontH,
          pdfFontSize: sizePt,
        },
      ],
      origLeft: cssX,
      origTop: Math.max(4, cssY - cssFontH * 0.85),
      origWidth: 120,
      origHeight: cssFontH * 1.2,
      lineStepCss: cssFontH * 1.32,
      offsetX: 0,
      offsetY: 0,
      pdfFontSize: sizePt,
      originalFontSize: sizePt,
      fontProfile: { fontKey: 'sans', isBold: false, isItalic: false, isSerif: false, isMono: false },
      pdfJsFontName: '',
      detectedFontKey: 'sans',
      fontKey,
      horizScale: 1,
      previewScale: 1,
      bgHex: sampled.bgHex,
      inkHex,
      originalInkHex: sampled.inkHex,
      visualAscentPdf: 0,
      metricsSampled: true,
      modified: false,
      moved: false,
      originalLinesRuns: [[]],
      currentLinesRuns: [[]],
      ghostEl: null,
      wrapEl: null,
      editorEl: null,
    };

    this.mountBlockDom(state, this.el.layer, ctx.viewport.scale);
    this.addedBlocks.push(state);
    this.undoStack.push({ type: 'added-block', blockId: state.id });
    this.activeBlockState = state;
    this.updateBadge();

    setTimeout(() => {
      state.editorEl?.focus();
    }, 10);
  }

  /**
   * In "✥ Lëviz" mode, dragging on a non-text area (image, logo, diagram, graphic) draws a marquee
   * and lifts a crisp full-DPR movable PNG cutout that can be dragged anywhere on the page!
   */
  startRegionMarquee(e) {
    e.preventDefault();
    const ctx = this.callbacks.getCurrentContext();
    if (!ctx?.viewport || !ctx?.canvas) return;

    const layerRect = this.el.layer.getBoundingClientRect();
    const startX = Math.max(0, e.clientX - layerRect.left);
    const startY = Math.max(0, e.clientY - layerRect.top);

    const marquee = document.createElement('div');
    marquee.className = 'pdf-move-marquee';
    marquee.style.left = `${startX}px`;
    marquee.style.top = `${startY}px`;
    marquee.style.width = '0px';
    marquee.style.height = '0px';
    this.el.layer.appendChild(marquee);

    let box = { left: startX, top: startY, width: 0, height: 0 };

    const onMove = (ev) => {
      const curX = Math.max(0, Math.min(layerRect.width, ev.clientX - layerRect.left));
      const curY = Math.max(0, Math.min(layerRect.height, ev.clientY - layerRect.top));
      box = {
        left: Math.min(startX, curX),
        top: Math.min(startY, curY),
        width: Math.abs(curX - startX),
        height: Math.abs(curY - startY),
      };
      marquee.style.left = `${box.left.toFixed(1)}px`;
      marquee.style.top = `${box.top.toFixed(1)}px`;
      marquee.style.width = `${box.width.toFixed(1)}px`;
      marquee.style.height = `${box.height.toFixed(1)}px`;
    };

    const onUp = async () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      marquee.remove();

      if (box.width < 16 || box.height < 16) return;

      const maxW = ctx.cropTransform?.displayWidth || ctx.viewport.width;
      const maxH = ctx.cropTransform?.displayHeight || ctx.viewport.height;
      const cutout = await captureCanvasRegionCutout(
        ctx.canvas,
        box.left,
        box.top,
        box.width,
        box.height,
        maxW,
        maxH
      );
      if (!cutout) return;

      const region = {
        id: `reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        pageNum: ctx.pageNum,
        origLeft: box.left,
        origTop: box.top,
        width: box.width,
        height: box.height,
        offsetX: 0,
        offsetY: 0,
        bgHex: cutout.bgHex,
        pngBytes: cutout.pngBytes,
        dataUrl: cutout.dataUrl,
        ghostEl: null,
        dragEl: null,
      };

      this.mountMovedRegionDom(region);
      this.movedRegions.push(region);
      this.undoStack.push({ type: 'region-add', regionId: region.id });
      this.updateBadge();
      this.callbacks.notify('Zona u kap! Zvarrite kudo mbi faqen PDF.', 'info');
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  mountMovedRegionDom(region) {
    const ghost = document.createElement('div');
    ghost.className = 'pdf-block-ghost';
    ghost.style.left = `${region.origLeft.toFixed(1)}px`;
    ghost.style.top = `${region.origTop.toFixed(1)}px`;
    ghost.style.width = `${region.width.toFixed(1)}px`;
    ghost.style.height = `${region.height.toFixed(1)}px`;
    ghost.style.backgroundColor = region.bgHex;

    const dragEl = document.createElement('div');
    dragEl.className = 'pdf-moved-region';
    dragEl.style.left = `${region.origLeft.toFixed(1)}px`;
    dragEl.style.top = `${region.origTop.toFixed(1)}px`;
    dragEl.style.width = `${region.width.toFixed(1)}px`;
    dragEl.style.height = `${region.height.toFixed(1)}px`;

    const img = document.createElement('img');
    img.src = region.dataUrl;
    img.alt = 'Zonë e lëvizshme PDF';
    img.draggable = false;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'pdf-region-remove-btn';
    delBtn.title = 'Anulo lëvizjen e kësaj zone';
    delBtn.textContent = '×';
    delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.movedRegions = this.movedRegions.filter((r) => r.id !== region.id);
      ghost.remove();
      dragEl.remove();
      this.updateBadge();
    });

    dragEl.appendChild(img);
    dragEl.appendChild(delBtn);

    dragEl.addEventListener('pointerdown', (e) => {
      if (e.target === delBtn) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const prevOffX = region.offsetX;
      const prevOffY = region.offsetY;
      let dragged = false;

      dragEl.classList.add('is-dragging');
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragged && Math.hypot(dx, dy) > 2) dragged = true;
        region.offsetX = prevOffX + dx;
        region.offsetY = prevOffY + dy;
        dragEl.style.left = `${(region.origLeft + region.offsetX).toFixed(1)}px`;
        dragEl.style.top = `${(region.origTop + region.offsetY).toFixed(1)}px`;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        dragEl.classList.remove('is-dragging');
        if (dragged) {
          this.undoStack.push({
            type: 'region-move',
            regionId: region.id,
            prevOffsetX: prevOffX,
            prevOffsetY: prevOffY,
          });
          this.updateBadge();
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    this.el.layer.appendChild(ghost);
    this.el.layer.appendChild(dragEl);
    region.ghostEl = ghost;
    region.dragEl = dragEl;
  }

  /**
   * Resolve the highest-fidelity embedded PDF font for a given run context.
   */
  async resolveBestPdfFontForPatch(pdfLibDoc, pdfPage, PDFLib, patch, textToDraw, fontCache, pageFontsCache) {
    const requestedKey = patch.fontKey || 'auto';

    if (this.customFonts.has(requestedKey)) {
      const font = await this.embedCachedCustomFont(pdfLibDoc, requestedKey, fontCache);
      if (font) {
        return { font, calibratedSize: calibrateFontSizeToOriginal(font, patch, patch.pdfFontSize) };
      }
    }

    if (requestedKey !== 'auto' && requestedKey in BUILTIN_FONTS) {
      const font = await this.embedCachedBuiltinFont(pdfLibDoc, PDFLib, requestedKey, fontCache);
      return { font, calibratedSize: calibrateFontSizeToOriginal(font, patch, patch.pdfFontSize) };
    }

    const pageIdx = pdfPage ? pdfLibDoc.getPages().indexOf(pdfPage) : 0;
    if (!pageFontsCache.has(pageIdx)) {
      pageFontsCache.set(pageIdx, inspectPageFonts(pdfPage, PDFLib, window.fontkit || null));
    }
    const pageFonts = pageFontsCache.get(pageIdx) || [];
    const profile = patch.fontProfile || { fontKey: patch.detectedFontKey || 'sans' };
    const targetNorm = (profile.cleanName || '')
      .replace(/[-_](Identity-[HV]|WinAnsi|MacRoman)$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    const matchedPageFont = findOriginalPageFont(pageFonts, profile);

    // Enrich profile with TRUE PDF /FontDescriptor /Flags (Bit 2=Serif, Bit 7=Italic, FontWeight>=600=Bold)!
    const enrichedProfile = {
      ...profile,
      isMono: matchedPageFont ? matchedPageFont.isMono : Boolean(profile.isMono),
      isSerif: matchedPageFont ? matchedPageFont.isSerif : Boolean(profile.isSerif),
      isBold: matchedPageFont ? matchedPageFont.isBold : Boolean(profile.isBold),
      isItalic: matchedPageFont ? matchedPageFont.isItalic : Boolean(profile.isItalic),
      cleanName: profile.cleanName || matchedPageFont?.cleanBase || '',
    };

    // Priority 1: Reuse ONLY strictly verified embedded TrueType fonts (NEVER unverified/scrambled raw subsets!)
    const embeddedCandidate = matchedPageFont?.usableFontBytes || null;
    if (embeddedCandidate) {
      const cacheKey = `orig-emb-${pageIdx}-${matchedPageFont.resName}`;
      try {
        if (!fontCache[cacheKey]) {
          fontCache[cacheKey] = await pdfLibDoc.embedFont(embeddedCandidate, {
            subset: true,
          });
        }
        if (fontSupportsAllGlyphs(fontCache[cacheKey], textToDraw, { allowMissingWhitespace: true })) {
          return {
            font: fontCache[cacheKey],
            calibratedSize: patch.pdfFontSize,
          };
        }
      } catch {
        // Subsetted or non-standard cmap embedded font -> continue to Priority 2 (exact Fontsource TTF!)
      }
    }

    // Standard PDF fonts must be reused before any web-font aliases (Times -> Tinos, etc.).
    const originalStandard = Object.values(PDFLib.StandardFonts).find((name) =>
      String(name).toLowerCase().replace(/[^a-z0-9]/g, '') === targetNorm
    );
    if (originalStandard) {
      const key = `original-standard-${originalStandard}`;
      if (!fontCache[key]) fontCache[key] = await pdfLibDoc.embedFont(originalStandard);
      if (fontSupportsAllGlyphs(fontCache[key], textToDraw, { allowMissingWhitespace: true })) {
        return { font: fontCache[key], calibratedSize: patch.pdfFontSize };
      }
    }

    // Use exact bundled or Fontsource family (including verified metric-compatible aliases like Times->Tinos, 29LTRiwaya->Crimson Pro).
    const sourceSpec = enrichedProfile.sourceSpec || parseFontNameToSourceSpec(enrichedProfile.cleanName);
    if (sourceSpec?.slug) {
      for (const subset of ['latin', 'latin-ext', 'arabic']) {
        const rec = await fetchAutoMatchedFontBytes(sourceSpec, subset);
        if (!rec?.bytes) continue;
        const autoKey = `auto-ttf-${rec.cssFaceName}`;
        try {
          if (!fontCache[autoKey]) {
            fontCache[autoKey] = await pdfLibDoc.embedFont(rec.bytes, { subset: true });
          }
          if (fontSupportsAllGlyphs(fontCache[autoKey], textToDraw, { allowMissingWhitespace: true })) {
            const hz = patch.horizScale && patch.horizScale > 0.5 && patch.horizScale < 0.96 ? patch.horizScale : 1;
            return {
              font: fontCache[autoKey],
              calibratedSize: hz < 1 ? Math.max(5, Math.round(patch.pdfFontSize * hz * 100) / 100) : patch.pdfFontSize,
            };
          }
        } catch {
          // try next subset or fallback
        }
      }
    }

    if (requestedKey === 'auto') {
      const error = new Error(`Fonti origjinal “${profile.cleanName || 'i panjohur'}” nuk mund të përdoret për këtë tekst. Shto fontin origjinal me “+ Font” ose zgjidh një font tjetër; rezultatin e sheh para ruajtjes.`);
      error.code = 'ORIGINAL_FONT_UNAVAILABLE';
      throw error;
    }

    // Explicitly selected fallback fonts may use the nearest standard variant.
    // using the TRUE Serif/Bold/Italic flags from commonObjs + /FontDescriptor /Flags!
    const stdName = mapProfileToStandardFontName(enrichedProfile, enrichedProfile.cleanName);
    const stdCacheKey = `std-${stdName}`;
    try {
      if (!fontCache[stdCacheKey]) {
        const enumVal = PDFLib.StandardFonts[stdName] || PDFLib.StandardFonts.Helvetica;
        fontCache[stdCacheKey] = await pdfLibDoc.embedFont(enumVal);
      }
      if (fontSupportsAllGlyphs(fontCache[stdCacheKey], textToDraw, { allowMissingWhitespace: true })) {
        return {
          font: fontCache[stdCacheKey],
          calibratedSize: calibrateFontSizeToOriginal(fontCache[stdCacheKey], patch, patch.pdfFontSize),
        };
      }
    } catch {
      // continue to DejaVu Unicode TTF
    }

    // Priority 4: Vendored Full-Unicode DejaVu TTF matching true Serif / Bold / Mono / Sans!
    const fallbackKey = enrichedProfile.isMono
      ? 'mono'
      : enrichedProfile.isSerif
        ? 'serif'
        : enrichedProfile.isBold
          ? 'sans-bold'
          : 'sans';
    const unicodeFont = await this.embedCachedBuiltinFont(pdfLibDoc, PDFLib, fallbackKey, fontCache);
    return {
      font: unicodeFont,
      calibratedSize: calibrateFontSizeToOriginal(unicodeFont, patch, patch.pdfFontSize),
    };
  }

  async embedCachedCustomFont(pdfLibDoc, fontKey, fontCache) {
    if (fontCache[fontKey]) return fontCache[fontKey];
    const cf = this.customFonts.get(fontKey);
    if (!cf) return null;
    try {
      const embedded = await pdfLibDoc.embedFont(cf.bytes, { subset: true });
      fontCache[fontKey] = embedded;
      return embedded;
    } catch (err) {
      console.warn('Custom font embed fallback:', err);
      return null;
    }
  }

  async embedCachedBuiltinFont(pdfLibDoc, PDFLib, fontKey, fontCache) {
    const key = fontKey in BUILTIN_FONTS ? fontKey : 'sans';
    if (fontCache[key]) return fontCache[key];
    const spec = BUILTIN_FONTS[key];
    try {
      const bytes = await fetchBuiltinFontBytes(key);
      const embedded = await pdfLibDoc.embedFont(bytes, { subset: true });
      fontCache[key] = embedded;
      return embedded;
    } catch (err) {
      console.warn('Unicode TTF load fallback to StandardFonts:', err);
      const stdName = PDFLib.StandardFonts[spec.stdFallback] || PDFLib.StandardFonts.Helvetica;
      const embedded = await pdfLibDoc.embedFont(stdName);
      fontCache[key] = embedded;
      return embedded;
    }
  }

  /**
   * Permanently save ALL edited blocks, moved text blocks, moved image regions, and added text
   * directly into the real .pdf binary in one atomic save!
   */
  async saveToPdf() {
    // Flush any live DOM edits on currently focused block or full-page editor
    if (this.tool === 'edit-page' && this.fullPageState) {
      this.syncFullPageStateFromDom(false);
    } else if (this.activeBlockState) {
      this.syncBlockStateFromDom(this.activeBlockState, false);
    }

    const useFullPageStructural =
      this.tool === 'edit-page' &&
      Boolean(this.fullPageState?.modified) &&
      (this.fullPageState.hasStructuralReflow ||
        this.fullPageState.currentLinesRuns.length !== this.pageBlocks.length);

    const changedBlocks = useFullPageStructural
      ? []
      : this.pageBlocks.filter((b) => b.modified || b.moved);
    const validAdded = this.addedBlocks.filter((a) => a.modified);
    const totalChanges =
      (useFullPageStructural ? this.fullPageState.modifiedLineCount || 1 : changedBlocks.length) +
      validAdded.length +
      this.movedRegions.length;

    if (!totalChanges) {
      this.callbacks.notify('Nuk ke bërë ende ndryshime në këtë faqe.', 'info');
      return;
    }

    const ctx = this.callbacks.getCurrentContext();
    if (!ctx?.viewport) return;

    this.el.saveBtn.disabled = true;
    this.el.saveBtn.textContent = 'Duke ruajtur PDF...';

    try {
      const { PDFLib, fontkit } = await ensurePdfLibAndFontkit();
      const rawBuf = await this.callbacks.getCurrentPdfBuffer();
      if (!rawBuf) throw new Error('Skedari PDF nuk u gjet.');

      const pdfLibDoc = await PDFLib.PDFDocument.load(new Uint8Array(rawBuf), {
        ignoreEncryption: true,
      });
      if (fontkit) pdfLibDoc.registerFontkit(fontkit);

      const fontCache = {};
      const pageFontsCache = new Map();
      const offX = ctx.cropTransform?.offsetX || 0;
      const offY = ctx.cropTransform?.offsetY || 0;
      const vp = ctx.viewport;
      const pdfPage = pdfLibDoc.getPage((ctx.pageNum || 1) - 1);
      if (!pdfPage) throw new Error('Faqja PDF nuk u gjet.');

      const appliedPatchesForIndex = [];

      // PASS 1: Cover original positions of MOVED text blocks & moved graphic regions first
      // (In-place surgical text edits do NOT wipe the whole line here — PASS 3 patches ONLY the changed letters/words!)
      for (const blk of changedBlocks) {
        this.ensureBlockMetricsSampled(blk);
        if (!blk.moved) continue;
        const bg = hexToRgb01(blk.bgHex || '#ffffff');
        for (const ln of blk.origLines) {
          const [x1, yTop] = vp.convertToPdfPoint(ln.left + offX, ln.top + offY);
          const [x2, yBot] = vp.convertToPdfPoint(ln.left + ln.width + offX, ln.top + ln.height + offY);
          pdfPage.drawRectangle({
            x: Math.min(x1, x2) - 1.6,
            y: Math.min(yTop, yBot) - 1.2,
            width: Math.abs(x2 - x1) + 3.2,
            height: Math.abs(yTop - yBot) + 2.4,
            color: PDFLib.rgb(bg.r, bg.g, bg.b),
          });
        }
      }

      for (const reg of this.movedRegions) {
        const [x1, yTop] = vp.convertToPdfPoint(reg.origLeft + offX, reg.origTop + offY);
        const [x2, yBot] = vp.convertToPdfPoint(
          reg.origLeft + reg.width + offX,
          reg.origTop + reg.height + offY
        );
        const bg = hexToRgb01(reg.bgHex || '#ffffff');
        pdfPage.drawRectangle({
          x: Math.min(x1, x2) - 0.5,
          y: Math.min(yTop, yBot) - 0.5,
          width: Math.abs(x2 - x1) + 1,
          height: Math.abs(yTop - yBot) + 1,
          color: PDFLib.rgb(bg.r, bg.g, bg.b),
        });
      }

      // PASS 2: Draw moved image/graphic cutouts at their new coordinates
      for (const reg of this.movedRegions) {
        const [nx1, nyTop] = vp.convertToPdfPoint(
          reg.origLeft + reg.offsetX + offX,
          reg.origTop + reg.offsetY + offY
        );
        const [nx2, nyBot] = vp.convertToPdfPoint(
          reg.origLeft + reg.offsetX + reg.width + offX,
          reg.origTop + reg.offsetY + reg.height + offY
        );
        const pngImg = await pdfLibDoc.embedPng(reg.pngBytes);
        pdfPage.drawImage(pngImg, {
          x: Math.min(nx1, nx2),
          y: Math.min(nyTop, nyBot),
          width: Math.abs(nx2 - nx1),
          height: Math.abs(nyTop - nyBot),
        });
      }

      // PASS 3: Apply surgical letter/word diff patches for in-place edits, whole-page structural reflow if lines were added/merged, or full word-wrapped drawing!
      const pdfPageSize = pdfPage.getSize();
      if (useFullPageStructural) {
        await this.saveFullPageStructuralReflow({
          ctx,
          pdfLibDoc,
          pdfPage,
          PDFLib,
          vp,
          offX,
          offY,
          pdfPageSize,
          fontCache,
          pageFontsCache,
          appliedPatchesForIndex,
        });
      }
      const allBlocksToDraw = [...changedBlocks, ...validAdded];
      for (const blk of allBlocksToDraw) {
        const origTextFull = blk.isAdded ? '' : blk.origLines.map((l) => l.text).join('\n');
        const newTextFull = blk.currentLinesRuns.map((lr) => lr.map((r) => r.text).join('')).join('\n');

        appliedPatchesForIndex.push({
          type: blk.isAdded ? 'add' : 'replace',
          originalText: origTextFull,
          text: newTextFull,
        });

        // Attempt surgical letter/word-level diff patch first so untouched letters, words, styles & layout remain 100% original PDF!
        if (!blk.isAdded && !blk.moved) {
          const surgicalDone = await this.trySurgicalLineSave({
            blk,
            ctx,
            pdfLibDoc,
            pdfPage,
            PDFLib,
            vp,
            offX,
            offY,
            pdfPageSize,
            fontCache,
            pageFontsCache,
          });
          if (surgicalDone) continue;

          // Full-line fallback (e.g. cleared line, explicit whole-line font/color/size override, or multi-line overflow):
          // cover ONLY this block's original line(s) right now before redrawing.
          const bg = hexToRgb01(blk.bgHex || '#ffffff');
          for (const ln of blk.origLines) {
            const [x1, yTop] = vp.convertToPdfPoint(ln.left + offX, ln.top + offY);
            const [x2, yBot] = vp.convertToPdfPoint(ln.left + ln.width + offX, ln.top + ln.height + offY);
            pdfPage.drawRectangle({
              x: Math.min(x1, x2) - 1.6,
              y: Math.min(yTop, yBot) - 1.0,
              width: Math.abs(x2 - x1) + 3.2,
              height: Math.abs(yTop - yBot) + 2.0,
              color: PDFLib.rgb(bg.r, bg.g, bg.b),
            });
          }
        }

        const baseOrigLine = blk.origLines[0];
        const bodyLeftCss = blk.origLeft + blk.offsetX;
        const firstLineIndentCss = blk.isFlowParagraph
          ? Math.max(0, (baseOrigLine ? baseOrigLine.left : blk.origLeft) - blk.origLeft)
          : 0;
        const firstLineIndentPdf = firstLineIndentCss / vp.scale;
        const [bodyTx] = vp.convertToPdfPoint(bodyLeftCss + offX, (baseOrigLine?.baselineY || blk.origTop) + offY);
        const [origCenterPdfX] = vp.convertToPdfPoint(
          blk.origLeft + blk.origWidth / 2 + blk.offsetX + offX,
          (baseOrigLine?.baselineY || blk.origTop) + offY
        );

        const colWidthPdf = (blk.colWidthCss || blk.origWidth || 300) / vp.scale;
        const maxWidthPdf = blk.isCentered
          ? Math.max(40, Math.min(colWidthPdf, pdfPageSize.width - 24))
          : Math.max(40, Math.min(colWidthPdf, pdfPageSize.width - bodyTx - 12));

        // Build wrapped visual lines preserving per-run font, size, and color!
        const visualLines = [];
        for (let paraIdx = 0; paraIdx < blk.currentLinesRuns.length; paraIdx++) {
          const paraRuns = blk.currentLinesRuns[paraIdx] || [];
          const paraPlain = paraRuns.map((r) => r.text).join('');
          if (!paraPlain.trim().length) {
            visualLines.push([]);
            continue;
          }

          const matchedOrig = !blk.isFlowParagraph ? blk.origLines[paraIdx] : baseOrigLine;
          // Resolve fonts for each run first so word-wrapping measures exact PDF glyph widths!
          const resolvedRuns = [];
          for (const run of paraRuns) {
            const runText = String(run.text || '');
            if (!runText.length) continue;

            const runSize = Math.max(5, Math.min(72, Number(run.fontSize) || blk.pdfFontSize || 14));
            const runFontKey = run.fontKey || 'auto';
            const runInkHex = run.colorHex || blk.originalInkHex || '#141414';
            const originalRun = blk.fontContexts?.[run.originalFontName];

            const runPatchCtx = {
              fontKey: runFontKey,
              pdfFontSize: runSize,
              originalFontSize: originalRun?.pdfFontSize || (matchedOrig ? matchedOrig.pdfFontSize : blk.originalFontSize),
              originalText: originalRun?.originalText || (matchedOrig ? matchedOrig.text : baseOrigLine?.text || ''),
              originalWidthPdf: originalRun?.originalWidthPdf || (matchedOrig ? matchedOrig.originalWidthPdf : 0),
              visualAscentPdf: paraIdx === 0 ? blk.visualAscentPdf : 0,
              horizScale: matchedOrig ? matchedOrig.horizScale : blk.horizScale,
              hasMixedOrigSizes: matchedOrig ? (matchedOrig.itemRuns?.length || 0) > 1 : false,
              pdfJsFontName: run.originalFontName || (matchedOrig ? matchedOrig.pdfJsFontName : blk.pdfJsFontName),
              fontProfile: originalRun?.fontProfile || (matchedOrig ? matchedOrig.fontProfile : blk.fontProfile),
              detectedFontKey: matchedOrig ? matchedOrig.fontKey : blk.detectedFontKey,
            };

            const { font, calibratedSize } = await this.resolveBestPdfFontForPatch(
              pdfLibDoc,
              pdfPage,
              PDFLib,
              runPatchCtx,
              runText,
              fontCache,
              pageFontsCache
            );
            const canDrawDirect = fontSupportsAllGlyphs(font, runText, { allowMissingWhitespace: true });
            resolvedRuns.push({
              text: runText,
              runSize,
              runFontKey,
              runInkHex,
              runPatchCtx,
              font,
              calibratedSize,
              canDrawDirect,
            });
          }

          // Word-wrap resolvedRuns into lines <= maxWidthPdf
          const measureToken = (tok, rr) => {
            if (!tok) return 0;
            if (rr.canDrawDirect) {
              try {
                return measurePdfTextSafe(rr.font, tok, rr.calibratedSize);
              } catch {
                // fallback estimate
              }
            }
            return tok.length * rr.calibratedSize * 0.55;
          };

          let curLine = [];
          let curLineW = 0;

          const pushToken = (tok, rr) => {
            const w = measureToken(tok, rr);
            const last = curLine[curLine.length - 1];
            if (
              last &&
              last.font === rr.font &&
              last.calibratedSize === rr.calibratedSize &&
              last.runInkHex === rr.runInkHex &&
              last.canDrawDirect === rr.canDrawDirect
            ) {
              last.text += tok;
              last.width += w;
            } else {
              curLine.push({ ...rr, text: tok, width: w });
            }
            curLineW += w;
          };

          for (const rr of resolvedRuns) {
            const tokens = rr.text.match(/\s+|\S+/g) || [];
            for (const tok of tokens) {
              const isSpace = /^\s+$/.test(tok);
              if (isSpace && curLine.length === 0) continue; // trim leading space on wrapped line
              const w = measureToken(tok, rr);
              const isFirstIndentedLine =
                blk.isFlowParagraph && visualLines.length === 0 && firstLineIndentPdf > 1;
              const activeLineMaxW = isFirstIndentedLine
                ? Math.max(40, maxWidthPdf - firstLineIndentPdf)
                : maxWidthPdf;
              if (!isSpace && curLine.length > 0 && curLineW + w > activeLineMaxW + 1.5) {
                // Trim trailing whitespace before line break
                const tail = curLine[curLine.length - 1];
                if (tail && /\s+$/.test(tail.text)) {
                  tail.text = tail.text.replace(/\s+$/, '');
                  tail.width = measureToken(tail.text, tail);
                  if (!tail.text) curLine.pop();
                }
                visualLines.push(curLine);
                curLine = [];
                curLineW = 0;
              }
              pushToken(tok, rr);
            }
          }
          if (curLine.length) {
            const tail = curLine[curLine.length - 1];
            if (tail && /\s+$/.test(tail.text)) {
              tail.text = tail.text.replace(/\s+$/, '');
              tail.width = measureToken(tail.text, tail);
              if (!tail.text) curLine.pop();
            }
            if (curLine.length) visualLines.push(curLine);
          }
        }

        // Draw every cleanly wrapped visual line onto the PDF!
        for (let vIdx = 0; vIdx < visualLines.length; vIdx++) {
          const lineSegs = visualLines[vIdx];
          if (!lineSegs || !lineSegs.length) continue;

          const matchedOrig = blk.origLines[vIdx];
          const cssLineLeft = blk.isFlowParagraph
            ? bodyLeftCss + (vIdx === 0 ? firstLineIndentCss : 0)
            : (matchedOrig ? matchedOrig.left : baseOrigLine.left) + blk.offsetX;
          const cssBaselineY =
            (matchedOrig
              ? matchedOrig.baselineY
              : baseOrigLine.baselineY + vIdx * blk.lineStepCss) + blk.offsetY;

          const [tx, ty] = vp.convertToPdfPoint(cssLineLeft + offX, cssBaselineY + offY);
          const lineTotalW = lineSegs.reduce((sum, seg) => sum + (seg.width || 0), 0);

          // Preserve justified flush-right book alignment even on full-line fallback redraws!
          const canJustifySingleFallback =
            !blk.isAdded &&
            !blk.moved &&
            !blk.isCentered &&
            visualLines.length === 1 &&
            vIdx === 0 &&
            blk.isJustifiedFullLine &&
            matchedOrig?.originalWidthPdf > 40 &&
            lineSegs.every((s) => s.canDrawDirect && fontSupportsAllGlyphs(s.font, s.text, { allowMissingWhitespace: true }));

          if (canJustifySingleFallback) {
            const totalSpaces = lineSegs.reduce((cnt, s) => cnt + ((s.text.match(/ /g) || []).length), 0);
            const refSeg = lineSegs[0];
            const normalSpW = safeSpaceWidthPdf(refSeg.font, refSeg.calibratedSize);
            const extraPerSp = totalSpaces >= 2 ? (matchedOrig.originalWidthPdf - lineTotalW) / totalSpaces : 0;
            if (totalSpaces >= 2 && extraPerSp >= -normalSpW * 0.28 && extraPerSp <= normalSpW * 2.0) {
              let jCursorX = tx;
              for (const seg of lineSegs) {
                const c = hexToRgb01(seg.runInkHex);
                const colorObj = PDFLib.rgb(c.r, c.g, c.b);
                const spW = safeSpaceWidthPdf(seg.font, seg.calibratedSize);
                const parts = seg.text.replace(/[\u00a0\u202f\u2007]/g, ' ').match(/ +|\S+/g) || [];
                for (const part of parts) {
                  if (/^ +$/.test(part)) {
                    jCursorX += part.length * (spW + extraPerSp);
                  } else {
                    jCursorX = drawPdfTextSafe(pdfPage, part, {
                      x: jCursorX,
                      y: ty,
                      size: seg.calibratedSize,
                      font: seg.font,
                      color: colorObj,
                    });
                  }
                }
              }
              continue;
            }
          }

          let cursorX = blk.isCentered ? Math.max(12, origCenterPdfX - lineTotalW / 2) : tx;

          for (const seg of lineSegs) {
            if (!seg.text) continue;
            if (seg.canDrawDirect && fontSupportsAllGlyphs(seg.font, seg.text, { allowMissingWhitespace: true })) {
              const c = hexToRgb01(seg.runInkHex);
              cursorX = drawPdfTextSafe(pdfPage, seg.text, {
                x: cursorX,
                y: ty,
                size: seg.calibratedSize,
                font: seg.font,
                color: PDFLib.rgb(c.r, c.g, c.b),
              });
            } else {
              const st = this.getFontVisualStyle(seg.runFontKey, seg.runPatchCtx);
              const fallback = await renderTextFallbackPng(
                seg.text,
                seg.runSize,
                st.cssFamily,
                st.cssWeight,
                st.cssStyle,
                seg.runInkHex
              );
              const pngImg = await pdfLibDoc.embedPng(fallback.pngBytes);
              const padPt = 4 / 3;
              pdfPage.drawImage(pngImg, {
                x: cursorX - padPt,
                y: ty - fallback.pdfDescent,
                width: fallback.pdfWidth,
                height: fallback.pdfHeight,
              });
              cursorX += Math.max(0, fallback.pdfWidth - padPt * 2);
            }
          }
        }
      }

      const modifiedBytes = await pdfLibDoc.save();
      this.applyingSavedPdf = true;
      await this.callbacks.onApplyModifiedPdf(modifiedBytes.buffer, ctx.pageNum, appliedPatchesForIndex);
      this.close();
      this.callbacks.notify(
        `U ruajtën ${totalChanges} ndryshim${totalChanges === 1 ? '' : 'e'} direkt brenda skedarit PDF!`,
        'success'
      );
    } catch (err) {
      console.error('Direct PDF save failed:', err);
      if (this.previewingOriginal) this.toggleOriginalPreview();
      this.el.feedback.textContent = err.code === 'ORIGINAL_FONT_UNAVAILABLE'
        ? `${err.message} PDF-ja nuk u ndryshua.`
        : `PDF-ja nuk u ruajt. Ndryshimet mbetën në redaktor. ${err.message}`;
      this.el.feedback.hidden = false;
      this.el.feedback.setAttribute('role', 'alert');
      if (err.code !== 'ORIGINAL_FONT_UNAVAILABLE') this.callbacks.notify(`Ruajtja në PDF dështoi: ${err.message}`, 'error');
    } finally {
      this.applyingSavedPdf = false;
      this.el.saveBtn.disabled = false;
      this.el.saveBtn.textContent = 'Ruaj në PDF';
    }
  }

  /**
   * Surgical Character & Word Diff Engine:
   *  - Tier 1 (Pure character append to a word, e.g. "shkrim" -> "shkrimi"):
   *    Draws ZERO white-out rectangles and draws ONLY the newly added letter(s) at the exact word end!
   *  - Tier 2 (In-slot word/letter edit, e.g. "liber" -> "libër" or multiple words on the same line):
   *    Draws razor-tight white-out ONLY over the changed word(s) at canvas-verified 0-ink paper midpoints,
   *    leaving every other word on the line 100% untouched original PDF vector glyphs!
   *  - Tier 3 (Prefix-preserving tail reflow on single line):
   *    Leaves all unchanged prefix words 100% untouched original PDF and preserves justified right-margin alignment!
   */
  async trySurgicalLineSave({
    blk,
    ctx,
    pdfLibDoc,
    pdfPage,
    PDFLib,
    vp,
    offX,
    offY,
    pdfPageSize,
    fontCache,
    pageFontsCache,
  }) {
    try {
      if (blk.isAdded || blk.moved || blk.origLines?.length !== 1) return false;
      if (Math.abs(vp.rotation || 0) % 360 !== 0) return false;
      if (blk.currentLinesRuns?.length !== 1) return false;

      const origLine = blk.origLines[0];
      if (!origLine?.rawItems?.length) return false;

      const origTextNorm = String(origLine.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
      const paraRuns = blk.currentLinesRuns[0] || [];
      const newPlain = paraRuns
        .map((r) => String(r.text || ''))
        .join('')
        .replace(/[\u00a0\u202f\u2007]/g, ' ');
      if (!newPlain.trim().length) return false;
      if (newPlain === origTextNorm) return false;

      // Only fall back to full-line renderer if user explicitly overrode font family, color, or font size!
      const origInkLower = (blk.originalInkHex || '#141414').toLowerCase();
      for (const r of paraRuns) {
        if (Boolean(r._customFont) || (r.fontKey && r.fontKey !== 'auto')) return false;
        if (Boolean(r._customColor) && (r.colorHex || '').toLowerCase() !== origInkLower) return false;
        if (Boolean(r._customSize)) return false;
      }

      // Identify the actually changed words so untouched rare glyphs elsewhere on the line never block surgical save
      const origProbeWords = origTextNorm.match(/\S+/g) || [];
      const newProbeWords = newPlain.match(/\S+/g) || [];
      let probeP = 0;
      while (
        probeP < origProbeWords.length &&
        probeP < newProbeWords.length &&
        origProbeWords[probeP] === newProbeWords[probeP]
      ) {
        probeP++;
      }
      let probeS = 0;
      while (
        probeS < origProbeWords.length - probeP &&
        probeS < newProbeWords.length - probeP &&
        origProbeWords[origProbeWords.length - 1 - probeS] ===
          newProbeWords[newProbeWords.length - 1 - probeS]
      ) {
        probeS++;
      }
      const changedWordsSample = newProbeWords.slice(probeP, newProbeWords.length - probeS).join('') || 'a';

      // Resolve fonts for new runs
      const resolvedRuns = [];
      let charCursor = 0;
      for (const run of paraRuns) {
        const runText = String(run.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
        if (!runText.length) continue;
        const runSize = Math.max(5, Math.min(72, Number(run.fontSize) || blk.pdfFontSize || 12));
        const runInkHex = run.colorHex || blk.originalInkHex || '#141414';
        const originalRun = blk.fontContexts?.[run.originalFontName];
        const runPatchCtx = {
          fontKey: 'auto',
          pdfFontSize: runSize,
          originalFontSize: originalRun?.pdfFontSize || origLine.pdfFontSize,
          originalText: originalRun?.originalText || origTextNorm,
          originalWidthPdf: originalRun?.originalWidthPdf || origLine.originalWidthPdf,
          visualAscentPdf: blk.visualAscentPdf,
          horizScale: origLine.horizScale,
          hasMixedOrigSizes: (origLine.itemRuns?.length || 0) > 1,
          pdfJsFontName: run.originalFontName || origLine.pdfJsFontName,
          fontProfile: originalRun?.fontProfile || origLine.fontProfile,
          detectedFontKey: origLine.fontKey,
        };
        let resolved = null;
        try {
          resolved = await this.resolveBestPdfFontForPatch(
            pdfLibDoc,
            pdfPage,
            PDFLib,
            runPatchCtx,
            runText,
            fontCache,
            pageFontsCache
          );
        } catch {
          resolved = await this.resolveBestPdfFontForPatch(
            pdfLibDoc,
            pdfPage,
            PDFLib,
            runPatchCtx,
            changedWordsSample,
            fontCache,
            pageFontsCache
          );
        }
        const { font, calibratedSize } = resolved || {};
        if (!font || !fontSupportsAllGlyphs(font, changedWordsSample, { allowMissingWhitespace: true })) {
          return false;
        }
        resolvedRuns.push({
          start: charCursor,
          end: charCursor + runText.length,
          text: runText,
          font,
          calibratedSize,
          runInkHex,
        });
        charCursor += runText.length;
      }
      if (!resolvedRuns.length) return false;

      // Resolve original PDF fonts per rawItem for accurate original character horizontal mapping
      const origFontByKey = new Map();
      for (const ri of origLine.rawItems) {
        const fKey = `${ri.fontName || ''}:${ri.pdfFontSize}`;
        if (!origFontByKey.has(fKey)) {
          try {
            const res = await this.resolveBestPdfFontForPatch(
              pdfLibDoc,
              pdfPage,
              PDFLib,
              {
                fontKey: 'auto',
                pdfFontSize: ri.pdfFontSize || origLine.pdfFontSize,
                originalFontSize: ri.pdfFontSize || origLine.pdfFontSize,
                originalText: ri.str,
                originalWidthPdf: ri.width / vp.scale,
                horizScale: ri.horizScale,
                hasMixedOrigSizes: false,
                pdfJsFontName: ri.fontName || origLine.pdfJsFontName,
                fontProfile: ri.fontProfile || origLine.fontProfile,
                detectedFontKey: origLine.fontKey,
              },
              ri.str,
              fontCache,
              pageFontsCache
            );
            origFontByKey.set(fKey, res);
          } catch {
            origFontByKey.set(fKey, {
              font: resolvedRuns[0].font,
              calibratedSize: ri.pdfFontSize || resolvedRuns[0].calibratedSize,
            });
          }
        }
      }

      // Build exact character-by-character CSS [left, right] map across origLine.text
      let builtOrig = '';
      const charBoxesCss = [];
      let prevItemRightCss = 0;

      for (let idx = 0; idx < origLine.rawItems.length; idx++) {
        const ri = origLine.rawItems[idx];
        if (idx > 0) {
          const gap = ri.left - prevItemRightCss;
          const sep = fragmentSeparator(builtOrig, ri.str, gap, ri.fontH || origLine.fontH);
          if (sep) {
            const sepW = Math.max(0, ri.left - prevItemRightCss) / sep.length;
            for (let s = 0; s < sep.length; s++) {
              const sx0 = prevItemRightCss + s * sepW;
              charBoxesCss.push({ left: sx0, right: sx0 + sepW });
            }
            builtOrig += sep;
          }
        }

        const fRec = origFontByKey.get(`${ri.fontName || ''}:${ri.pdfFontSize}`) || resolvedRuns[0];
        const str = ri.str || '';
        const itemW = Math.max(0.5, ri.width);
        const weights = [];
        let nonSpaceSum = 0;
        let allSum = 0;
        const spaceIdxs = [];

        for (let c = 0; c < str.length; c++) {
          const ch = str[c];
          let wCss = (ri.fontH || origLine.fontH) * (/\s/.test(ch) ? 0.25 : 0.5);
          try {
            wCss = measurePdfTextSafe(fRec.font, ch, fRec.calibratedSize) * vp.scale;
          } catch {
            // fallback char estimate
          }
          weights.push(wCss);
          allSum += wCss;
          if (/\s/.test(ch)) spaceIdxs.push(c);
          else nonSpaceSum += wCss;
        }

        const charWidths = new Array(str.length).fill(0);
        if (spaceIdxs.length > 0 && nonSpaceSum > 0 && itemW >= nonSpaceSum * 0.96) {
          const glyphScale = Math.min(1, itemW / nonSpaceSum);
          let usedNonSpace = 0;
          for (let c = 0; c < str.length; c++) {
            if (!/\s/.test(str[c])) {
              charWidths[c] = weights[c] * glyphScale;
              usedNonSpace += charWidths[c];
            }
          }
          const eachSp = Math.max(0, itemW - usedNonSpace) / spaceIdxs.length;
          for (const si of spaceIdxs) charWidths[si] = eachSp;
        } else {
          const ratio = allSum > 0 ? itemW / allSum : 1 / Math.max(1, str.length);
          for (let c = 0; c < str.length; c++) {
            charWidths[c] = allSum > 0 ? weights[c] * ratio : itemW * ratio;
          }
        }

        let cx = ri.left;
        for (let c = 0; c < str.length; c++) {
          charBoxesCss.push({ left: cx, right: cx + charWidths[c] });
          cx += charWidths[c];
        }
        builtOrig += str;
        prevItemRightCss = Math.max(prevItemRightCss, ri.left + ri.width);
      }

      builtOrig = builtOrig.replace(/[\u00a0\u202f\u2007]/g, ' ');
      if (builtOrig !== origTextNorm || charBoxesCss.length !== builtOrig.length) return false;

      const toPdfX = (cssX) => vp.convertToPdfPoint(cssX + offX, origLine.baselineY + offY)[0];
      const [lineLeftPdf, tyBaseline] = vp.convertToPdfPoint(origLine.left + offX, origLine.baselineY + offY);
      const [lineRightPdf] = vp.convertToPdfPoint(origLine.left + origLine.width + offX, origLine.baselineY + offY);
      if (lineRightPdf <= lineLeftPdf) return false;

      // Extract original words & their predicted typographic bounds
      const origWords = [];
      const wordRe = /\S+/g;
      let wm;
      while ((wm = wordRe.exec(builtOrig))) {
        const wStart = wm.index;
        const wEnd = wStart + wm[0].length;
        const drawLeftCss = charBoxesCss[wStart].left;
        const advanceRightCss = charBoxesCss[wEnd - 1].right;
        origWords.push({
          word: wm[0],
          start: wStart,
          end: wEnd,
          drawLeftCss,
          advanceRightCss,
          drawLeftPdf: toPdfX(drawLeftCss),
          advanceRightPdf: toPdfX(advanceRightCss),
          inkRightPdf: toPdfX(advanceRightCss),
        });
      }
      if (!origWords.length) return false;

      // Refine inter-word safe white-out cut midpoints & rightmost ink columns directly on #pdfCanvas!
      const m = origWords.length;
      const cutCss = new Array(m + 1);
      cutCss[0] = origLine.left - 1.8;
      cutCss[m] = origLine.left + origLine.width + 1.8;
      for (let b = 1; b < m; b++) {
        cutCss[b] = (origWords[b - 1].advanceRightCss + origWords[b].drawLeftCss) * 0.5;
      }

      const bg = hexToRgb01(blk.bgHex || '#ffffff');
      if (ctx.canvas && ctx.canvas.width > 4 && ctx.canvas.height > 4) {
        try {
          const dispW = ctx.cropTransform?.displayWidth || vp.width;
          const dispH = ctx.cropTransform?.displayHeight || vp.height;
          const sx = ctx.canvas.width / dispW;
          const sy = ctx.canvas.height / dispH;
          const sLeftCss = Math.max(0, origLine.left - 2.5);
          const sRightCss = Math.min(dispW, origLine.left + origLine.width + 2.5);
          const sTopCss = Math.max(0, origLine.baselineY - origLine.fontH * 0.78);
          const sBotCss = Math.min(dispH, origLine.baselineY + origLine.fontH * 0.22);
          const px0 = Math.max(0, Math.floor(sLeftCss * sx));
          const px1 = Math.min(ctx.canvas.width, Math.ceil(sRightCss * sx));
          const py0 = Math.max(0, Math.floor(sTopCss * sy));
          const py1 = Math.min(ctx.canvas.height, Math.ceil(sBotCss * sy));
          const pw = px1 - px0;
          const ph = py1 - py0;

          if (pw > 6 && ph > 3) {
            const img = ctx.canvas.getContext('2d').getImageData(px0, py0, pw, ph).data;
            const bR = bg.r * 255;
            const bG = bg.g * 255;
            const bB = bg.b * 255;
            const colHasInk = new Uint8Array(pw);
            for (let x = 0; x < pw; x++) {
              for (let y = 0; y < ph; y++) {
                const p = (y * pw + x) * 4;
                if (Math.hypot(img[p] - bR, img[p + 1] - bG, img[p + 2] - bB) > 28) {
                  colHasInk[x] = 1;
                  break;
                }
              }
            }

            const searchPadCss = Math.max(2.5, origLine.fontH * 0.3);
            for (let b = 1; b < m; b++) {
              const targetMidCss = (origWords[b - 1].advanceRightCss + origWords[b].drawLeftCss) * 0.5;
              const winX0 = Math.max(0, Math.floor((origWords[b - 1].advanceRightCss - searchPadCss) * sx) - px0);
              const winX1 = Math.min(pw - 1, Math.ceil((origWords[b].drawLeftCss + searchPadCss) * sx) - px0);
              let bestRun = null;
              let rStart = -1;
              for (let x = winX0; x <= winX1 + 1; x++) {
                const blank = x <= winX1 && colHasInk[x] === 0;
                if (blank && rStart === -1) rStart = x;
                else if (!blank && rStart !== -1) {
                  const rEnd = x - 1;
                  const midCss = (px0 + (rStart + rEnd + 1) * 0.5) / sx;
                  const dist = Math.abs(midCss - targetMidCss);
                  const score = dist - (rEnd - rStart + 1) * 0.15;
                  if (!bestRun || score < bestRun.score) {
                    bestRun = { midCss, score };
                  }
                  rStart = -1;
                }
              }
              if (bestRun) cutCss[b] = bestRun.midCss;
            }

            // Record exact rightmost rendered ink X of each original word for Tier-1 pure letter append!
            for (let w = 0; w < m; w++) {
              const wx0 = Math.max(0, Math.floor(cutCss[w] * sx) - px0);
              const wx1 = Math.min(pw - 1, Math.ceil(cutCss[w + 1] * sx) - px0);
              let lastInk = -1;
              for (let x = wx1; x >= wx0; x--) {
                if (colHasInk[x]) {
                  lastInk = x;
                  break;
                }
              }
              if (lastInk !== -1) {
                const inkRightCss = (px0 + lastInk + 1) / sx;
                origWords[w].inkRightPdf = toPdfX(inkRightCss);
              }
            }
          }
        } catch {
          // Canvas pixel refinement optional; predicted char boxes remain valid
        }
      }

      const cutPdf = cutCss.map((c) => toPdfX(c));

      // Helpers to measure & draw arbitrary character slices of newPlain across resolvedRuns
      const measureNewSlicePdf = (cStart, cEnd) => {
        let total = 0;
        for (const rr of resolvedRuns) {
          const s = Math.max(cStart, rr.start);
          const e = Math.min(cEnd, rr.end);
          if (e > s) {
            const sub = rr.text.slice(s - rr.start, e - rr.start);
            total += measurePdfTextSafe(rr.font, sub, rr.calibratedSize);
          }
        }
        return total;
      };

      let carrierFallbackFont = null;
      let visibleFallbackFont = null;

      const drawNewSlicePdf = async (cStart, cEnd, xPdf, yPdf, opacityVal = 1, appendTrailingSpace = false) => {
        let curX = xPdf;
        const matching = [];
        for (const rr of resolvedRuns) {
          const s = Math.max(cStart, rr.start);
          const e = Math.min(cEnd, rr.end);
          if (e > s) matching.push({ rr, sub: rr.text.slice(s - rr.start, e - rr.start) });
        }
        for (let i = 0; i < matching.length; i++) {
          const { rr, sub } = matching[i];
          const textOut = appendTrailingSpace && i === matching.length - 1 ? `${sub} ` : sub;
          const c = hexToRgb01(rr.runInkHex);
          const colorObj = PDFLib.rgb(c.r, c.g, c.b);

          if (opacityVal === 0) {
            // Invisible PDF.js text-layer carrier: must include real ' ' space & full Unicode without ever drawing .notdef
            if (fontSupportsAllGlyphs(rr.font, textOut, { allowMissingWhitespace: false })) {
              pdfPage.drawText(textOut, {
                x: curX,
                y: yPdf,
                size: rr.calibratedSize,
                font: rr.font,
                color: colorObj,
                opacity: 0,
              });
            } else {
              if (!carrierFallbackFont) {
                carrierFallbackFont = await this.embedCachedBuiltinFont(pdfLibDoc, PDFLib, 'sans', fontCache);
              }
              pdfPage.drawText(textOut, {
                x: curX,
                y: yPdf,
                size: rr.calibratedSize,
                font: carrierFallbackFont,
                color: colorObj,
                opacity: 0,
              });
            }
            curX += measurePdfTextSafe(rr.font, sub, rr.calibratedSize);
          } else {
            let drawFont = rr.font;
            if (!fontSupportsAllGlyphs(drawFont, sub, { allowMissingWhitespace: true })) {
              if (!visibleFallbackFont) {
                visibleFallbackFont = await this.embedCachedBuiltinFont(
                  pdfLibDoc,
                  PDFLib,
                  blk.detectedFontKey || 'serif',
                  fontCache
                );
              }
              drawFont = visibleFallbackFont;
            }
            const opts = {
              x: curX,
              y: yPdf,
              size: rr.calibratedSize,
              font: drawFont,
              color: colorObj,
            };
            if (opacityVal < 1) opts.opacity = opacityVal;
            drawPdfTextSafe(pdfPage, textOut, opts);
            curX += measurePdfTextSafe(drawFont, sub, rr.calibratedSize);
          }
        }
        return curX;
      };

      const newWords = [];
      const nwRe = /\S+/g;
      let nm;
      while ((nm = nwRe.exec(newPlain))) {
        const s = nm.index;
        const e = s + nm[0].length;
        newWords.push({
          word: nm[0],
          start: s,
          end: e,
          widthPdf: measureNewSlicePdf(s, e),
        });
      }
      if (!newWords.length) return false;
      const k = newWords.length;

      const baseRR = resolvedRuns[0];
      const normalSpacePdf = safeSpaceWidthPdf(baseRR.font, baseRR.calibratedSize);
      let origAvgSpacePdf = normalSpacePdf;
      if (m >= 2) {
        let gapSum = 0;
        for (let i = 1; i < m; i++) {
          gapSum += Math.max(normalSpacePdf * 0.5, origWords[i].drawLeftPdf - origWords[i - 1].advanceRightPdf);
        }
        origAvgSpacePdf = Math.max(
          normalSpacePdf * 0.68,
          Math.min(normalSpacePdf * 2.5, gapSum / (m - 1))
        );
      }

      const maxColRightCss = Math.min(
        (blk.pageWidthCss || vp.width) - 10,
        Math.max(origLine.left + origLine.width + 6, blk.bodyRightCss || 0, origLine.left + (blk.colWidthCss || 0))
      );
      const maxColRightPdf = Math.min(pdfPageSize.width - 10, toPdfX(maxColRightCss));

      const [, yTop] = vp.convertToPdfPoint(origLine.left + offX, origLine.top + offY);
      const [, yBot] = vp.convertToPdfPoint(origLine.left + offX, origLine.top + origLine.height + offY);
      const whiteY = Math.min(yTop, yBot) - 0.9;
      const whiteH = Math.abs(yTop - yBot) + 1.8;

      const drawWhiteOutPdf = (xA, xB) => {
        const wx = Math.min(xA, xB);
        const ww = Math.abs(xB - xA);
        if (ww <= 0.2) return;
        pdfPage.drawRectangle({
          x: wx,
          y: whiteY,
          width: ww,
          height: whiteH,
          color: PDFLib.rgb(bg.r, bg.g, bg.b),
        });
      };

      const emitInvisibleLineCarrier = async (placements) => {
        for (let i = 0; i < placements.length; i++) {
          const wp = placements[i];
          await drawNewSlicePdf(wp.nw.start, wp.nw.end, wp.xPdf, tyBaseline, 0, i < placements.length - 1);
        }
      };

      // PATH 1: Same word count (m === k) -> check if every changed word fits cleanly in its own word slot!
      // Handles 1 changed word OR multiple separate changed words on the same line without touching any unchanged words!
      if (m === k) {
        let allSlotsFit = true;
        const changedIndices = [];
        for (let i = 0; i < m; i++) {
          if (origWords[i].word === newWords[i].word) continue;
          changedIndices.push(i);
          if (i < m - 1) {
            const avail = origWords[i + 1].drawLeftPdf - origWords[i].drawLeftPdf;
            const remGap = avail - newWords[i].widthPdf;
            const origGap = origWords[i + 1].drawLeftPdf - origWords[i].advanceRightPdf;
            if (remGap < normalSpacePdf * 0.42 || remGap > Math.max(origGap * 2.5, normalSpacePdf * 3.4)) {
              allSlotsFit = false;
              break;
            }
          } else if (origWords[i].drawLeftPdf + newWords[i].widthPdf > maxColRightPdf + 2.5) {
            allSlotsFit = false;
            break;
          }
        }

        if (allSlotsFit && changedIndices.length > 0) {
          for (const i of changedIndices) {
            const ow = origWords[i];
            const nw = newWords[i];
            const isPureAppend =
              nw.word.length > ow.word.length &&
              nw.word.startsWith(ow.word) &&
              !/[fF]$/.test(ow.word) &&
              !/[\u0600-\u06ff]/.test(nw.word);
            const expectedBearing = baseRR.calibratedSize * 0.045;
            const advanceMatchesInk =
              ow.inkRightPdf > ow.drawLeftPdf &&
              Math.abs(ow.advanceRightPdf - (ow.inkRightPdf + expectedBearing)) <= baseRR.calibratedSize * 0.16;

            if (isPureAppend && advanceMatchesInk) {
              // TIER 1: ZERO white-out! Draw ONLY the added letter(s) right at the end of the untouched word!
              const appendX = Math.max(ow.advanceRightPdf, ow.inkRightPdf + 0.18);
              await drawNewSlicePdf(nw.start + ow.word.length, nw.end, appendX, tyBaseline, 1, false);
            } else {
              // TIER 2: Surgical single-word white-out at canvas-verified 0-ink paper midpoints!
              drawWhiteOutPdf(cutPdf[i], cutPdf[i + 1]);
              await drawNewSlicePdf(nw.start, nw.end, ow.drawLeftPdf, tyBaseline, 1, false);
            }
          }

          await emitInvisibleLineCarrier(
            origWords.map((ow, idx) => ({ nw: newWords[idx], xPdf: ow.drawLeftPdf }))
          );
          return true;
        }
      }

      // Compute common unchanged prefix (p) & suffix (s) word counts
      let p = 0;
      while (p < m && p < k && origWords[p].word === newWords[p].word) p++;
      let s = 0;
      while (
        s < m - p &&
        s < k - p &&
        origWords[m - 1 - s].word === newWords[k - 1 - s].word
      ) {
        s++;
      }

      // PATH 2: Both prefix/suffix exist (s > 0) and replacement middle slice fits cleanly without moving suffix words!
      if (s > 0 && (p > 0 || s > 0)) {
        const slotStartPdf =
          p < m
            ? origWords[p].drawLeftPdf
            : p > 0
              ? origWords[p - 1].advanceRightPdf + origAvgSpacePdf
              : lineLeftPdf;
        const nextSuffixLeftPdf = origWords[m - s].drawLeftPdf;
        const midNew = newWords.slice(p, k - s);

        if (midNew.length > 0) {
          const midWordsW = midNew.reduce((acc, w) => acc + w.widthPdf, 0);
          const midSpaces = Math.max(0, midNew.length - 1);
          const midTotalW = midWordsW + midSpaces * origAvgSpacePdf;
          const remGap = nextSuffixLeftPdf - slotStartPdf - midTotalW;
          const origLastGap =
            p < m - s
              ? nextSuffixLeftPdf - origWords[m - s - 1].advanceRightPdf
              : origAvgSpacePdf;

          if (remGap >= normalSpacePdf * 0.42 && remGap <= Math.max(origLastGap * 2.5, normalSpacePdf * 3.4)) {
            if (p < m - s) {
              drawWhiteOutPdf(cutPdf[p], cutPdf[m - s]);
            }
            const midPlacements = [];
            let curX = slotStartPdf;
            for (const nw of midNew) {
              await drawNewSlicePdf(nw.start, nw.end, curX, tyBaseline, 1, false);
              midPlacements.push({ nw, xPdf: curX });
              curX += nw.widthPdf + origAvgSpacePdf;
            }
            const placements = [
              ...origWords.slice(0, p).map((ow, idx) => ({ nw: newWords[idx], xPdf: ow.drawLeftPdf })),
              ...midPlacements,
              ...origWords.slice(m - s).map((ow, idx) => ({
                nw: newWords[k - s + idx],
                xPdf: ow.drawLeftPdf,
              })),
            ];
            await emitInvisibleLineCarrier(placements);
            return true;
          }
        }
      }

      // PATH 3: Unchanged prefix words (p > 0) stay 100% untouched original PDF; reflow only the tail [p .. k-1]
      // on this single line while preserving the book's justified right margin!
      if (p > 0 && !blk.isCentered) {
        const tailNew = newWords.slice(p);
        if (tailNew.length === 0) {
          // Trailing words deleted -> white-out ONLY the deleted trailing words!
          if (p < m) drawWhiteOutPdf(cutPdf[p], cutPdf[m]);
          await emitInvisibleLineCarrier(
            origWords.slice(0, p).map((ow, idx) => ({ nw: newWords[idx], xPdf: ow.drawLeftPdf }))
          );
          return true;
        }

        const tailStartPdf =
          p < m ? origWords[p].drawLeftPdf : origWords[p - 1].advanceRightPdf + origAvgSpacePdf;
        const tailWordsW = tailNew.reduce((acc, w) => acc + w.widthPdf, 0);
        const tailSpaces = Math.max(0, tailNew.length - 1);
        const minTailTotal = tailWordsW + tailSpaces * (normalSpacePdf * 0.58);

        if (tailStartPdf + minTailTotal <= maxColRightPdf + 2.5) {
          let tailSpacePdf = origAvgSpacePdf;
          if (blk.isJustifiedFullLine && tailSpaces >= 1) {
            const justSp = (lineRightPdf - tailStartPdf - tailWordsW) / tailSpaces;
            if (justSp >= normalSpacePdf * 0.58 && justSp <= normalSpacePdf * 2.95) {
              tailSpacePdf = justSp;
            }
          }
          if (tailStartPdf + tailWordsW + tailSpaces * tailSpacePdf > maxColRightPdf + 2.5 && tailSpaces >= 1) {
            tailSpacePdf = Math.max(
              normalSpacePdf * 0.58,
              (maxColRightPdf - tailStartPdf - tailWordsW) / tailSpaces
            );
          }

          if (p < m) {
            drawWhiteOutPdf(cutPdf[p], cutPdf[m]);
          }
          const tailPlacements = [];
          let curX = tailStartPdf;
          for (const nw of tailNew) {
            await drawNewSlicePdf(nw.start, nw.end, curX, tyBaseline, 1, false);
            tailPlacements.push({ nw, xPdf: curX });
            curX += nw.widthPdf + tailSpacePdf;
          }
          const placements = [
            ...origWords.slice(0, p).map((ow, idx) => ({ nw: newWords[idx], xPdf: ow.drawLeftPdf })),
            ...tailPlacements,
          ];
          await emitInvisibleLineCarrier(placements);
          return true;
        }
      }

      return false;
    } catch (surgErr) {
      console.warn('Surgical line save fallback to standard line draw:', surgErr);
      return false;
    }
  }

  /**
   * Save structural multi-line changes from "Edito krejt faqen" (when user inserted lines with Enter,
   * merged/deleted lines across paragraphs, or expanded a line onto multiple wrapped rows).
   * Preserves untouched lines above (and below, when slot fits!) as 100% original PDF vector glyphs!
   */
  async saveFullPageStructuralReflow({
    ctx,
    pdfLibDoc,
    pdfPage,
    PDFLib,
    vp,
    offX,
    offY,
    pdfPageSize,
    fontCache,
    pageFontsCache,
    appliedPatchesForIndex,
  }) {
    const fp = this.fullPageState;
    if (!fp) return;
    const N = this.pageBlocks.length;
    const D = fp.currentLinesRuns || [];
    const M = D.length;

    const origFull = this.pageBlocks.map((b) => b.origLines[0]?.text || '').join('\n');
    const newFull = D.map((lr) => lr.map((r) => r.text).join('')).join('\n');
    appliedPatchesForIndex.push({
      type: N > 0 ? 'replace' : 'add',
      originalText: origFull,
      text: newFull,
    });

    const lineMatchesOrig = (domIdx, origIdx) => {
      const ls = this.pageBlocks[origIdx];
      if (!ls) return false;
      const origPlain = (ls.origLines?.[0]?.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
      const curRuns = D[domIdx] || [];
      const curPlain = curRuns
        .map((r) => String(r.text || ''))
        .join('')
        .replace(/[\u00a0\u202f\u2007]/g, ' ');
      if (curPlain !== origPlain) return false;
      return !curRuns.some(
        (r) =>
          Boolean(r._customColor) ||
          Boolean(r._customSize) ||
          Boolean(r._customFont) ||
          (r.fontKey && r.fontKey !== 'auto')
      );
    };

    let topSame = 0;
    while (topSame < N && topSame < M && lineMatchesOrig(topSame, topSame)) {
      topSame++;
    }

    let botSame = 0;
    while (
      botSame < N - topSame &&
      botSame < M - topSame &&
      lineMatchesOrig(M - 1 - botSame, N - 1 - botSame)
    ) {
      botSame++;
    }

    const wrapDomLine = async (domIdx) => {
      const paraRuns = D[domIdx] || [];
      const paraPlain = paraRuns.map((r) => String(r.text || '')).join('').replace(/[\u00a0\u202f\u2007]/g, ' ');
      const refBlock =
        (N > 0 ? this.pageBlocks[Math.min(domIdx, N - 1)] : null) || {
          origLeft: 42,
          origTop: 48,
          colWidthCss: Math.max(120, (fp.pageWidthCss || vp.width) - 84),
          lineStepCss: 18,
          pdfFontSize: this.selectedFontSize || 12,
          originalFontSize: this.selectedFontSize || 12,
          originalInkHex: '#141414',
          bgHex: '#ffffff',
          fontProfile: { fontKey: 'sans', isSerif: false, isBold: false, isItalic: false, isMono: false },
          detectedFontKey: 'sans',
          horizScale: 1,
          origLines: [{ left: 42, baselineY: 60, pdfFontSize: 12, text: '', originalWidthPdf: 200 }],
        };
      if (N > 0) this.ensureBlockMetricsSampled(refBlock);

      const leftCss = domIdx < N ? this.pageBlocks[domIdx].origLeft : refBlock.origLeft;
      const isCentered = domIdx < N ? Boolean(this.pageBlocks[domIdx].isCentered) : false;
      const [bodyTx] = vp.convertToPdfPoint(leftCss + offX, (refBlock.origLines?.[0]?.baselineY || 60) + offY);
      const colWidthPdf = (refBlock.colWidthCss || 300) / vp.scale;
      const maxWidthPdf = isCentered
        ? Math.max(40, Math.min(colWidthPdf, pdfPageSize.width - 24))
        : Math.max(40, Math.min(colWidthPdf, pdfPageSize.width - bodyTx - 12));

      if (!paraPlain.trim().length) {
        return [{ segs: [], leftCss, isCentered, refBlock }];
      }

      const matchedOrig = refBlock.origLines?.[0];
      const resolvedRuns = [];
      for (const run of paraRuns) {
        const runText = String(run.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
        if (!runText.length) continue;
        const runSize = Math.max(5, Math.min(72, Number(run.fontSize) || refBlock.pdfFontSize || 12));
        const runFontKey = run.fontKey || 'auto';
        const runInkHex =
          run._customColor && run.colorHex
            ? run.colorHex
            : refBlock.originalInkHex || run.colorHex || '#141414';
        const originalRun =
          refBlock.fontContexts?.[run.originalFontName] || fp.fontContexts?.[run.originalFontName];
        const runPatchCtx = {
          fontKey: runFontKey,
          pdfFontSize: runSize,
          originalFontSize: originalRun?.pdfFontSize || matchedOrig?.pdfFontSize || refBlock.pdfFontSize,
          originalText: originalRun?.originalText || matchedOrig?.text || '',
          originalWidthPdf: originalRun?.originalWidthPdf || matchedOrig?.originalWidthPdf || 0,
          visualAscentPdf: refBlock.visualAscentPdf || 0,
          horizScale: matchedOrig?.horizScale || refBlock.horizScale || 1,
          hasMixedOrigSizes: (matchedOrig?.itemRuns?.length || 0) > 1,
          pdfJsFontName: run.originalFontName || matchedOrig?.pdfJsFontName || refBlock.pdfJsFontName || '',
          fontProfile: originalRun?.fontProfile || matchedOrig?.fontProfile || refBlock.fontProfile,
          detectedFontKey: matchedOrig?.fontKey || refBlock.detectedFontKey || 'sans',
        };
        const { font, calibratedSize } = await this.resolveBestPdfFontForPatch(
          pdfLibDoc,
          pdfPage,
          PDFLib,
          runPatchCtx,
          runText,
          fontCache,
          pageFontsCache
        );
        const canDrawDirect = fontSupportsAllGlyphs(font, runText, { allowMissingWhitespace: true });
        resolvedRuns.push({
          text: runText,
          runSize,
          runFontKey,
          runInkHex,
          runPatchCtx,
          font,
          calibratedSize,
          canDrawDirect,
        });
      }

      const measureTok = (tok, rr) => {
        if (!tok) return 0;
        if (rr.canDrawDirect) {
          try {
            return measurePdfTextSafe(rr.font, tok, rr.calibratedSize);
          } catch {
            // fallback
          }
        }
        return tok.length * rr.calibratedSize * 0.55;
      };

      const outLines = [];
      let cur = [];
      let curW = 0;
      const pushTok = (tok, rr) => {
        const w = measureTok(tok, rr);
        const last = cur[cur.length - 1];
        if (
          last &&
          last.font === rr.font &&
          last.calibratedSize === rr.calibratedSize &&
          last.runInkHex === rr.runInkHex &&
          last.canDrawDirect === rr.canDrawDirect
        ) {
          last.text += tok;
          last.width += w;
        } else {
          cur.push({ ...rr, text: tok, width: w });
        }
        curW += w;
      };

      for (const rr of resolvedRuns) {
        const tokens = rr.text.match(/\s+|\S+/g) || [];
        for (const tok of tokens) {
          const isSp = /^\s+$/.test(tok);
          if (isSp && cur.length === 0) continue;
          const w = measureTok(tok, rr);
          if (!isSp && cur.length > 0 && curW + w > maxWidthPdf + 1.5) {
            const tail = cur[cur.length - 1];
            if (tail && /\s+$/.test(tail.text)) {
              tail.text = tail.text.replace(/\s+$/, '');
              tail.width = measureTok(tail.text, tail);
              if (!tail.text) cur.pop();
            }
            outLines.push({ segs: cur, leftCss, isCentered, refBlock });
            cur = [];
            curW = 0;
          }
          pushTok(tok, rr);
        }
      }
      if (cur.length) {
        const tail = cur[cur.length - 1];
        if (tail && /\s+$/.test(tail.text)) {
          tail.text = tail.text.replace(/\s+$/, '');
          tail.width = measureTok(tail.text, tail);
          if (!tail.text) cur.pop();
        }
        if (cur.length) outLines.push({ segs: cur, leftCss, isCentered, refBlock });
      }
      return outLines.length ? outLines : [{ segs: [], leftCss, isCentered, refBlock }];
    };

    const whiteOutOrigRange = (startOrig, endOrigExclusive) => {
      for (let i = startOrig; i < endOrigExclusive; i++) {
        const ls = this.pageBlocks[i];
        if (!ls) continue;
        this.ensureBlockMetricsSampled(ls);
        const bg = hexToRgb01(ls.bgHex || '#ffffff');
        for (const ln of ls.origLines) {
          const [x1, yTop] = vp.convertToPdfPoint(ln.left + offX, ln.top + offY);
          const [x2, yBot] = vp.convertToPdfPoint(ln.left + ln.width + offX, ln.top + ln.height + offY);
          pdfPage.drawRectangle({
            x: Math.min(x1, x2) - 1.6,
            y: Math.min(yTop, yBot) - 1.0,
            width: Math.abs(x2 - x1) + 3.2,
            height: Math.abs(yTop - yBot) + 2.0,
            color: PDFLib.rgb(bg.r, bg.g, bg.b),
          });
        }
      }
    };

    const computeVisualBaselinesCss = (count, startOrigIdx, slotLimitExclusive = N) => {
      const refStepCss =
        this.pageBlocks[Math.min(startOrigIdx, Math.max(0, N - 1))]?.lineStepCss || 18;
      let prevBaseCss =
        startOrigIdx > 0 && this.pageBlocks[startOrigIdx - 1]?.origLines?.[0]
          ? this.pageBlocks[startOrigIdx - 1].origLines[0].baselineY
          : 44;
      const out = [];
      for (let v = 0; v < count; v++) {
        const slotBlock =
          startOrigIdx + v < slotLimitExclusive ? this.pageBlocks[startOrigIdx + v] : null;
        const slotBase = slotBlock?.origLines?.[0]?.baselineY;
        const cssBaselineY =
          slotBase && slotBase > prevBaseCss + 4
            ? slotBase
            : v === 0 && slotBase
              ? slotBase
              : prevBaseCss + refStepCss;
        prevBaseCss = cssBaselineY;
        out.push(cssBaselineY);
      }
      return out;
    };

    const drawVisualLinesWithBaselines = async (vLines, baselinesCss) => {
      for (let v = 0; v < vLines.length; v++) {
        const vl = vLines[v];
        const cssBaselineY = baselinesCss[v];
        if (!vl.segs || !vl.segs.length) continue;
        const [tx, ty] = vp.convertToPdfPoint(vl.leftCss + offX, cssBaselineY + offY);
        const [centerPdfX] = vp.convertToPdfPoint(
          (vl.refBlock.origLeft + (vl.refBlock.origWidth || 120) / 2) + offX,
          cssBaselineY + offY
        );
        const totalW = vl.segs.reduce((s, seg) => s + (seg.width || 0), 0);
        let cursorX = vl.isCentered ? Math.max(12, centerPdfX - totalW / 2) : tx;

        for (const seg of vl.segs) {
          if (!seg.text) continue;
          if (seg.canDrawDirect && fontSupportsAllGlyphs(seg.font, seg.text, { allowMissingWhitespace: true })) {
            const c = hexToRgb01(seg.runInkHex);
            cursorX = drawPdfTextSafe(pdfPage, seg.text, {
              x: cursorX,
              y: ty,
              size: seg.calibratedSize,
              font: seg.font,
              color: PDFLib.rgb(c.r, c.g, c.b),
            });
          } else {
            const st = this.getFontVisualStyle(seg.runFontKey, seg.runPatchCtx);
            const fallback = await renderTextFallbackPng(
              seg.text,
              seg.runSize,
              st.cssFamily,
              st.cssWeight,
              st.cssStyle,
              seg.runInkHex
            );
            const pngImg = await pdfLibDoc.embedPng(fallback.pngBytes);
            const padPt = 4 / 3;
            pdfPage.drawImage(pngImg, {
              x: cursorX - padPt,
              y: ty - fallback.pdfDescent,
              width: fallback.pdfWidth,
              height: fallback.pdfHeight,
            });
            cursorX += Math.max(0, fallback.pdfWidth - padPt * 2);
          }
        }
      }
    };

    // Preserve untouched bottom lines [N - botSame .. N - 1] whenever possible!
    if (N > 0 && botSame > 0) {
      const firstBotOrig = N - botSame;
      const midVisual = [];
      for (let d = topSame; d < M - botSame; d++) {
        midVisual.push(...(await wrapDomLine(d)));
      }

      const midBaselines = computeVisualBaselinesCss(midVisual.length, topSame, firstBotOrig);
      const refStepCss =
        this.pageBlocks[Math.min(topSame, Math.max(0, N - 1))]?.lineStepCss || 18;
      const refFontH =
        this.pageBlocks[Math.min(topSame, Math.max(0, N - 1))]?.origLines?.[0]?.fontH ||
        refStepCss * 0.75;
      const lastMidBaseCss = midBaselines.length
        ? midBaselines[midBaselines.length - 1]
        : topSame > 0
          ? this.pageBlocks[topSame - 1].origLines[0].baselineY
          : 44;
      const firstBotBlock = this.pageBlocks[firstBotOrig];

      // Case A: Edited middle fits inside existing slots OR above first untouched bottom line without moving it!
      if (
        midVisual.length <= firstBotOrig - topSame ||
        lastMidBaseCss + refFontH * 0.3 <= firstBotBlock.origTop + 1.5
      ) {
        whiteOutOrigRange(topSame, firstBotOrig);
        await drawVisualLinesWithBaselines(midVisual, midBaselines);
        return;
      }

      // Case B: Edited middle pushes into firstBotBlock -> shift ONLY lines up to the first absorbing paragraph gap,
      // and preserve 100% of shifted untouched lines' original book pixels + invisible text-layer carrier!
      const requiredFirstBotBaseCss = lastMidBaseCss + refStepCss;
      const shiftDeltaCss = Math.max(
        0,
        requiredFirstBotBaseCss - (firstBotBlock.origLines?.[0]?.baselineY || firstBotBlock.origTop)
      );

      let stopOrig = firstBotOrig + 1;
      while (stopOrig < N) {
        const prevLn = this.pageBlocks[stopOrig - 1]?.origLines?.[0];
        const nextBlk = this.pageBlocks[stopOrig];
        if (prevLn && nextBlk && prevLn.top + prevLn.height + shiftDeltaCss <= nextBlk.origTop + 1.0) {
          break;
        }
        stopOrig++;
      }

      const dispW = ctx?.cropTransform?.displayWidth || vp.width;
      const dispH = ctx?.cropTransform?.displayHeight || vp.height;
      const shiftedCutouts = new Map();

      if (ctx?.canvas && ctx.canvas.width > 4 && ctx.canvas.height > 4) {
        for (let origIdx = firstBotOrig; origIdx < stopOrig; origIdx++) {
          const ln = this.pageBlocks[origIdx]?.origLines?.[0];
          if (!ln) continue;
          const prevLn = origIdx > 0 ? this.pageBlocks[origIdx - 1]?.origLines?.[0] : null;
          const nextLn = origIdx + 1 < N ? this.pageBlocks[origIdx + 1]?.origLines?.[0] : null;
          let cTop = Math.max(0, ln.top - 0.5);
          if (prevLn) cTop = Math.max(cTop, (prevLn.top + prevLn.height + ln.top) * 0.5);
          let cBot = Math.min(dispH, ln.top + ln.height + 0.5);
          if (nextLn) cBot = Math.min(cBot, (ln.top + ln.height + nextLn.top) * 0.5);
          const cLeft = Math.max(0, ln.left - 1.5);
          const cRight = Math.min(dispW, ln.left + ln.width + 1.5);
          if (cRight - cLeft > 6 && cBot - cTop > 4 && cBot + shiftDeltaCss <= dispH - 1) {
            const cut = await captureCanvasRegionCutout(
              ctx.canvas,
              cLeft,
              cTop,
              cRight - cLeft,
              cBot - cTop,
              dispW,
              dispH
            );
            if (cut?.pngBytes) {
              shiftedCutouts.set(origIdx, {
                pngBytes: cut.pngBytes,
                left: cLeft,
                top: cTop,
                width: cRight - cLeft,
                height: cBot - cTop,
              });
            }
          }
        }
      }

      whiteOutOrigRange(topSame, stopOrig);
      await drawVisualLinesWithBaselines(midVisual, midBaselines);

      let carrierFont = null;
      for (let origIdx = firstBotOrig; origIdx < stopOrig; origIdx++) {
        const ls = this.pageBlocks[origIdx];
        const ln = ls?.origLines?.[0];
        if (!ln) continue;
        const cut = shiftedCutouts.get(origIdx);
        if (cut) {
          const [nx1, nyTop] = vp.convertToPdfPoint(cut.left + offX, cut.top + shiftDeltaCss + offY);
          const [nx2, nyBot] = vp.convertToPdfPoint(
            cut.left + cut.width + offX,
            cut.top + cut.height + shiftDeltaCss + offY
          );
          const pngImg = await pdfLibDoc.embedPng(cut.pngBytes);
          pdfPage.drawImage(pngImg, {
            x: Math.min(nx1, nx2),
            y: Math.min(nyTop, nyBot),
            width: Math.abs(nx2 - nx1),
            height: Math.abs(nyTop - nyBot),
          });
          if (!carrierFont) {
            carrierFont = await this.embedCachedBuiltinFont(pdfLibDoc, PDFLib, 'sans', fontCache);
          }
          const [cxPdf, cyPdf] = vp.convertToPdfPoint(ln.left + offX, ln.baselineY + shiftDeltaCss + offY);
          const carrierText = String(ln.text || '').replace(/[\u00a0\u202f\u2007]/g, ' ');
          if (carrierText.trim()) {
            drawPdfTextSafe(pdfPage, carrierText, {
              x: cxPdf,
              y: cyPdf,
              size: ln.pdfFontSize || ls.pdfFontSize || 11,
              font: carrierFont,
              color: PDFLib.rgb(0, 0, 0),
              opacity: 0,
            });
          }
        } else {
          const domIdx = M - (N - origIdx);
          const vLines = await wrapDomLine(domIdx);
          const baseY = ln.baselineY + shiftDeltaCss;
          const vBaselines = vLines.map((_, idx) => baseY + idx * refStepCss);
          await drawVisualLinesWithBaselines(vLines, vBaselines);
        }
      }
      return;
    }

    // Fallback when all lines from topSame..M were modified down to the bottom of the page
    const tailVisual = [];
    for (let d = topSame; d < M; d++) {
      tailVisual.push(...(await wrapDomLine(d)));
    }
    if (N > 0) whiteOutOrigRange(topSame, N);
    const tailBaselines = computeVisualBaselinesCss(tailVisual.length, topSame, N);
    await drawVisualLinesWithBaselines(tailVisual, tailBaselines);
  }

  async downloadCurrentPdf() {
    const ctx = this.callbacks.getCurrentContext();
    const buf = await this.callbacks.getCurrentPdfBuffer();
    if (!buf) return;
    const blob = new Blob([buf], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (ctx?.book?.title || 'libroteka')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-');
    a.download = `${safeName}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.callbacks.notify('Skedari PDF u shkarkua!', 'success');
  }
}
