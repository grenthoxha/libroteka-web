/**
 * Full-Text Search Engine for Libroteka (V3)
 * Features:
 * - Diacritic-insensitive matching (Albanian ë -> e, ç -> c) with exact original index mapping
 * - Smart Query Syntax:
 *     - "exact phrase" (quoted phrase)
 *     - word1 word2 (exact phrase first, plus AND matching when all words appear on the same page!)
 *     - -word (exclude pages containing word!)
 * - Fuzzy / Typo-tolerant matching (Damerau-Levenshtein)
 * - Search History persistence (last 8 queries)
 * - Bionic Reading formatter for Text Reader mode (preserving <mark> highlights!)
 * - Voice Search helper (Web Speech API, sq-AL)
 */

const HISTORY_KEY = 'libroteka_search_history_v1';

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeWithMap(raw, diacriticInsensitive = true) {
  const str = String(raw || '');
  let normalized = '';
  const map = [];
  let prevWasSpace = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (/\s/.test(ch)) {
      if (!prevWasSpace && normalized.length > 0) {
        normalized += ' ';
        map.push(i);
        prevWasSpace = true;
      }
      continue;
    }

    prevWasSpace = false;
    let processed = ch.toLowerCase();
    if (diacriticInsensitive) {
      processed = processed.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }

    for (let j = 0; j < processed.length; j++) {
      normalized += processed[j];
      map.push(i);
    }
  }

  if (normalized.endsWith(' ')) {
    normalized = normalized.slice(0, -1);
    map.pop();
  }

  return { normalized, map };
}

/**
 * Parse a user search query into:
 *  - phrases: quoted exact phrases
 *  - requiredTerms: positive words (all must appear on page for AND matching)
 *  - excludedTerms: -word terms (pages containing any excluded term are skipped!)
 *  - rawPositive: joined positive query for fast exact-phrase priority
 */
export function parseSmartQuery(rawQuery, diacriticInsensitive = true) {
  const raw = (rawQuery || '').trim();
  const phrases = [];
  const requiredTerms = [];
  const excludedTerms = [];

  // Extract quoted phrases first
  let remainder = raw.replace(/"([^"]+)"/g, (_, inner) => {
    const norm = normalizeWithMap(inner, diacriticInsensitive).normalized;
    if (norm) phrases.push(norm);
    return ' ';
  });

  // Extract tokens
  const tokens = remainder.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok.startsWith('-') && tok.length > 1) {
      const norm = normalizeWithMap(tok.slice(1), diacriticInsensitive).normalized;
      if (norm) excludedTerms.push(norm);
    } else {
      const norm = normalizeWithMap(tok, diacriticInsensitive).normalized;
      if (norm) requiredTerms.push(norm);
    }
  }

  const rawPositive = [...phrases, ...requiredTerms].join(' ').trim();
  return { phrases, requiredTerms, excludedTerms, rawPositive };
}

function boundedDamerauLevenshtein(a, b, maxDist) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prevPrev = new Array(lb + 1);
  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);

  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prevPrev[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lb];
}

function tokenizeWordsWithBounds(normalizedStr) {
  const tokens = [];
  const regex = /[a-z0-9\u00c0-\u024f]+/gi;
  let m;
  while ((m = regex.exec(normalizedStr)) !== null) {
    tokens.push({
      word: m[0],
      start: m.index,
      end: m.index + m[0].length - 1,
    });
  }
  return tokens;
}

export function isFuzzyWordMatch(candidate, queryWord) {
  if (!candidate || !queryWord) return false;
  if (candidate.includes(queryWord)) return true;
  const qLen = queryWord.length;
  if (qLen < 4) return false;

  const maxDist = qLen >= 7 ? 2 : 1;
  if (boundedDamerauLevenshtein(candidate, queryWord, maxDist) <= maxDist) return true;
  if (candidate.length > qLen + 1 && candidate.length <= qLen + 5) {
    if (boundedDamerauLevenshtein(candidate.slice(0, qLen + 1), queryWord, maxDist) <= maxDist) return true;
    if (boundedDamerauLevenshtein(candidate.slice(0, qLen), queryWord, maxDist) <= maxDist) return true;
  }
  return false;
}

function buildSnippetHtml(rawText, origStart, origEnd, beforeChars = 65, afterChars = 90) {
  const sliceStart = Math.max(0, origStart - beforeChars);
  const sliceEnd = Math.min(rawText.length, origEnd + 1 + afterChars);

  const prefix = rawText.slice(sliceStart, origStart).replace(/\s+/g, ' ');
  const matched = rawText.slice(origStart, origEnd + 1).replace(/\s+/g, ' ');
  const suffix = rawText.slice(origEnd + 1, sliceEnd).replace(/\s+/g, ' ');

  return (
    (sliceStart > 0 ? '…' : '') +
    escapeHtml(prefix) +
    `<mark class="search-hl">${escapeHtml(matched)}</mark>` +
    escapeHtml(suffix) +
    (sliceEnd < rawText.length ? '…' : '')
  );
}

