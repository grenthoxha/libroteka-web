/**
 * Reader Pro Extras for Libroteka:
 *  - PDF Table of Contents / Outline extractor (Kapitujt)
 *  - Audio Reader (Text-to-Speech via Web Speech API) with speed control & auto page-turn
 *  - Reading Focus Timer (Pomodoro) with gentle Web Audio chime
 *  - On-demand OCR for Scanned PDFs (Tesseract.js v5 supporting sqi + eng)
 *  - Colored Highlights & Notes -> Obsidian-ready Markdown (.md) Exporter
 */

/**
 * Extract Table of Contents (Kapitujt) from a PDFDocumentProxy.
 * Returns flat array: Array<{ title: string, page: number, depth: number }>
 */
import { cleanQuoteText } from './pdf-text-utils.js?v=53';

export async function extractPdfOutline(pdfDoc) {
  if (!pdfDoc) return [];
  try {
    const outline = await pdfDoc.getOutline();
    if (!outline || !outline.length) return [];

    const flat = [];
    const walk = async (items, depth) => {
      for (const item of items) {
        let pageNum = null;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') {
            dest = await pdfDoc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const ref = dest[0];
            if (typeof ref === 'number') {
              pageNum = ref + 1;
            } else {
              const idx = await pdfDoc.getPageIndex(ref);
              pageNum = idx + 1;
            }
          }
        } catch {
          // ignore unresolved outline destination
        }

        if (item.title && pageNum && pageNum >= 1 && pageNum <= pdfDoc.numPages) {
          flat.push({
            title: item.title.trim(),
            page: pageNum,
            depth: Math.min(depth, 3),
          });
        }
        if (Array.isArray(item.items) && item.items.length) {
          await walk(item.items, depth + 1);
        }
      }
    };

    await walk(outline, 0);
    return flat;
  } catch (err) {
    console.warn('Could not read PDF outline:', err);
    return [];
  }
}

/**
 * Audio Reader (Text-to-Speech) Controller
 */
export class AudioTtsController {
  constructor({ getCurrentPageText, onPageFinished, onStateChange, notify }) {
    this.getCurrentPageText = getCurrentPageText;
    this.onPageFinished = onPageFinished;
    this.onStateChange = onStateChange;
    this.notify = notify;

    this.speaking = false;
    this.paused = false;
    this.rate = 1.0;
    this.rates = [0.85, 1.0, 1.25, 1.5, 1.75];
  }

  isSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  toggle() {
    if (!this.isSupported()) {
      this.notify('Shfletuesi nuk e mbështet leximin me zë (TTS).', 'error');
      return;
    }
    if (this.speaking) {
      this.stop();
    } else {
      this.speakCurrentPage();
    }
  }

  cycleSpeed() {
    const idx = this.rates.indexOf(this.rate);
    this.rate = this.rates[(idx + 1) % this.rates.length];
    this.onStateChange({ speaking: this.speaking, rate: this.rate });
    if (this.speaking) {
      this.stop(true);
      this.speakCurrentPage();
    }
  }

  speakCurrentPage() {
    if (!this.isSupported()) return;
    const rawText = (this.getCurrentPageText() || '').replace(/\s+/g, ' ').trim();
    if (!rawText) {
      this.notify('Kjo faqe nuk ka tekst për t\'u lexuar me zë.', 'info');
      this.stop();
      return;
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(rawText);
    utter.rate = this.rate;

    // Pick Albanian voice if installed on Android/Windows, otherwise default voice
    const voices = window.speechSynthesis.getVoices();
    const sqVoice = voices.find((v) => v.lang?.toLowerCase().startsWith('sq'));
    if (sqVoice) {
      utter.voice = sqVoice;
      utter.lang = sqVoice.lang;
    }

    this.speaking = true;
    this.paused = false;
    this.onStateChange({ speaking: true, rate: this.rate });

    utter.onend = () => {
      if (!this.speaking) return;
      const moved = this.onPageFinished();
      if (moved) {
        setTimeout(() => {
          if (this.speaking) this.speakCurrentPage();
        }, 450);
      } else {
        this.stop();
      }
    };

    utter.onerror = (e) => {
      if (e.error !== 'interrupted' && e.error !== 'canceled') {
        this.stop();
      }
    };

    window.speechSynthesis.speak(utter);
  }

  stop(silent = false) {
    this.speaking = false;
    this.paused = false;
    if (this.isSupported()) {
      window.speechSynthesis.cancel();
    }
    if (!silent) {
      this.onStateChange({ speaking: false, rate: this.rate });
    }
  }
}

/**
 * Reading Focus Timer (Pomodoro) Controller
 */
export class FocusTimerController {
  constructor({ onTick, onComplete }) {
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.running = false;
    this.presetMinutes = 20;
    this.remainingSec = 20 * 60;
    this.intervalId = null;
  }

  format() {
    const m = Math.floor(this.remainingSec / 60);
    const s = this.remainingSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  setPreset(minutes) {
    this.stop();
    this.presetMinutes = minutes;
    this.remainingSec = minutes * 60;
    this.onTick({ running: false, display: this.format(), minutes });
  }

  toggle() {
    if (this.running) {
      this.pause();
    } else {
      this.start();
    }
  }

  start() {
    if (this.running) return;
    if (this.remainingSec <= 0) this.remainingSec = this.presetMinutes * 60;
    this.running = true;
    this.onTick({ running: true, display: this.format(), minutes: this.presetMinutes });
    this.intervalId = setInterval(() => {
      this.remainingSec--;
      if (this.remainingSec <= 0) {
        this.remainingSec = 0;
        this.stop();
        this.playGentleChime();
        this.onComplete(this.presetMinutes);
      } else {
        this.onTick({ running: true, display: this.format(), minutes: this.presetMinutes });
      }
    }, 1000);
  }

  pause() {
    this.running = false;
    clearInterval(this.intervalId);
    this.intervalId = null;
    this.onTick({ running: false, display: this.format(), minutes: this.presetMinutes });
  }

  stop() {
    this.pause();
  }

  playGentleChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(528, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.35);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.8);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.85);
    } catch {
      // ignore audio restrictions
    }
  }
}

/**
 * On-Demand OCR Engine for Scanned PDFs (uses Tesseract.js v5 from jsDelivr)
 */
