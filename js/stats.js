/**
 * Reading Statistics, Streak Tracker & Estimated Time Remaining for Libroteka
 */

const STATS_KEY = 'libroteka_reading_stats_v1';

function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadRawStats() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATS_KEY) || '{}');
    return {
      dailyPages: parsed.dailyPages || {}, // { "2026-12-03": 12 }
      lastOpenedBookId: parsed.lastOpenedBookId || null,
      lastOpenedAt: parsed.lastOpenedAt || 0,
    };
  } catch {
    return { dailyPages: {}, lastOpenedBookId: null, lastOpenedAt: 0 };
  }
}

function saveRawStats(data) {
  localStorage.setItem(STATS_KEY, JSON.stringify(data));
}

export const readingStats = {
  recordBookOpened(bookId) {
    const data = loadRawStats();
    data.lastOpenedBookId = bookId;
    data.lastOpenedAt = Date.now();
    saveRawStats(data);
  },

  recordPageRead(bookId) {
    const data = loadRawStats();
    const key = todayKey();
    data.dailyPages[key] = (data.dailyPages[key] || 0) + 1;
    if (bookId) {
      data.lastOpenedBookId = bookId;
      data.lastOpenedAt = Date.now();
    }
    saveRawStats(data);
  },

  getSummary() {
    const data = loadRawStats();
    const today = todayKey();
    const pagesToday = data.dailyPages[today] || 0;

    // Pages in last 7 days
    let pagesWeek = 0;
    const now = new Date();
    for (let i = 0; i < 7; i++) {
      const dt = new Date(now);
      dt.setDate(now.getDate() - i);
      pagesWeek += data.dailyPages[todayKey(dt)] || 0;
    }

    // Consecutive reading days streak
    let streak = 0;
    for (let i = 0; i < 365; i++) {
      const dt = new Date(now);
      dt.setDate(now.getDate() - i);
      const count = data.dailyPages[todayKey(dt)] || 0;
      if (count > 0) {
        streak++;
      } else if (i === 0) {
        // If user hasn't read yet today, keep streak alive if they read yesterday
        continue;
      } else {
        break;
      }
    }

    return {
      pagesToday,
      pagesWeek,
      streak,
      lastOpenedBookId: data.lastOpenedBookId,
    };
  },

  /**
   * Estimate remaining reading time (~1.5 minutes per remaining page).
   */
  formatTimeRemaining(book) {
    const total = book.pageCount || 1;
    const current = Math.min(total, book.lastReadPage || 1);
    const left = Math.max(0, total - current);
    if (left === 0) return 'Përfunduar';
    const mins = Math.max(1, Math.round(left * 1.5));
    if (mins < 60) return `~${mins} min të mbetura`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem ? `~${hrs}h ${rem}m të mbetura` : `~${hrs}h të mbetura`;
  },
};