/**
 * Find all occurrences matching a smart query (supports "phrases", AND words, -exclusions, fuzzy).
 */
export function findMatchesInPage(pageText, query, options = {}) {
  const diacriticInsensitive =
    typeof options === 'boolean' ? options : options.diacriticInsensitive !== false;
  const fuzzy = typeof options === 'boolean' ? false : Boolean(options.fuzzy);

  const cleanQuery = (query || '').trim();
  if (!cleanQuery || !pageText) return [];

  const parsed = parseSmartQuery(cleanQuery, diacriticInsensitive);
  if (!parsed.rawPositive) return [];

  const { normalized, map } = normalizeWithMap(pageText, diacriticInsensitive);

  // Check -exclusions first: if any excluded word appears on this page, skip the whole page!
  for (const ex of parsed.excludedTerms) {
    if (normalized.includes(ex)) return [];
  }

  // Check quoted phrases: all quoted phrases MUST exist on the page
  for (const ph of parsed.phrases) {
    if (!normalized.includes(ph)) return [];
  }

  const matches = [];

  // 1. Exact full positive phrase pass (highest priority)
  const normFull = parsed.rawPositive;
  if (parsed.phrases.length === 0) {
    let pos = 0;
    while (pos <= normalized.length - normFull.length) {
      const found = normalized.indexOf(normFull, pos);
      if (found === -1) break;
      const origStart = map[found];
      const origEnd = map[found + normFull.length - 1];
      matches.push({
        start: origStart,
        end: origEnd,
        fuzzy: false,
        andMatch: false,
        snippetHtml: buildSnippetHtml(pageText, origStart, origEnd),
      });
      pos = found + Math.max(normFull.length, 1);
    }
  }

  // 2. Multi-term AND pass (if quoted phrases exist OR multiple words didn't appear adjacent)
  const allParts = [...parsed.phrases, ...parsed.requiredTerms];
  if (matches.length === 0 && (allParts.length > 1 || parsed.phrases.length > 0)) {
    const tokens = fuzzy ? tokenizeWordsWithBounds(normalized) : null;
    const partHits = [];
    let allFound = true;

    for (const part of allParts) {
      const exactIdx = normalized.indexOf(part);
      if (exactIdx !== -1) {
        partHits.push({
          start: map[exactIdx],
          end: map[exactIdx + part.length - 1],
          fuzzy: false,
        });
      } else if (fuzzy && !part.includes(' ') && tokens) {
        const fTok = tokens.find((t) => isFuzzyWordMatch(t.word, part));
        if (fTok) {
          partHits.push({
            start: map[fTok.start],
            end: map[fTok.end],
            fuzzy: true,
          });
        } else {
          allFound = false;
          break;
        }
      } else {
        allFound = false;
        break;
      }
    }

    if (allFound && partHits.length) {
      partHits.sort((a, b) => a.start - b.start);
      for (const h of partHits) {
        matches.push({
          start: h.start,
          end: h.end,
          fuzzy: h.fuzzy,
          andMatch: allParts.length > 1,
          snippetHtml: buildSnippetHtml(pageText, h.start, h.end),
        });
      }
    }
  }

  // 3. Single-word fuzzy typo-tolerant pass (if enabled and nothing matched yet)
  if (fuzzy && matches.length === 0 && allParts.length === 1 && parsed.phrases.length === 0) {
    const qw = allParts[0];
    const tokens = tokenizeWordsWithBounds(normalized);
    for (const tok of tokens) {
      if (isFuzzyWordMatch(tok.word, qw)) {
        const origStart = map[tok.start];
        const origEnd = map[tok.end];
        matches.push({
          start: origStart,
          end: origEnd,
          fuzzy: true,
          andMatch: false,
          snippetHtml: buildSnippetHtml(pageText, origStart, origEnd),
        });
      }
    }
  }

  return matches;
}

export function searchInBook(pages, query, options = {}) {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery || !Array.isArray(pages)) {
    return { query: cleanQuery, totalMatches: 0, matches: [], countsByPage: new Map() };
  }

  const matches = [];
  const countsByPage = new Map();
  let globalIdx = 0;

  for (const p of pages) {
    const pageHits = findMatchesInPage(p.text, cleanQuery, options);
    if (pageHits.length) {
      countsByPage.set(p.page, pageHits.length);
      for (let i = 0; i < pageHits.length; i++) {
        matches.push({
          index: globalIdx++,
          page: p.page,
          pageMatchIdx: i,
          start: pageHits[i].start,
          end: pageHits[i].end,
          fuzzy: pageHits[i].fuzzy,
          andMatch: pageHits[i].andMatch,
          snippetHtml: pageHits[i].snippetHtml,
        });
      }
    }
  }

  return {
    query: cleanQuery,
    totalMatches: matches.length,
    matches,
    countsByPage,
  };
}

