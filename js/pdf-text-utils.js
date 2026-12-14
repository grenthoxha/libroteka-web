/** PDF fragments may split a word into glyphs, but explicit spaces must stay spaces. */
export function fragmentSeparator(previous, current, gap, fontHeight) {
  if (!previous || !current || /\s$/.test(previous) || /^\s/.test(current)) return '';
  return gap > fontHeight * 0.08 ? ' ' : '';
}

const SUPERSCRIPT_DIGIT_MAP = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

export function toSuperscriptDigits(str) {
  return String(str || '').replace(/[0-9]/g, (d) => SUPERSCRIPT_DIGIT_MAP[d] || d);
}

export function cleanQuoteText(text) {
  const ligatures = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl' };
  const normalized = String(text || '')
    .replace(/[ﬀﬁﬂﬃﬄ]/g, (ch) => ligatures[ch])
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/\r\n?/g, '\n');

  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map((para) =>
      para
        .replace(/([\p{L}])-\s*\n\s*([\p{Ll}])/gu, '$1$2')
        .replace(/[ \t]*\n[ \t]*/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.;:!?…»)\]])/g, '$1')
        .replace(/([«(\[])\s+/g, '$1')
        .trim()
    )
    .filter(Boolean);

  return paragraphs.join('\n\n');
}

/**
 * Transitive visual line clustering & reading-order sort for PDF word boxes.
 * Prevents V8 non-transitive sort scrambling and keeps raised superscript numerals
 * (e.g. footnote markers ¹, ², ³) attached cleanly to their parent line!
 */
export function orderPdfWordBoxes(rawWords) {
  if (!Array.isArray(rawWords) || !rawWords.length) return [];

  const heights = rawWords
    .map((w) => Number(w.height) || 0)
    .filter((h) => h > 2)
    .sort((a, b) => a - b);
  const medianWordH = heights.length ? heights[Math.floor(heights.length * 0.5)] : 12;

  // Separate regular words from small raised superscript candidates (e.g. "1", "2", "3")
  const primary = [];
  const smallNumeric = [];
  for (const w of rawWords) {
    const txt = String(w.text || '').trim();
    if (/^\d{1,3}$/.test(txt) && w.height < medianWordH * 0.84) {
      smallNumeric.push({ ...w });
    } else {
      primary.push({ ...w, isSuperscript: false });
    }
  }

  // Pure transitive numeric sort by vertical center
  primary.sort((a, b) => a.cy - b.cy || a.left - b.left);

  const lines = [];
  for (const w of primary) {
    let bestLine = null;
    let bestDist = Infinity;
    for (const line of lines) {
      const tol = Math.max(line.bodyH, w.height) * 0.48;
      const dist = Math.abs(w.cy - line.cy);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        bestLine = line;
      }
    }
    if (bestLine) {
      bestLine.words.push(w);
      bestLine.top = Math.min(bestLine.top, w.top);
      bestLine.bottom = Math.max(bestLine.bottom, w.top + w.height);
      bestLine.left = Math.min(bestLine.left, w.left);
      bestLine.right = Math.max(bestLine.right, w.left + w.width);
      bestLine.sumCy += w.cy;
      bestLine.cy = bestLine.sumCy / bestLine.words.length;
      bestLine.bodyH = Math.max(bestLine.bodyH, w.height);
    } else {
      lines.push({
        words: [w],
        top: w.top,
        bottom: w.top + w.height,
        left: w.left,
        right: w.left + w.width,
        sumCy: w.cy,
        cy: w.cy,
        bodyH: w.height,
      });
    }
  }

  // Attach raised numeric superscripts to their true parent line (never a bogus separate line!)
  for (const s of smallNumeric) {
    let targetLine = null;
    let bestScore = Infinity;
    for (const line of lines) {
      const inUpperBand =
        s.top >= line.top - line.bodyH * 0.45 &&
        s.top + s.height <= line.bottom + line.bodyH * 0.2;
      if (!inUpperBand) continue;
      // Prefer a line where a word sits immediately to the left or right of this superscript
      const nearWord = line.words.some(
        (lw) =>
          (s.left >= lw.left + lw.width - 4 && s.left <= lw.left + lw.width + line.bodyH * 1.4) ||
          (lw.left >= s.left + s.width - 4 && lw.left <= s.left + s.width + line.bodyH * 1.4)
      );
      const vDist = Math.abs(s.top - line.top);
      const score = vDist + (nearWord ? 0 : line.bodyH * 1.2);
      if (score < bestScore) {
        bestScore = score;
        targetLine = line;
      }
    }
    if (targetLine) {
      const raised = s.top + s.height < targetLine.bottom - targetLine.bodyH * 0.12;
      targetLine.words.push({ ...s, isSuperscript: raised });
      targetLine.right = Math.max(targetLine.right, s.left + s.width);
    } else {
      lines.push({
        words: [{ ...s, isSuperscript: false }],
        top: s.top,
        bottom: s.top + s.height,
        left: s.left,
        right: s.left + s.width,
        sumCy: s.cy,
        cy: s.cy,
        bodyH: s.height,
      });
    }
  }

  // Sort lines strictly top-to-bottom, and words within each line strictly left-to-right
  lines.sort((a, b) => a.top - b.top || a.left - b.left);
  for (const line of lines) {
    line.words.sort((a, b) => a.left - b.left || a.itemIndex - b.itemIndex);
  }

  // Estimate page body column bounds & typical single-line leading for authentic paragraph detection
  const bodyLines = lines.filter((l) => l.words.length >= 3);
  const lefts = (bodyLines.length ? bodyLines : lines).map((l) => l.left).sort((a, b) => a - b);
  const rights = (bodyLines.length ? bodyLines : lines).map((l) => l.right).sort((a, b) => a - b);
  const bodyLeft = lefts.length ? lefts[Math.floor(lefts.length * 0.15)] : 0;
  const bodyRight = rights.length ? rights[Math.floor(rights.length * 0.85)] : 0;
  const flushLeftCount = bodyLines.filter((l) => Math.abs(l.left - bodyLeft) <= Math.max(5, l.bodyH * 0.4)).length;
  const hasFlushLeftBody = flushLeftCount >= 2 && flushLeftCount / Math.max(1, bodyLines.length) >= 0.35;

  const lineGaps = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i].top - lines[i - 1].bottom;
    const h = Math.max(lines[i - 1].bodyH, lines[i].bodyH);
    if (gap >= -h * 0.2 && gap <= h * 1.4) lineGaps.push(gap);
  }
  lineGaps.sort((a, b) => a - b);
  const medianLeading = lineGaps.length ? lineGaps[Math.floor(lineGaps.length * 0.45)] : 0;

  const ordered = [];
  lines.forEach((line, lineIndex) => {
    for (const w of line.words) {
      ordered.push({
        ...w,
        lineIndex,
        lineTop: line.top,
        lineBottom: line.bottom,
        lineHeight: line.bodyH,
        lineLeft: line.left,
        lineRight: line.right,
        bodyLeft,
        bodyRight,
        hasFlushLeftBody,
        medianLeading,
      });
    }
  });
  return ordered;
}

