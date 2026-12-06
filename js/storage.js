/**
 * Local IndexedDB Storage & Settings Manager for Libroteka
 * Stores book metadata, extracted text indexes, and cached PDF binaries offline.
 */

import { BUILTIN_DB_CONFIG } from './runtime-config.js';

const DB_NAME = 'libroteka_db';
const DB_VERSION = 2;
const SETTINGS_KEY = 'libroteka_settings_v1';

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
  tapZonesEnabled: true,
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
    req.onerror = () => reject(req.error);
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
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })
  );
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
        github: mergedGh,
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  },

  saveSettings(settings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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