/**
 * Search across ALL books, a specific CATEGORY (`tag:<name>`), OR a specific bookId.
 */
export function searchAllBooks(books, textsById, query, options = {}) {
  const {
    bookId = 'all',
    diacriticInsensitive = true,
    fuzzy = true,
    maxMatchesPerBook = 200,
  } = options;
  const cleanQuery = (query || '').trim();

  if (!cleanQuery) {
    return { query: '', totalMatches: 0, matchedBooksCount: 0, groups: [], hasFuzzyMatches: false };
  }

  let targetBooks = books;
  if (bookId && bookId.startsWith('tag:')) {
    const tagName = bookId.slice(4).toLowerCase();
    targetBooks = books.filter((b) =>
      (b.tags || []).some((t) => String(t).toLowerCase() === tagName)
    );
  } else if (bookId && bookId !== 'all') {
    targetBooks = books.filter((b) => b.id === bookId);
  }

  const groups = [];
  let totalMatches = 0;
  let hasFuzzyMatches = false;

  for (const book of targetBooks) {
    const pages = textsById.get(book.id);
    if (!pages || !pages.length) continue;

    const bookMatches = [];
    let bookTotalCount = 0;
    let bookExactCount = 0;

    for (const p of pages) {
      const hits = findMatchesInPage(p.text, cleanQuery, { diacriticInsensitive, fuzzy });
      if (hits.length) {
        bookTotalCount += hits.length;
        for (let i = 0; i < hits.length; i++) {
          if (!hits[i].fuzzy) bookExactCount++;
          else hasFuzzyMatches = true;
          if (bookMatches.length < maxMatchesPerBook) {
            bookMatches.push({
              page: p.page,
              pageMatchIdx: i,
              fuzzy: hits[i].fuzzy,
              andMatch: hits[i].andMatch,
              snippetHtml: hits[i].snippetHtml,
            });
          }
        }
      }
    }

    if (bookTotalCount > 0) {
      totalMatches += bookTotalCount;
      groups.push({
        book,
        totalCount: bookTotalCount,
        exactCount: bookExactCount,
        matches: bookMatches,
      });
    }
  }

  groups.sort((a, b) => (b.exactCount > 0) - (a.exactCount > 0) || b.totalCount - a.totalCount);

  return {
    query: cleanQuery,
    totalMatches,
    matchedBooksCount: groups.length,
    groups,
    hasFuzzyMatches,
  };
}

/**
 * Format plain text with optional Bionic Reading bold prefixes (preserving HTML safety).
 */
function formatSegmentText(rawSeg, bionic = false) {
  if (!bionic) return escapeHtml(rawSeg);
  return escapeHtml(rawSeg).replace(/([A-Za-z\u00c0-\u024f]{2,})/g, (word) => {
    const splitAt = word.length <= 3 ? 1 : Math.ceil(word.length * 0.48);
    return `<b class="bionic-lead">${word.slice(0, splitAt)}</b>${word.slice(splitAt)}`;
  });
}

/**
 * Render full page text with Search Highlights (<mark>), Saved Colored Highlights,
 * AND optional Bionic Reading bolding!
 */