export function mergeMarkerFragments(words) {
  const result = [];
  for (const word of words) {
    const prev = result[result.length - 1];
    const sameLine =
      prev &&
      (prev.lineIndex !== undefined && word.lineIndex !== undefined
        ? prev.lineIndex === word.lineIndex
        : Math.abs(prev.cy - word.cy) <= Math.min(prev.height, word.height) * 0.35);
    const gap = prev ? word.left - (prev.left + prev.width) : Infinity;
    // Never join separate tokens in one PDF item, tokens separated by whitespace, or raised superscripts.
    const splitGlyphs =
      prev &&
      !prev.isSuperscript &&
      !word.isSuperscript &&
      prev.itemIndex !== word.itemIndex &&
      !prev.spaceAfter &&
      !word.spaceBefore &&
      gap >= -Math.min(prev.height, word.height) * 0.12 &&
      gap <= Math.min(prev.height, word.height) * 0.08;
    if (sameLine && splitGlyphs) {
      const right = Math.max(prev.left + prev.width, word.left + word.width);
      const bottom = Math.max(prev.top + prev.height, word.top + word.height);
      prev.text += word.text;
      prev.top = Math.min(prev.top, word.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
      prev.cx = prev.left + prev.width / 2;
      prev.cy = prev.top + prev.height / 2;
      prev.itemIndex = word.itemIndex;
      prev.spaceAfter = word.spaceAfter;
    } else result.push({ ...word });
  }
  return result;
}

/**
 * Join ordered PDF word boxes into clean, original-preserving book prose:
 * - Preserves real paragraph breaks (\n\n) detected from indents, extra vertical gaps, short lines, or headings
 * - Renders raised numeric footnote markers as authentic Unicode superscripts (¹, ², ³)
 * - Unwraps hyphenated words across line breaks (psiko- + logjia -> psikologjia)
 */
export function joinOrderedWordBoxes(selectedWords) {
  if (!Array.isArray(selectedWords) || !selectedWords.length) return '';
  let out = '';

  for (let i = 0; i < selectedWords.length; i++) {
    const w = selectedWords[i];
    const rawTxt = String(w.text || '').trim();
    if (!rawTxt) continue;

    const isSupNum = Boolean(w.isSuperscript && /^\d{1,3}$/.test(rawTxt));
    const txt = isSupNum ? toSuperscriptDigits(rawTxt) : rawTxt;

    if (!out) {
      out = txt;
      continue;
    }

    const prev = selectedWords[i - 1];
    const isNewLine =
      prev.lineIndex !== undefined && w.lineIndex !== undefined
        ? w.lineIndex !== prev.lineIndex
        : w.top > prev.top + Math.min(prev.height, w.height) * 0.45;

    if (!isNewLine) {
      if (isSupNum || /^[,.;:!?…»”')\]]/.test(txt)) {
        out += txt;
      } else {
        out += ` ${txt}`;
      }
      continue;
    }

    // Decide whether this line transition is a REAL book paragraph break (\n\n) or a wrapped line
    const prevH = prev.lineHeight || prev.height || 12;
    const curH = w.lineHeight || w.height || 12;
    const maxH = Math.max(prevH, curH);
    const lineGap =
      w.lineTop !== undefined && prev.lineBottom !== undefined
        ? w.lineTop - prev.lineBottom
        : w.top - (prev.top + prev.height);
    const medianLead = Number.isFinite(w.medianLeading) ? w.medianLeading : 0;

    const extraVerticalGap =
      lineGap > Math.max(maxH * 0.52, medianLead > 0 ? medianLead + maxH * 0.35 : maxH * 0.55);
    const fontShift = Math.abs(curH - prevH) / maxH > 0.22;
    const indentedStart =
      Boolean(w.hasFlushLeftBody) &&
      w.lineLeft !== undefined &&
      w.bodyLeft !== undefined &&
      w.lineLeft - w.bodyLeft > Math.max(curH * 0.72, 7);
    const shortPrevLine =
      prev.lineRight !== undefined &&
      w.bodyRight !== undefined &&
      w.bodyRight > w.bodyLeft + maxH * 6 &&
      w.bodyRight - prev.lineRight > prevH * 2.1 &&
      /[.!?:…»”')⁰¹²³⁴⁵⁶⁷⁸⁹]\s*$/.test(out);
    const listOrQuoteStart = /^([•▪●–—-]\s|\d+[.)]\s)/.test(txt);

    const isParagraphBreak =
      extraVerticalGap || fontShift || indentedStart || shortPrevLine || listOrQuoteStart;

    if (isParagraphBreak) {
      out += `\n\n${txt}`;
    } else if (/[\p{L}]-$/u.test(out) && /^[\p{Ll}]/u.test(txt)) {
      out = out.slice(0, -1) + txt;
    } else if (isSupNum || /^[,.;:!?…»”')\]]/.test(txt)) {
      out += txt;
    } else {
      out += ` ${txt}`;
    }
  }

  return cleanQuoteText(out);
}

export function findOriginalPageFont(fonts, profile = {}) {
  const normalized = String(profile.cleanName || '')
    .replace(/[-_]\d{3,}$/, '')
    .replace(/[-_](Identity-[HV]|WinAnsi|MacRoman)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const exact = fonts.find((font) => {
    const fNorm = String(font.normKey || '').replace(/\d{3,}$/, '');
    return (
      (normalized && (font.normKey === normalized || fNorm === normalized)) ||
      (profile.realPdfName && font.rawBase === profile.realPdfName)
    );
  });
  if (exact) return exact;
  if (normalized) return null;
  const styleMatches = fonts.filter((f) =>
    ['isMono', 'isSerif', 'isBold', 'isItalic'].every((key) => Boolean(f[key]) === Boolean(profile[key]))
  );
  if (styleMatches.length === 1) return styleMatches[0];
  if (styleMatches.length > 1) {
    const fam = (s) => String(s || '').replace(/\d{3,}$/, '').replace(/(regular|bold|italic|oblique|roman|book|medium)$/i, '');
    const firstFam = fam(styleMatches[0].normKey);
    if (firstFam && styleMatches.every((m) => fam(m.normKey) === firstFam)) {
      return styleMatches[0];
    }
  }
  return null;
}
