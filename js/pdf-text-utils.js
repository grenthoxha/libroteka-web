/** PDF fragments may split a word into glyphs, but explicit spaces must stay spaces. */
export function fragmentSeparator(previous, current, gap, fontHeight) {
  if (!previous || !current || /\s$/.test(previous) || /^\s/.test(current)) return '';
  return gap > fontHeight * 0.08 ? ' ' : '';
}

export function cleanQuoteText(text) {
  const ligatures = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl' };
  return String(text || '')
    .replace(/[ﬀﬁﬂﬃﬄ]/g, (ch) => ligatures[ch])
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/([\p{L}])-\s*\n\s*([\p{Ll}])/gu, '$1$2')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?…»)\]])/g, '$1')
    .replace(/([«(\[])\s+/g, '$1')
    .trim();
}

export function mergeMarkerFragments(words) {
  const result = [];
  for (const word of words) {
    const prev = result[result.length - 1];
    const sameLine = prev && Math.abs(prev.cy - word.cy) <= Math.min(prev.height, word.height) * 0.35;
    const gap = prev ? word.left - (prev.left + prev.width) : Infinity;
    // Never join separate tokens in one PDF item or tokens separated by actual whitespace.
    const splitGlyphs = prev && prev.itemIndex !== word.itemIndex &&
      !prev.spaceAfter && !word.spaceBefore &&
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

export function findOriginalPageFont(fonts, profile = {}) {
  const normalized = String(profile.cleanName || '').replace(/[-_](Identity-[HV]|WinAnsi|MacRoman)$/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = fonts.find((font) =>
    (normalized && font.normKey === normalized) ||
    (profile.realPdfName && font.rawBase === profile.realPdfName)
  );
  if (exact) return exact;
  // A matching style alone cannot identify one font among several different families.
  if (normalized || fonts.length !== 1) return null;
  const only = fonts[0];
  return ['isMono', 'isSerif', 'isBold', 'isItalic'].every((key) => Boolean(only[key]) === Boolean(profile[key])) ? only : null;
}
