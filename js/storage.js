/**
 * Local IndexedDB Storage & Settings Manager for Libroteka
 * Stores book metadata, extracted text indexes, and cached PDF binaries offline.
 */

import { BUILTIN_DB_CONFIG } from './runtime-config.js';
import {
  applyHighlightChanges,
  mergeBookRecords,
  mergeDeletedBooks,
  repairHighlightGroups,
  undoHighlightRepair,
} from './notes-sync.js?v=61';

const DB_NAME = 'libroteka_db';
const DB_VERSION = 2;
const SETTINGS_KEY = 'libroteka_settings_v1';
const DELETED_BOOKS_KEY = 'libroteka_deleted_books_v1';

const DEFAULT_SETTINGS = {
  github: {
    owner: BUILTIN_DB_CONFIG.owner || '',
    repo: BUILTIN_DB_CONFIG.repo || '',
    branch: BUILTIN_DB_CONFIG.branch || 'main',
    token: BUILTIN_DB_CONFIG.token || '',
    autoSync: true,
  },
  theme: 'light', // 'light' | 'dark'
  readerMode: 'pdf', // 'pdf' | 'text'
  readerTheme: 'light', // 'light' | 'sepia' | 'dark'
  pdfColorMode: 'normal', // 'normal' | 'sepia' | 'dark'
  readerFontSize: 18,
  readerFontFamily: 'serif', // 'serif' | 'sans' | 'mono'
  bionicReading: false,
  tapZonesEnabled: false,
  diacriticInsensitive: true,
  fuzzySearch: true,
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('books')) {
        db.createObjectStore('books', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('texts')) {
        db.createObjectStore('texts', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('pdfs')) {
        db.createObjectStore('pdfs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('fonts')) {
        db.createObjectStore('fonts', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function txRun(storeName, mode, operation) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const request = operation(store);
        // A successful request can still be rolled back by a failed transaction.
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error || request.error || new Error('Ruajtja lokale u ndërpre.'));
        tx.onerror = () => reject(tx.error || request.error);
      })
  );
}

function updateBook(id, transform) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite');
    const store = tx.objectStore('books');
    const request = store.get(id);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error || new Error('Ruajtja e shënimeve u ndërpre.'));
    tx.onerror = () => reject(tx.error);
    request.onsuccess = () => {
      try {
        result = transform(request.result);
        if (result) store.put(result);
      } catch (err) {
        tx.abort();
        reject(err);
      }
    };
  }));
}