let tesseractLoadPromise = null;

function loadTesseractJs() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoadPromise) return tesseractLoadPromise;
  tesseractLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => {
      tesseractLoadPromise = null;
      reject(new Error('Nuk u ngarkua motori OCR (Tesseract.js). Kontrollo lidhjen e internetit.'));
    };
    document.head.appendChild(s);
  });
  return tesseractLoadPromise;
}

export async function runPdfOcr(pdfDoc, pageNumbers, lang = 'sqi+eng', onProgress = () => {}) {
  onProgress({ stage: 'Duke ngarkuar motorin OCR...', percent: 4 });
  const Tesseract = await loadTesseractJs();

  onProgress({ stage: `Duke përgatitur gjuhën (${lang})...`, percent: 10 });
  const worker = await Tesseract.createWorker(lang);

  const extracted = [];
  try {
    for (let i = 0; i < pageNumbers.length; i++) {
      const pNum = pageNumbers[i];
      const basePct = 12 + Math.round((i / pageNumbers.length) * 84);
      onProgress({
        stage: `Duke lexuar skanimin — Faqja ${pNum} (${i + 1}/${pageNumbers.length})...`,
        percent: basePct,
      });

      const page = await pdfDoc.getPage(pNum);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      page.cleanup();

      const { data } = await worker.recognize(canvas);
      extracted.push({ page: pNum, text: (data?.text || '').trim() });
    }
    onProgress({ stage: 'OCR përfundoi me sukses!', percent: 100 });
  } finally {
    await worker.terminate();
  }

  return extracted;
}

/**
 * Export a book's Colored Highlights, Notes, Bookmarks & Flashcards to Obsidian-ready Markdown (.md)
 */