export function highlightPageTextHtml(
  pageText,
  query,
  activePageMatchIdx = -1,
  options = {}
) {
  if (!pageText) return '<p class="text-empty-page">Kjo faqe nuk përmban tekst të nxjerrë.</p>';

  const bionic = Boolean(options.bionic);
  const savedHighlights = Array.isArray(options.savedHighlights) ? options.savedHighlights : [];
  const cleanQuery = (query || '').trim();

  // Build non-overlapping span list (search hits take precedence over saved highlights)
  const spans = [];

  if (cleanQuery) {
    const hits = findMatchesInPage(pageText, cleanQuery, options);
    hits.forEach((hit, idx) => {
      spans.push({
        start: hit.start,
        end: hit.end,
        type: 'search',
        isActive: idx === activePageMatchIdx,
      });
    });
  }

  // Locate saved colored highlights on this page (whitespace, newline & kerning-resilient!)
  const { normalized: normPage, map: pageMap } = normalizeWithMap(pageText, true);
  let compactPage = '';
  const compactMap = [];
  for (let k = 0; k < normPage.length; k++) {
    const ch = normPage[k];
    if (/\s|\u00ad|-/.test(ch)) continue;
    compactPage += ch;
    compactMap.push(pageMap[k]);
  }

  for (const hl of savedHighlights) {
    if (!hl?.quote || hl.quote.length < 1) continue;
    const { normalized: normQuote } = normalizeWithMap(hl.quote, true);
    if (!normQuote) continue;

    let start = -1;
    let end = -1;
    const idx = normPage.indexOf(normQuote);
    if (idx !== -1) {
      start = pageMap[idx];
      end = pageMap[idx + normQuote.length - 1];
    } else {
      const compactQ = normQuote.replace(/[\s\u00ad-]+/g, '');
      if (compactQ.length >= 2) {
        const cIdx = compactPage.indexOf(compactQ);
        if (cIdx !== -1) {
          start = compactMap[cIdx];
          end = compactMap[cIdx + compactQ.length - 1];
        } else if (compactQ.length >= 16) {
          const anchorLen = Math.min(18, Math.floor(compactQ.length / 3));
          const hIdx = compactPage.indexOf(compactQ.slice(0, anchorLen));
          if (hIdx !== -1) {
            const tail = compactQ.slice(-anchorLen);
            const tIdx = compactPage.indexOf(tail, hIdx);
            if (tIdx !== -1 && tIdx - hIdx <= compactQ.length * 1.45) {
              start = compactMap[hIdx];
              end = compactMap[tIdx + tail.length - 1];
            }
          }
        }
      }
    }

    if (start !== -1 && end >= start) {
      const overlaps = spans.some((s) => !(end < s.start || start > s.end));
      if (!overlaps) {
        spans.push({
          start,
          end,
          type: 'user',
          color: hl.color || 'yellow',
          note: hl.note || '',
        });
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);

  let html = '';
  let cursor = 0;

  for (const sp of spans) {
    if (sp.start < cursor) continue;
    if (sp.start > cursor) {
      html += formatSegmentText(pageText.slice(cursor, sp.start), bionic);
    }
    const inner = formatSegmentText(pageText.slice(sp.start, sp.end + 1), bionic);
    if (sp.type === 'search') {
      const cls = sp.isActive ? 'reader-hl active' : 'reader-hl';
      const attr = sp.isActive ? ' data-active-match="true"' : '';
      html += `<mark class="${cls}"${attr}>${inner}</mark>`;
    } else {
      const titleAttr = sp.note ? ` title="${escapeHtml(sp.note)}"` : '';
      if (/^#[0-9a-f]{6}$/i.test(sp.color || '')) {
        const r = parseInt(sp.color.slice(1, 3), 16);
        const g = parseInt(sp.color.slice(3, 5), 16);
        const b = parseInt(sp.color.slice(5, 7), 16);
        html += `<mark class="user-hl" style="background:rgba(${r},${g},${b},0.42);"${titleAttr}>${inner}</mark>`;
      } else {
        html += `<mark class="user-hl user-hl-${escapeHtml(sp.color)}"${titleAttr}>${inner}</mark>`;
      }
    }
    cursor = sp.end + 1;
  }

  if (cursor < pageText.length) {
    html += formatSegmentText(pageText.slice(cursor), bionic);
  }

  return html
    .split(/\n\n+/)
    .map((para) => `<p>${para.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// --- Search History ---
export const searchHistory = {
  getAll() {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  },

  add(query) {
    const clean = (query || '').trim();
    if (clean.length < 2) return;
    const prev = this.getAll().filter((q) => q.toLowerCase() !== clean.toLowerCase());
    const next = [clean, ...prev].slice(0, 8);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  },

  clear() {
    localStorage.removeItem(HISTORY_KEY);
  },
};

// --- Voice Search ---
export function isVoiceSearchSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function startVoiceSearch({ lang = 'sq-AL', onResult, onStart, onEnd, onError }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    if (onError) onError('Shfletuesi nuk e mbështet kërkimin me zë.');
    return null;
  }

  const recognition = new SpeechRec();
  recognition.lang = lang;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;

  recognition.onstart = () => onStart && onStart();
  recognition.onend = () => onEnd && onEnd();
  recognition.onerror = (e) => {
    if (e.error === 'no-speech') onError && onError('Nuk u dëgjua zë. Provo sërish.');
    else if (e.error === 'not-allowed') onError && onError('Lejo aksesin e mikrofonit në shfletues.');
    else if (e.error !== 'aborted') onError && onError(`Gabim në mikrofon: ${e.error}`);
  };
  recognition.onresult = (event) => {
    let transcript = '';
    let isFinal = false;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
      if (event.results[i].isFinal) isFinal = true;
    }
    if (onResult) onResult(transcript.trim(), isFinal);
  };

  try {
    recognition.start();
  } catch (err) {
    onError && onError(err.message);
    return null;
  }
  return recognition;
}