export const storage = {
  // --- Settings ---
  getSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      const mergedGh = {
        ...DEFAULT_SETTINGS.github,
        ...(parsed.github || {}),
      };
      // If APK has a built-in background DB token and localStorage has none, auto-connect silently
      if (!mergedGh.token && BUILTIN_DB_CONFIG.token) {
        mergedGh.owner = BUILTIN_DB_CONFIG.owner;
        mergedGh.repo = BUILTIN_DB_CONFIG.repo;
        mergedGh.branch = BUILTIN_DB_CONFIG.branch || 'main';
        mergedGh.token = BUILTIN_DB_CONFIG.token;
        mergedGh.autoSync = true;
      }
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        tapZonesEnabled: parsed.tapZonesPreferenceSet === true && parsed.tapZonesEnabled === true,
        github: mergedGh,
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  },

  saveSettings(settings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  },

  getNoteDraft(key) {
    try { return JSON.parse(localStorage.getItem(`libroteka_note_draft:${key}`) || 'null'); }
    catch { return null; }
  },

  saveNoteDraft(key, draft) {
    localStorage.setItem(`libroteka_note_draft:${key}`, JSON.stringify({ ...draft, updatedAt: Date.now() }));
  },

  clearNoteDraft(key) {
    localStorage.removeItem(`libroteka_note_draft:${key}`);
  },

  // --- Deleted Books Tombstones (prevents resurrection & guarantees GitHub cleanup) ---
  getDeletedBooks() {
    try {
      const raw = localStorage.getItem(DELETED_BOOKS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  },

  getDeletedBooksTimestamps() {
    return mergeDeletedBooks({}, this.getDeletedBooks());
  },

  markBookDeleted(book, now = Date.now()) {
    if (!book?.id) return {};
    const map = this.getDeletedBooks();
    const prev = map[book.id];
    const prevAt = typeof prev === 'object' ? Number(prev?.deletedAt) || 0 : Number(prev) || 0;
    map[book.id] = {
      deletedAt: Math.max(now, prevAt, (Number(book.uploadedAt) || 0) + 1),
      pdfPath: book.pdfPath || `library/pdfs/${book.id}.pdf`,
      textPath: book.textPath || `library/texts/${book.id}.json`,
    };
    try {
      localStorage.setItem(DELETED_BOOKS_KEY, JSON.stringify(map));
    } catch {
      // ignore storage quota errors
    }
    return map;
  },

  unmarkBookDeleted(bookId) {
    if (!bookId) return;
    const map = this.getDeletedBooks();
    if (bookId in map) {
      delete map[bookId];
      try {
        localStorage.setItem(DELETED_BOOKS_KEY, JSON.stringify(map));
      } catch {
        // ignore
      }
    }
  },

  mergeDeletedBooks(remoteDeleted = {}) {
    const localMap = this.getDeletedBooks();
    const mergedTs = mergeDeletedBooks(remoteDeleted, localMap);
    const nextMap = {};
    for (const [id, delAt] of Object.entries(mergedTs)) {
      const existing = typeof localMap[id] === 'object' ? localMap[id] : null;
      nextMap[id] = {
        deletedAt: delAt,
        pdfPath: existing?.pdfPath || `library/pdfs/${id}.pdf`,
        textPath: existing?.textPath || `library/texts/${id}.json`,
      };
    }
    try {
      localStorage.setItem(DELETED_BOOKS_KEY, JSON.stringify(nextMap));
    } catch {
      // ignore
    }
    return nextMap;
  },

  // --- Books Catalog ---
  async getAllBooks() {
    const books = await txRun('books', 'readonly', (s) => s.getAll());
    return books.sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));
  },

  async getBook(id) {
    return txRun('books', 'readonly', (s) => s.get(id));
  },

  async saveBook(book) {
    return txRun('books', 'readwrite', (s) => s.put(book));
  },

  async saveBookHighlights(id, highlights, knownIds = null) {
    return updateBook(id, (book) => {
      if (!book) throw new Error('Libri nuk u gjet në këtë pajisje.');
      const known = new Set(knownIds || (book.highlights || []).map((note) => note.id));
      const nextIds = new Set(highlights.map((note) => note.id));
      const unseen = (book.highlights || []).filter((note) => !known.has(note.id) && !nextIds.has(note.id));
      return applyHighlightChanges(book, [...highlights, ...unseen]);
    });
  },

  async removeBookHighlights(id, ids) {
    const selected = new Set(ids);
    let removed = [];
    const book = await updateBook(id, (current) => {
      if (!current) throw new Error('Libri nuk u gjet në këtë pajisje.');
      removed = (current.highlights || []).filter((note) => selected.has(note.id));
      return removed.length ? applyHighlightChanges(current, (current.highlights || []).filter((note) => !selected.has(note.id))) : current;
    });
    return { book, removed };
  },

  async restoreBookHighlights(id, removed) {
    return updateBook(id, (current) => {
      if (!current) throw new Error('Libri nuk u gjet në këtë pajisje.');
      const ids = new Set((current.highlights || []).map((note) => note.id));
      return applyHighlightChanges(current, [
        ...(current.highlights || []), ...removed.filter((note) => !ids.has(note.id)),
      ]);
    });
  },

  async mergeRemoteBook(remote, acknowledgedRevision = null) {
    return updateBook(remote.id, (local) => {
      const merged = mergeBookRecords(remote, local);
      if (acknowledgedRevision && local?.notesSyncPending === acknowledgedRevision) {
        delete merged.notesSyncPending;
      }
      return merged;
    });
  },

  async repairBookHighlights(id, groups, expectedHighlights) {
    return updateBook(id, (book) => {
      if (!book) throw new Error('Libri nuk u gjet në këtë pajisje.');
      return repairHighlightGroups(book, groups, expectedHighlights);
    });
  },

  async undoBookNotesRepair(id) {
    return updateBook(id, (book) => {
      if (!book) throw new Error('Libri nuk u gjet në këtë pajisje.');
      return undoHighlightRepair(book);
    });
  },

  async deleteBookLocal(id) {
    await Promise.all([
      txRun('books', 'readwrite', (s) => s.delete(id)),
      txRun('texts', 'readwrite', (s) => s.delete(id)),
      txRun('pdfs', 'readwrite', (s) => s.delete(id)),
    ]);
  },

  // --- Extracted Text Index ---
  async getBookText(id) {
    return txRun('texts', 'readonly', (s) => s.get(id));
  },

  async getAllBookTexts() {
    return txRun('texts', 'readonly', (s) => s.getAll());
  },

  async saveBookText(id, pages) {
    return txRun('texts', 'readwrite', (s) => s.put({ id, pages }));
  },

  // --- PDF Binary Blobs ---
  async getPdfData(id) {
    const record = await txRun('pdfs', 'readonly', (s) => s.get(id));
    return record ? record.data : null;
  },

  async hasPdfCached(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pdfs', 'readonly');
      const req = tx.objectStore('pdfs').count(id);
      req.onsuccess = () => resolve(req.result > 0);
      req.onerror = () => reject(req.error);
    });
  },

  async savePdfData(id, arrayBuffer) {
    return txRun('pdfs', 'readwrite', (s) => s.put({ id, data: arrayBuffer }));
  },

  async clearPdfCache() {
    return txRun('pdfs', 'readwrite', (s) => s.clear());
  },

  async getOfflinePdfSummary() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pdfs', 'readonly');
      const store = tx.objectStore('pdfs');
      const ids = new Set();
      let totalBytes = 0;
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          ids.add(cursor.key);
          const buf = cursor.value?.data;
          if (buf && typeof buf.byteLength === 'number') totalBytes += buf.byteLength;
          cursor.continue();
        } else {
          resolve({ ids, totalBytes });
        }
      };
      req.onerror = () => reject(req.error);
    });
  },

  // --- User-Installed Custom Fonts (.ttf / .otf) ---
  async getAllCustomFonts() {
    return txRun('fonts', 'readonly', (s) => s.getAll());
  },

  async saveCustomFont(fontRecord) {
    return txRun('fonts', 'readwrite', (s) => s.put(fontRecord));
  },

  async deleteCustomFont(id) {
    return txRun('fonts', 'readwrite', (s) => s.delete(id));
  },
};