export function exportBookNotesToMarkdown(book, pagesText = []) {
  const lines = [];
  lines.push(`# ${book.title}`);
  if (book.author) lines.push(`**Autori:** ${book.author}`);
  if (book.tags?.length) lines.push(`**Kategori:** ${book.tags.map((t) => `#${t.replace(/\s+/g, '_')}`).join(' ')}`);
  lines.push(`**Faqe:** ${book.pageCount || '?'} • **Eksportuar:** ${new Date().toLocaleDateString('sq-AL')}`);
  lines.push('');

  const highlights = coalesceContinuousHighlights(book.highlights || [], pagesText);
  if (highlights.length) {
    lines.push('## Nënvizime & Shënime');
    lines.push('');
    const colorEmojis = { yellow: '🟡', green: '🟢', pink: '🩷', blue: '🔵' };
    for (const h of highlights) {
      const badge = colorEmojis[h.color] || '🟡';
      lines.push(`### ${badge} Faqja ${h.page || 1}`);
      if (h.quote) lines.push(`> ${h.quote.replace(/\n+/g, '\n> ')}`);
      if (h.note) lines.push(`\n**Shënim:** ${h.note}`);
      lines.push('');
    }
  }

  const bookmarks = [...(book.bookmarks || [])].sort((a, b) => a.page - b.page);
  if (bookmarks.length) {
    lines.push('## Faqerojtës');
    lines.push('');
    for (const bm of bookmarks) {
      lines.push(`- **Faqja ${bm.page}:** ${bm.preview || ''}`);
    }
    lines.push('');
  }

  const flashcards = book.flashcards || [];
  if (flashcards.length) {
    lines.push('## Kartela Studimi');
    lines.push('');
    for (const fc of flashcards) {
      lines.push(`- **P (Fq. ${fc.page || 1}):** ${fc.front}`);
      lines.push(`  - **Përgjigje:** ${fc.back}`);
    }
    lines.push('');
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(book.title || 'shenime').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-shenime.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================================================
   Offline Unicode PDF Notes & Highlights Summary Engine (Single-Book)
   - exportBookNotesToPdf(book): standalone PDF summary of ONLY this book
   - appendNotesSummaryToBookPdf(pdfBuf, book): appends summary pages at END of this book's PDF
   ========================================================================== */

let summaryPdfDepsPromise = null;
let summaryFontsCache = null;

function loadScriptOnceExtra(src, globalCheck) {
  if (globalCheck()) return Promise.resolve(globalCheck());
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve(globalCheck());
    s.onerror = () => reject(new Error(`Nuk u ngarkua moduli: ${src}`));
    document.head.appendChild(s);
  });
}

async function ensureSummaryPdfDeps() {
  if (!summaryPdfDepsPromise) {
    summaryPdfDepsPromise = Promise.all([
      loadScriptOnceExtra('./vendor/pdf-lib.min.js', () => window.PDFLib),
      loadScriptOnceExtra('./vendor/fontkit.umd.min.js', () => window.fontkit),
    ]).then(([PDFLib, fontkit]) => ({ PDFLib, fontkit }));
  }
  const deps = await summaryPdfDepsPromise;
  if (!summaryFontsCache) {
    const [serifRes, boldRes] = await Promise.all([
      fetch('./vendor/fonts/DejaVuSerif.ttf'),
      fetch('./vendor/fonts/DejaVuSans-Bold.ttf'),
    ]);
    if (!serifRes.ok) {
      throw new Error('Fonti Unicode Serif offline nuk u gjet.');
    }
    const serifBytes = new Uint8Array(await serifRes.arrayBuffer());
    const boldBytes = boldRes.ok ? new Uint8Array(await boldRes.arrayBuffer()) : serifBytes;
    summaryFontsCache = {
      serif: serifBytes,
      bold: boldBytes,
    };
  }
  return { ...deps, fonts: summaryFontsCache };
}

function sanitizeForEmbeddedFont(text, font) {
  const clean = String(text || '').replace(/\r/g, '');
  const fkFont = font?.embedder?.font;
  if (!fkFont || typeof fkFont.hasGlyphForCodePoint !== 'function') return clean;
  let out = '';
  for (const ch of clean) {
    if (ch === '\n' || ch === '\t' || /\s/.test(ch)) {
      out += ch === '\t' ? '  ' : ch;
      continue;
    }
    const cp = ch.codePointAt(0);
    if (cp != null && fkFont.hasGlyphForCodePoint(cp)) {
      out += ch;
    }
  }
  return out;
}

function wrapTextLinesPdf(text, font, fontSize, maxWidth) {
  const safe = sanitizeForEmbeddedFont(text, font);
  const paragraphs = safe.split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let cur = '';
    for (const word of words) {
      const candidate = cur ? `${cur} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        cur = candidate;
      } else {
        if (cur) lines.push(cur);
        // Break overly long single tokens safely
        if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          cur = chunk;
        } else {
          cur = word;
        }
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

/* ==========================================================================
   Smart Continuous-Sentence Highlight Coalescing
   Detects when highlights on a page belong to one continuous sentence / passage
   in the book (checking both exact book page text and geometric adjacency) so
   notes & highlights read as whole sentences instead of choppy fragments.
   ========================================================================== */

export function cleanContinuousQuoteText(text) {
  return cleanQuoteText(text);
}

function buildCompactTextIndex(rawText) {
  const src = String(rawText || '');
  let compact = '';
  const map = [];
  for (let i = 0; i < src.length; i++) {
    const folded = src[i]
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    for (let j = 0; j < folded.length; j++) {
      const ch = folded[j];
      if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
        compact += ch;
        map.push(i);
      }
    }
  }
  return { compact, map };
}

function normalizeMatchFold(text) {
  return cleanQuoteText(text)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch)))
    .replace(/[’‘‛`´]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isAlphaNumChar(ch) {
  if (!ch) return false;
  const f = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /[a-z0-9]/.test(f);
}

function calcRectsOverlapRatio(rectsA, rectsB) {
  if (!Array.isArray(rectsA) || !rectsA.length || !Array.isArray(rectsB) || !rectsB.length) return 0;
  const areaOf = (arr) => arr.reduce((s, r) => s + Math.max(0, r.w) * Math.max(0, r.h), 0);
  const minArea = Math.min(areaOf(rectsA), areaOf(rectsB));
  if (minArea <= 0) return 0;
  let inter = 0;
  for (const a of rectsA) {
    for (const b of rectsB) {
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      inter += ix * iy;
    }
  }
  return inter / minArea;
}

function isWordBoundarySubstring(shorterQuote, longerQuote) {
  const s = normalizeMatchFold(shorterQuote).replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  const l = normalizeMatchFold(longerQuote);
  if (!s || !l || s.length > l.length) return false;
  let from = 0;
  while (from <= l.length - s.length) {
    const idx = l.indexOf(s, from);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || !/[a-z0-9]/.test(l[idx - 1]);
    const afterOk = idx + s.length === l.length || !/[a-z0-9]/.test(l[idx + s.length]);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

function findBestPageTextSpan(quote, rawPageText, pageIdx, rectsFrac = null) {
  if (!rawPageText || !pageIdx?.compact) return null;
  const { compact: qCompact } = buildCompactTextIndex(quote);
  if (qCompact.length < 1) return null;

  const foldedQuote = normalizeMatchFold(quote);
  const quoteWords = foldedQuote.split(/[^a-z0-9']+/).filter(Boolean);

  const hits = [];
  let from = 0;
  while (from <= pageIdx.compact.length - qCompact.length) {
    const pos = pageIdx.compact.indexOf(qCompact, from);
    if (pos === -1) break;
    let rawStart = pageIdx.map[pos];
    let rawEnd = pageIdx.map[pos + qCompact.length - 1] + 1;
    // Ensure match respects word boundaries so 1-letter or short words never match inside other words
    const leftBoundOk = rawStart === 0 || !isAlphaNumChar(rawPageText[rawStart - 1]);
    const rightBoundOk = rawEnd >= rawPageText.length || !isAlphaNumChar(rawPageText[rawEnd]);

    // Include immediately attached leading/trailing punctuation if present in original quote
    const trimmedQ = String(quote || '').trim();
    const leading = trimmedQ.match(/^([«“"'(\[]+)/)?.[1];
    if (leading) {
      const before = rawPageText.slice(Math.max(0, rawStart - leading.length - 2), rawStart);
      const prefix = before.match(new RegExp(`${leading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`));
      if (prefix) rawStart -= prefix[0].length;
    }
    const trailMatch = trimmedQ.match(/([,.;:!?…»”')\]-]+)$/);
    if (trailMatch) {
      const ahead = rawPageText.slice(rawEnd, rawEnd + trailMatch[1].length + 2);
      const aheadClean = ahead.replace(/\s+/g, '');
      if (aheadClean.startsWith(trailMatch[1])) {
        let adv = 0;
        let matched = 0;
        while (adv < ahead.length && matched < trailMatch[1].length) {
          if (!/\s/.test(ahead[adv])) matched++;
          adv++;
        }
        rawEnd += adv;
      }
    }

    const foldedSlice = normalizeMatchFold(rawPageText.slice(rawStart, rawEnd));
    if (foldedSlice === foldedQuote && (leftBoundOk || leading) && (rightBoundOk || trailMatch)) {
      hits.push({ rawStart, rawEnd, fuzzySpacing: false });
    } else if (leftBoundOk && rightBoundOk && quoteWords.length >= 4) {
      // Tolerate isolated PDF kerning glue inside multi-word passages (e.g. "e saje" vs "e saj e")
      // while still rejecting short mis-spaced matches like "a bc" vs "ab c".
      const sliceWordSet = new Set(foldedSlice.split(/[^a-z0-9']+/).filter(Boolean));
      const matchedWords = quoteWords.filter((w) => sliceWordSet.has(w)).length;
      if (matchedWords / quoteWords.length >= 0.72) {
        hits.push({ rawStart, rawEnd, fuzzySpacing: true });
      }
    }
    from = pos + 1;
    if (hits.length >= 24) break;
  }
  if (!hits.length) return null;
  if (hits.length === 1) return { ...hits[0], allHits: hits };

  // Disambiguate repeated words/phrases using vertical page progress from rectsFrac
  if (Array.isArray(rectsFrac) && rectsFrac.length && rawPageText.length > 0) {
    const approxY = Math.max(0, Math.min(1, rectsFrac[0].y || 0));
    let best = hits[0];
    let bestDiff = Infinity;
    for (const h of hits) {
      const relPos = h.rawStart / rawPageText.length;
      const diff = Math.abs(relPos - approxY);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = h;
      }
    }
    return { ...best, ambiguous: true, allHits: hits };
  }
  return { ...hits[0], ambiguous: true, allHits: hits };
}

function getRectsGeometry(rectsFrac) {
  if (!Array.isArray(rectsFrac) || !rectsFrac.length) return null;
  const sorted = [...rectsFrac]
    .filter((r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0)
    .sort((a, b) => {
      const tol = Math.min(a.h, b.h) * 0.45;
      if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
      return a.x - b.x;
    });
  if (!sorted.length) return null;
  const avgH = sorted.reduce((s, r) => s + r.h, 0) / sorted.length;
  return { first: sorted[0], last: sorted[sorted.length - 1], avgH, sorted };
}

export function mergeRectsFracLists(rectsA, rectsB) {
  const combined = [...(Array.isArray(rectsA) ? rectsA : []), ...(Array.isArray(rectsB) ? rectsB : [])].filter(
    (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0
  );
  if (!combined.length) return undefined;
  combined.sort((a, b) => {
    const tol = Math.min(a.h, b.h) * 0.45;
    if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
    return a.x - b.x;
  });
  const merged = [];
  for (const r of combined) {
    const prev = merged[merged.length - 1];
    const sameLine =
      prev &&
      Math.abs(prev.y - r.y) <= Math.min(prev.h, r.h) * 0.45 &&
      r.x <= prev.x + prev.w + Math.max(prev.h, r.h) * 0.65 &&
      r.x >= prev.x - 0.005;
    if (sameLine) {
      const right = Math.max(prev.x + prev.w, r.x + r.w);
      const bot = Math.max(prev.y + prev.h, r.y + r.h);
      prev.x = Math.min(prev.x, r.x);
      prev.y = Math.min(prev.y, r.y);
      prev.w = Math.round((right - prev.x) * 10000) / 10000;
      prev.h = Math.round((bot - prev.y) * 10000) / 10000;
    } else {
      merged.push({
        x: Math.round(r.x * 10000) / 10000,
        y: Math.round(r.y * 10000) / 10000,
        w: Math.round(r.w * 10000) / 10000,
        h: Math.round(r.h * 10000) / 10000,
      });
    }
  }
  return merged;
}

function joinContinuousQuoteParts(firstText, secondText, pageGap = '') {
  const a = cleanContinuousQuoteText(firstText);
  const b = cleanContinuousQuoteText(secondText);
  if (!a) return b;
  if (!b) return a;

  // Deduplicate 1-3 overlapping boundary words (e.g. slightly overlapping highlight drags)
  const wordsA = a.split(' ');
  const wordsB = b.split(' ');
  const normW = (w) =>
    w
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

  const maxOverlap = Math.min(4, wordsA.length, wordsB.length);
  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      const wa = normW(wordsA[wordsA.length - k + i]);
      const wb = normW(wordsB[i]);
      if (!wa || wa !== wb) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const mergedWords = [...wordsA.slice(0, wordsA.length - k), ...wordsB];
      return cleanContinuousQuoteText(mergedWords.join(' '));
    }
  }

  // Word-break hyphen across lines: "psiko-" + "logjike" -> "psikologjike"
  if (/[a-zA-ZëçËÇäöüÄÖÜ]-$/.test(a) && /^[a-zëçäöüàèéìòù]/.test(b)) {
    return cleanContinuousQuoteText(a.slice(0, -1) + b);
  }

  // Attached continuation punctuation
  if (/^[,.;:!?…»)\]]/.test(b)) {
    return cleanContinuousQuoteText(a + b);
  }

  // Preserve short punctuation connector from book text (e.g. ", ", "; ", ": ", " — ")
  const cleanGap = String(pageGap || '').replace(/\s+/g, ' ').trim();
  if (cleanGap && !/[a-zA-Z0-9ëçËÇ]/.test(cleanGap) && cleanGap.length <= 4) {
    if (/^[,.;:!?…]/.test(cleanGap)) {
      return cleanContinuousQuoteText(`${a}${cleanGap} ${b}`);
    }
    return cleanContinuousQuoteText(`${a} ${cleanGap} ${b}`);
  }

  return cleanContinuousQuoteText(`${a} ${b}`);
}

function quoteEndsSentence(str) {
  return /[.!?…]["»”')\]]*\s*$/.test(String(str || '').trim());
}

function isLikelyHeadingText(str) {
  const s = String(str || '').trim();
  if (!s || s.length > 75 || /[.!?]$/.test(s)) return false;
  const letters = s.replace(/[^a-zA-ZëçËÇ]/g, '');
  return letters.length >= 3 && letters === letters.toUpperCase();
}

function combineNotesText(noteA, noteB) {
  const a = String(noteA || '').trim();
  const b = String(noteB || '').trim();
  if (!a) return b;
  if (!b || a.toLowerCase() === b.toLowerCase()) return a;
  if (a.toLowerCase().includes(b.toLowerCase())) return a;
  if (b.toLowerCase().includes(a.toLowerCase())) return b;
  return `${a} — ${b}`;
}

/**
 * Coalesce adjacent/overlapping highlights on the same page that belong to the same
 * continuous sentence or passage in the book so they never show up chopped into pieces.
 */
export function coalesceContinuousHighlights(highlights, pagesText = [], options = {}) {
  const { requireSameColor = true, requirePageText = false } = options;
  if (!Array.isArray(highlights) || !highlights.length) return [];

  const pageTextMap = new Map();
  if (Array.isArray(pagesText)) {
    for (const p of pagesText) {
      if (p && Number.isFinite(Number(p.page)) && typeof p.text === 'string') {
        pageTextMap.set(Number(p.page), p.text);
      }
    }
  }

  const byPage = new Map();
  for (const h of highlights) {
    if (!h) continue;
    const pNum = Number(h.page) || 1;
    if (!byPage.has(pNum)) byPage.set(pNum, []);
    byPage.get(pNum).push(h);
  }

  const pageNums = Array.from(byPage.keys()).sort((a, b) => a - b);
  const result = [];

  for (const pNum of pageNums) {
    const rawPageText = pageTextMap.get(pNum) || '';
    const pageIdx = rawPageText ? buildCompactTextIndex(rawPageText) : null;

    const items = byPage.get(pNum).map((h) => {
      const cleanQ = cleanContinuousQuoteText(h.quote || '');
      const match = cleanQ && pageIdx ? findBestPageTextSpan(cleanQ, rawPageText, pageIdx, h.rectsFrac) : null;
      const span = requirePageText && match?.ambiguous ? null : match;
      const geom = getRectsGeometry(h.rectsFrac);
      return {
        ...h,
        page: pNum,
        quote: cleanQ,
        note: String(h.note || '').trim(),
        _span: span,
        _rawMatch: match,
        _geom: geom,
        mergedIds: Array.isArray(h.mergedIds) && h.mergedIds.length ? [...h.mergedIds] : h.id ? [h.id] : [],
      };
    });

    // Sort in true reading order on the page (book text offset -> visual rects -> timestamp).
    // When two highlights start at the exact same offset, place the LONGER parent sentence first!
    items.sort((a, b) => {
      if (a._span && b._span) {
        if (a._span.rawStart !== b._span.rawStart) return a._span.rawStart - b._span.rawStart;
        if (a._span.rawEnd !== b._span.rawEnd) return b._span.rawEnd - a._span.rawEnd;
      }
      if (a._geom && b._geom) {
        const lineTol = Math.min(a._geom.avgH, b._geom.avgH) * 0.45;
        if (Math.abs(a._geom.first.y - b._geom.first.y) > lineTol) {
          return a._geom.first.y - b._geom.first.y;
        }
        if (Math.abs(a._geom.first.x - b._geom.first.x) > 0.004) {
          return a._geom.first.x - b._geom.first.x;
        }
      }
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    const pageMerged = [];

    const canMergePair = (target, cur) => {
      if (!target || !target.quote || !cur || !cur.quote) return null;

      const sameColor =
        String(target.color || 'yellow').trim().toLowerCase() ===
        String(cur.color || 'yellow').trim().toLowerCase();

      // Extending a quote keeps its existing comment. Distinct comments stay independent.
      if (target.note && cur.note && target.note.toLowerCase() !== cur.note.toLowerCase()) {
        return null;
      }

      const geoOverlap = calcRectsOverlapRatio(target.rectsFrac, cur.rectsFrac);

      // Resolve best span pair (including neighbor-aware disambiguation for repeated words like "pjesët")
      let tSpan = target._span;
      let cSpan = cur._span;
      if (!requirePageText && tSpan && !cSpan && cur._rawMatch?.allHits?.length) {
        const hit = cur._rawMatch.allHits.find(
          (h) => h.rawStart <= tSpan.rawEnd + 4 && h.rawEnd >= tSpan.rawStart - 4
        );
        if (hit && (!target.rectsFrac || !cur.rectsFrac || geoOverlap >= 0.2)) cSpan = hit;
      } else if (!requirePageText && cSpan && !tSpan && target._rawMatch?.allHits?.length) {
        const hit = target._rawMatch.allHits.find(
          (h) => h.rawStart <= cSpan.rawEnd + 4 && h.rawEnd >= cSpan.rawStart - 4
        );
        if (hit && (!target.rectsFrac || !cur.rectsFrac || geoOverlap >= 0.2)) tSpan = hit;
      } else if (!requirePageText && tSpan && cSpan && cur._rawMatch?.allHits?.length > 1) {
        const overlappingHit = cur._rawMatch.allHits.find(
          (h) => h.rawStart <= tSpan.rawEnd + 4 && h.rawEnd >= tSpan.rawStart - 4
        );
        if (overlappingHit && (!target.rectsFrac || !cur.rectsFrac || geoOverlap >= 0.2)) {
          cSpan = overlappingHit;
        }
      }

      // Check exact duplicate quote+note
      if (normalizeMatchFold(target.quote) === normalizeMatchFold(cur.quote)) {
        if (
          (tSpan && cSpan && tSpan.rawStart === cSpan.rawStart) ||
          (!requirePageText && geoOverlap >= 0.5)
        ) {
          if (!requireSameColor || sameColor) {
            return { mode: 'absorb', first: target, second: cur, tSpan, cSpan };
          }
        }
      }

      if (requireSameColor && !sameColor) {
        return null;
      }

      // Guard against merging headings or wildly different font sizes
      let fontMismatch = false;
      let bigVerticalBreak = false;
      if (target._geom && cur._geom) {
        const a = target._geom.last;
        const b = cur._geom.first;
        const maxH = Math.max(a.h, b.h, 0.008);
        fontMismatch = Math.abs(a.h - b.h) / maxH > 0.34;
        const dy = b.y - (a.y + a.h);
        bigVerticalBreak = dy > maxH * 1.45;
      }

      // Check A: Exact book text continuity / overlap / containment
      if (tSpan && cSpan && !fontMismatch) {
        const overlapping = cSpan.rawStart <= tSpan.rawEnd && cSpan.rawEnd >= tSpan.rawStart;
        if (overlapping) {
          const tContainsC = tSpan.rawStart <= cSpan.rawStart && tSpan.rawEnd >= cSpan.rawEnd;
          const cContainsT = cSpan.rawStart <= tSpan.rawStart && cSpan.rawEnd >= tSpan.rawEnd;
          const fuzzy = Boolean(tSpan.fuzzySpacing || cSpan.fuzzySpacing);
          if (tContainsC) return { mode: 'keep-target', tSpan, cSpan };
          if (cContainsT) return { mode: 'keep-cur', tSpan, cSpan };
          const orderedFirst = tSpan.rawStart <= cSpan.rawStart ? target : cur;
          const orderedSecond = orderedFirst === target ? cur : target;
          return {
            mode: fuzzy ? 'join' : 'slice',
            first: orderedFirst,
            second: orderedSecond,
            gap: '',
            tSpan,
            cSpan,
          };
        }

        const firstIsTarget = tSpan.rawStart <= cSpan.rawStart;
        const first = firstIsTarget ? target : cur;
        const second = firstIsTarget ? cur : target;
        const fSpan = firstIsTarget ? tSpan : cSpan;
        const sSpan = firstIsTarget ? cSpan : tSpan;
        const gapRaw = rawPageText.slice(fSpan.rawEnd, sSpan.rawStart);
        const hasParagraphBreak = /\n\s*\n/.test(gapRaw);
        const gapCompact = gapRaw.replace(/\s+/g, ' ').trim();
        const gapHasWords = /[a-zA-Z0-9ëçËÇ]/.test(gapCompact);
        const unfinishedSentence = !quoteEndsSentence(first.quote);

        if (!hasParagraphBreak && !gapHasWords && gapCompact.length <= 4) {
          if (unfinishedSentence && !isLikelyHeadingText(first.quote) && !bigVerticalBreak) {
            const fuzzy = Boolean(fSpan.fuzzySpacing || sSpan.fuzzySpacing);
            return {
              mode: fuzzy ? 'join' : 'slice',
              first,
              second,
              gap: gapCompact,
              tSpan,
              cSpan,
            };
          }
        }
      }

      // Check B: Geometric overlap/containment (catches single words inside a highlighted sentence even if PDF text differs!)
      if (!requirePageText && !fontMismatch && geoOverlap >= 0.45) {
        if (isWordBoundarySubstring(cur.quote, target.quote)) {
          return { mode: 'keep-target', tSpan, cSpan };
        }
        if (isWordBoundarySubstring(target.quote, cur.quote)) {
          return { mode: 'keep-cur', tSpan, cSpan };
        }
        return { mode: 'join', first: target, second: cur, gap: '', tSpan, cSpan };
      }

      // Check C: Word-boundary substring containment when rects are absent (legacy highlights)
      if (!requirePageText && !fontMismatch && (!target.rectsFrac || !cur.rectsFrac)) {
        if (target.quote.length > cur.quote.length && isWordBoundarySubstring(cur.quote, target.quote)) {
          return { mode: 'keep-target', tSpan, cSpan };
        }
        if (cur.quote.length > target.quote.length && isWordBoundarySubstring(target.quote, cur.quote)) {
          return { mode: 'keep-cur', tSpan, cSpan };
        }
      }

      // Check D: Geometric adjacency fallback when pageText span is unavailable
      if (!requirePageText && (!tSpan || !cSpan) && target._geom && cur._geom && !fontMismatch) {
        const a = target._geom.last;
        const b = cur._geom.first;
        const lineH = Math.max(a.h, b.h, 0.012);
        const sameLine =
          Math.abs(a.y - b.y) <= lineH * 0.55 &&
          b.x <= a.x + a.w + lineH * 0.9 &&
          b.x >= a.x - lineH * 0.4;
        const dy = b.y - (a.y + a.h);
        const nextLine = dy >= -lineH * 0.35 && dy <= lineH * 1.1;
        if ((sameLine || nextLine) && !isLikelyHeadingText(target.quote) && !quoteEndsSentence(target.quote)) {
          return { mode: 'join', first: target, second: cur, gap: '', tSpan, cSpan };
        }
      }

      return null;
    };

    const mergeIntoTarget = (target, cur, decision) => {
      if (decision.mode === 'keep-target' || decision.mode === 'absorb') {
        // Keep target.quote untouched (it already contains cur cleanly!)
      } else if (decision.mode === 'keep-cur') {
        target.quote = cur.quote;
      } else if (decision.mode === 'slice' && decision.tSpan && decision.cSpan) {
        const sliceStart = Math.min(decision.tSpan.rawStart, decision.cSpan.rawStart);
        const sliceEnd = Math.max(decision.tSpan.rawEnd, decision.cSpan.rawEnd);
        const sliced = cleanContinuousQuoteText(rawPageText.slice(sliceStart, sliceEnd));
        target.quote =
          sliced || joinContinuousQuoteParts(decision.first.quote, decision.second.quote, decision.gap);
      } else {
        target.quote = joinContinuousQuoteParts(decision.first.quote, decision.second.quote, decision.gap);
      }

      if (decision.tSpan && decision.cSpan) {
        target._span = {
          rawStart: Math.min(decision.tSpan.rawStart, decision.cSpan.rawStart),
          rawEnd: Math.max(decision.tSpan.rawEnd, decision.cSpan.rawEnd),
          fuzzySpacing: Boolean(decision.tSpan.fuzzySpacing || decision.cSpan.fuzzySpacing),
        };
      } else if (decision.cSpan && !target._span) {
        target._span = decision.cSpan;
      }

      target.note = combineNotesText(target.note, cur.note);
      target.rectsFrac = mergeRectsFracLists(target.rectsFrac, cur.rectsFrac);
      target._geom = getRectsGeometry(target.rectsFrac);
      target.mergedIds = Array.from(new Set([...target.mergedIds, ...cur.mergedIds]));
      target.createdAt = Math.min(target.createdAt || Date.now(), cur.createdAt || Date.now());
    };

    for (const cur of items) {
      let mergedIntoIdx = -1;
      for (let i = pageMerged.length - 1; i >= 0; i--) {
        const decision = canMergePair(pageMerged[i], cur);
        if (decision) {
          mergeIntoTarget(pageMerged[i], cur, decision);
          mergedIntoIdx = i;
          break;
        }
      }
      if (mergedIntoIdx === -1) {
        pageMerged.push(cur);
      } else {
        // Check if the newly expanded item now bridges another existing item on this page!
        let changed = true;
        while (changed) {
          changed = false;
          for (let j = pageMerged.length - 1; j >= 0; j--) {
            if (j === mergedIntoIdx) continue;
            const bridge = canMergePair(pageMerged[mergedIntoIdx], pageMerged[j]);
            if (bridge) {
              mergeIntoTarget(pageMerged[mergedIntoIdx], pageMerged[j], bridge);
              pageMerged.splice(j, 1);
              if (j < mergedIntoIdx) mergedIntoIdx--;
              changed = true;
              break;
            }
          }
        }
      }
    }

    for (const item of pageMerged) {
      const { _span, _rawMatch, _geom, ...cleanItem } = item;
      result.push(cleanItem);
    }
  }

  return result;
}

async function drawNotesSummaryPagesIntoDoc(
  pdfLibDoc,
  PDFLib,
  fontsBytes,
  book,
  pageSize = [595.28, 841.89],
  pagesText = []
) {
  const coalesced = coalesceContinuousHighlights(book.highlights || [], pagesText);
  // Deduplicate identical quote+page entries so the book summary stays spotless
  const seen = new Set();
  const highlights = [];
  for (const h of coalesced) {
    const key = `${h.page || 1}::${(h.quote || '').replace(/\s+/g, ' ').trim().toLowerCase()}::${(h.note || '').trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    highlights.push(h);
  }
  if (!highlights.length) {
    throw new Error('Ky libër nuk ka ende asnjë theksim ose shënim për përmbledhje.');
  }

  // Pure classic printed-book typography (DejaVu Serif, black ink on white page — ZERO colored cards/text!)
  const fontSerif = await pdfLibDoc.embedFont(fontsBytes.serif || fontsBytes.regular, { subset: true });

  const [pageW, pageH] = pageSize;
  const marginX = Math.max(42, Math.min(64, pageW * 0.115));
  const marginTop = Math.max(46, Math.min(66, pageH * 0.085));
  const marginBot = Math.max(44, Math.min(58, pageH * 0.08));
  const contentW = pageW - marginX * 2;
  const createdPages = [];

  const bookInk = PDFLib.rgb(0.08, 0.08, 0.08);
  const refInk = PDFLib.rgb(0.32, 0.32, 0.32);
  const ruleInk = PDFLib.rgb(0.7, 0.7, 0.7);

  const bodySize = 10.6;
  const bodyLeading = 15.8;
  const noteSize = 9.8;
  const noteLeading = 14.5;
  const supSize = 6.8;
  const supRise = 4.2;
  const fnSize = 8.2;
  const fnLeading = 11.5;

  const drawCenteredText = (targetPage, text, yPos, size, color = bookInk) => {
    const clean = sanitizeForEmbeddedFont(text, fontSerif);
    if (!clean) return;
    const w = fontSerif.widthOfTextAtSize(clean, size);
    const x = Math.max(marginX, (pageW - w) / 2);
    targetPage.drawText(clean, { x, y: yPos, size, font: fontSerif, color });
  };

  const calcFootnoteHeight = (fnEntries) => {
    if (!fnEntries.length) return 0;
    const totalLines = fnEntries.reduce((sum, lines) => sum + lines.length, 0);
    // breathing space above separator + separator + gap + lines
    return 14 + 9 + totalLines * fnLeading + 6;
  };

  const flushPageFootnotes = (targetPage, fnEntries) => {
    if (!fnEntries.length) return;
    const totalLines = fnEntries.reduce((sum, lines) => sum + lines.length, 0);
    const blockTopY = marginBot + totalLines * fnLeading + 10;

    // Classic left-aligned short book footnote separator rule (~32% of text width)
    const fnRuleW = Math.min(132, contentW * 0.34);
    targetPage.drawRectangle({
      x: marginX,
      y: blockTopY,
      width: fnRuleW,
      height: 0.55,
      color: ruleInk,
    });

    let fy = blockTopY - 11;
    for (const lines of fnEntries) {
      for (const fl of lines) {
        if (fl) {
          targetPage.drawText(fl, {
            x: marginX,
            y: fy,
            size: fnSize,
            font: fontSerif,
            color: refInk,
          });
        }
        fy -= fnLeading;
      }
    }
  };

  const addFreshPage = () => {
    const p = pdfLibDoc.addPage([pageW, pageH]);
    p.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: PDFLib.rgb(1, 1, 1) });
    createdPages.push(p);
    return p;
  };

  let page = addFreshPage();
  let y = pageH - marginTop;
  let pageFootnotes = [];

  const turnToFreshPage = () => {
    flushPageFootnotes(page, pageFootnotes);
    pageFootnotes = [];
    page = addFreshPage();
    y = pageH - marginTop;
  };

  const ensureSpace = (neededH, extraFnLines = 0) => {
    const projectedFnH =
      pageFootnotes.length > 0
        ? calcFootnoteHeight(pageFootnotes) + extraFnLines * fnLeading
        : extraFnLines > 0
          ? 14 + 9 + extraFnLines * fnLeading + 6
          : 0;
    if (y - neededH < marginBot + projectedFnH) {
      turnToFreshPage();
    }
  };

  // Classic Book Chapter Opening ("S H Ë N I M E")
  drawCenteredText(page, 'S H Ë N I M E', y, 9, refInk);
  y -= 24;

  const titleLines = wrapTextLinesPdf(book.title || 'Libër', fontSerif, 14.5, contentW * 0.9);
  for (const tl of titleLines) {
    drawCenteredText(page, tl, y, 14.5, bookInk);
    y -= 20;
  }

  if (book.author) {
    y -= 2;
    drawCenteredText(page, book.author, y, 10, refInk);
    y -= 16;
  }

  // Subtle centered book-style divider hairline
  y -= 4;
  const ruleW = Math.min(78, contentW * 0.25);
  page.drawRectangle({
    x: (pageW - ruleW) / 2,
    y,
    width: ruleW,
    height: 0.6,
    color: ruleInk,
  });
  y -= 28;

  const bookTitleClean = (book.title || 'Libër').trim();
  const bookAuthorClean = (book.author || '').trim();

  // Render each highlight & note as clean, classic printed book prose with raised superscript numerals
  // and scholarly bottom-of-page footnotes just like real printed books!
  for (let idx = 0; idx < highlights.length; idx++) {
    const h = highlights[idx];
    const refNum = idx + 1;
    const supLabel = sanitizeForEmbeddedFont(String(refNum), fontSerif);
    const supW = fontSerif.widthOfTextAtSize(supLabel, supSize);
    const cleanQuote = cleanQuoteText(h.quote || '');
    const cleanNote = (h.note || '').replace(/\r/g, '').trim();

    const refCitation = `${refNum}. Fq. ${h.page || 1}`;
    const fnLines = wrapTextLinesPdf(refCitation, fontSerif, fnSize, contentW);
    let footnoteAdded = false;

    const attachFootnote = () => {
      if (!footnoteAdded) {
        pageFootnotes.push(fnLines);
        footnoteAdded = true;
      }
    };

    if (cleanQuote) {
      const quoteParagraphs = cleanQuote
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
      const wrappedParagraphs = quoteParagraphs.map((para) =>
        wrapTextLinesPdf(para, fontSerif, bodySize, contentW)
      );
      const totalQuoteLines = wrappedParagraphs.reduce((sum, arr) => sum + arr.length, 0);
      // Avoid stranding a single orphan first line at the bottom of a page
      ensureSpace(Math.min(totalQuoteLines, 2) * bodyLeading + 10, fnLines.length);

      for (let pi = 0; pi < wrappedParagraphs.length; pi++) {
        const paraLines = wrappedParagraphs[pi];
        const isLastPara = pi === wrappedParagraphs.length - 1;
        if (pi > 0) {
          y -= 6;
          ensureSpace(Math.min(paraLines.length, 2) * bodyLeading, footnoteAdded ? 0 : fnLines.length);
        }
        for (let li = 0; li < paraLines.length; li++) {
          ensureSpace(bodyLeading, footnoteAdded ? 0 : fnLines.length);
          const lineText = paraLines[li];
          const isLastLine = isLastPara && li === paraLines.length - 1;
          if (lineText) {
            page.drawText(lineText, { x: marginX, y, size: bodySize, font: fontSerif, color: bookInk });
          }

          // Draw raised classic book superscript reference numeral right after the final character
          if (isLastLine) {
            const lineW = lineText ? fontSerif.widthOfTextAtSize(lineText, bodySize) : 0;
            const supX = Math.min(marginX + contentW - supW, marginX + lineW + 1.5);
            page.drawText(supLabel, {
              x: supX,
              y: y + supRise,
              size: supSize,
              font: fontSerif,
              color: bookInk,
            });
            attachFootnote();
          }
          y -= bodyLeading;
        }
      }
    }

    if (cleanNote) {
      const noteIndent = cleanQuote ? 14 : 0;
      const notePrefix = cleanQuote ? 'Shënim: ' : '';
      const noteLines = wrapTextLinesPdf(`${notePrefix}${cleanNote}`, fontSerif, noteSize, contentW - noteIndent);
      if (cleanQuote) y -= 2;
      ensureSpace(Math.min(noteLines.length, 2) * noteLeading, footnoteAdded ? 0 : fnLines.length);

      for (let ni = 0; ni < noteLines.length; ni++) {
        ensureSpace(noteLeading, footnoteAdded ? 0 : fnLines.length);
        const nl = noteLines[ni];
        if (nl) {
          page.drawText(nl, {
            x: marginX + noteIndent,
            y,
            size: noteSize,
            font: fontSerif,
            color: bookInk,
          });
        }
        if (!cleanQuote && ni === noteLines.length - 1) {
          const nlW = nl ? fontSerif.widthOfTextAtSize(nl, noteSize) : 0;
          const supX = Math.min(marginX + contentW - supW, marginX + noteIndent + nlW + 1.5);
          page.drawText(supLabel, {
            x: supX,
            y: y + supRise,
            size: supSize,
            font: fontSerif,
            color: bookInk,
          });
          attachFootnote();
        }
        y -= noteLeading;
      }
    }

    // Classic paragraph breathing space between entries
    y -= 13;
  }

  // Flush footnotes for the final page!
  flushPageFootnotes(page, pageFootnotes);

  // Quiet classic running title on pages 2+ and centered book page numbers at bottom
  const shortTitle = sanitizeForEmbeddedFont(
    (book.title || 'Shënime').length > 48 ? `${(book.title || '').slice(0, 46)}…` : book.title || 'Shënime',
    fontSerif
  );
  createdPages.forEach((p, i) => {
    if (i > 0) {
      drawCenteredText(p, shortTitle, pageH - Math.max(24, marginTop * 0.48), 8, refInk);
    }
    drawCenteredText(p, `${i + 1}`, Math.max(18, marginBot * 0.42), 8.8, refInk);
  });

  return createdPages.length;
}

/**
 * Build raw PDF bytes for ONLY this book's classic printed-book notes & highlights summary.
 * Reused for both live in-app PDF.js canvas preview and direct file download!
 */
export async function buildBookSummaryPdfBytes(book, pageSize = [595.28, 841.89], pagesText = []) {
  const { PDFLib, fontkit, fonts } = await ensureSummaryPdfDeps();
  const doc = await PDFLib.PDFDocument.create();
  if (fontkit) doc.registerFontkit(fontkit);

  const pageCount = await drawNotesSummaryPagesIntoDoc(doc, PDFLib, fonts, book, pageSize, pagesText);
  const bytes = await doc.save();
  return { bytes, pageCount };
}

/**
 * Generate & download a standalone PDF containing ONLY this book's highlights & notes.
 */
export async function exportBookNotesToPdf(book, pagesText = []) {
  const { bytes, pageCount } = await buildBookSummaryPdfBytes(book, [595.28, 841.89], pagesText);

  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safeName = (book.title || 'shenime')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  a.download = `${safeName || 'liber'}-shenime.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { addedPagesCount: pageCount };
}

/**
 * Append ONLY this book's formatted highlights & notes summary pages directly at the END
 * of this book's own PDF binary (cleanly replacing any previously appended summary pages).
 */
export async function appendNotesSummaryToBookPdf(rawPdfBuffer, book, pagesText = []) {
  if (!rawPdfBuffer) throw new Error('Skedari PDF i këtij libri nuk u gjet.');
  const { PDFLib, fontkit, fonts } = await ensureSummaryPdfDeps();
  const doc = await PDFLib.PDFDocument.load(new Uint8Array(rawPdfBuffer), {
    ignoreEncryption: true,
  });
  if (fontkit) doc.registerFontkit(fontkit);

  // Remove previously appended Libroteka notes summary pages so re-running never duplicates!
  const prevSummaryCount = Number(book.notesSummaryPagesCount) || 0;
  if (prevSummaryCount > 0 && doc.getPageCount() > prevSummaryCount) {
    for (let i = 0; i < prevSummaryCount; i++) {
      doc.removePage(doc.getPageCount() - 1);
    }
  }

  const baseCount = doc.getPageCount();
  let targetSize = [595.28, 841.89];
  if (baseCount > 0) {
    const lastPage = doc.getPage(baseCount - 1);
    const sz = lastPage.getSize();
    if (sz.width >= 320 && sz.height >= 420) {
      targetSize = [sz.width, sz.height];
    }
  }

  const addedPagesCount = await drawNotesSummaryPagesIntoDoc(
    doc,
    PDFLib,
    fonts,
    book,
    targetSize,
    pagesText
  );
  const modifiedBytes = await doc.save();

  return {
    buffer: modifiedBytes.buffer,
    addedPagesCount,
    firstSummaryPageNum: baseCount + 1,
    totalPages: baseCount + addedPagesCount,
  };
}
