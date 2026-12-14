/**
 * Libroteka — Main Application Orchestrator (V3 Complete)
 * Connects:
 *  - Continue Reading Hero + Reading Stats & Streaks
 *  - Reading Shelves, Favorites (★), Custom Category Tags & Tag Search
 *  - Anti-Duplicate SHA-256 Upload Detection + Android Web Share Target
 *  - Smart Search ("phrases", AND words, -exclusions, fuzzy, voice, history)
 *  - Offline Cache Manager ("✓ Offline" badges + Download All Offline)
 *  - 3-Second Android QR Sync Setup (#ghsync= auto-import)
 *  - Fullscreen Reader Pro, Split-Screen, Flashcards, Quote Cards & GitHub DB Sync
 */

import { storage } from './storage.js?v=61';
import { isBookDeleted } from './notes-sync.js?v=61';
import { APP_VERSION } from './app-version.js?v=61';
import { processPdfFile, inspectPdfForNaming, loadPdfDocument } from './pdf-engine.js?v=61';
import { GitHubDatabase } from './github-db.js?v=61';
import {
  searchAllBooks,
  escapeHtml,
  normalizeWithMap,
  isVoiceSearchSupported,
  startVoiceSearch,
} from './search-engine.js?v=25';
import { BookReader } from './reader.js?v=61';
import {
  buildBookSummaryPdfBytes,
  exportBookNotesToPdf,
  coalesceContinuousHighlights,
} from './reader-extras.js?v=61';
import { FlashcardsManager } from './flashcards.js';
import { QuoteCardStudio } from './quote-card.js';
import { SplitComparisonReader } from './split-reader.js';
import { readingStats } from './stats.js';
import {
  buildAndroidSyncUrl,
  renderQrToCanvas,
  decodeGithubConfigCode,
  consumeUrlGithubSyncConfig,
} from './qr-sync.js';

const SHARED_CACHE_NAME = 'libroteka-shared-pdfs-v1';

const STATUS_LABELS = {
  'to-read': 'Për të lexuar',
  reading: 'Duke lexuar',
  finished: 'I përfunduar',
};

const state = {
  settings: storage.getSettings(),
  books: [],
  textsById: new Map(),
  cachedPdfIds: new Set(),
  cachedPdfBytes: 0,
  currentView: 'library',
  activeShelf: 'all',
  activeTag: 'all',
  filterText: '',
  isSyncing: false,
  githubConnected: false,
  progressSyncTimer: null,
  expandedSearchBooks: new Set(),
  globalVoiceRec: null,
  syncAgain: false,
  syncRetryDelay: 15000,
  lastSuccessfulSync: 0,
  noteUndo: [],
};

let githubDb = new GitHubDatabase(state.settings.github);
let reader = null;
let flashcardsManager = null;
let quoteCardStudio = null;
let splitReader = null;

// ============================================================================
// DOM References
// ============================================================================

const el = {
  navItems: document.querySelectorAll('[data-view]'),
  views: {
    library: document.getElementById('view-library'),
    search: document.getElementById('view-search'),
    notes: document.getElementById('view-notes'),
    flashcards: document.getElementById('view-flashcards'),
    settings: document.getElementById('view-settings'),
  },
  navBookCount: document.getElementById('navBookCount'),
  navNotesCount: document.getElementById('navNotesCount'),
  navFlashcardCount: document.getElementById('navFlashcardCount'),
  notesViewSubtitle: document.getElementById('notesViewSubtitle'),
  notesViewBookSelect: document.getElementById('notesViewBookSelect'),
  notesViewDownloadPdfBtn: document.getElementById('notesViewDownloadPdfBtn'),
  notesViewOpenBookBtn: document.getElementById('notesViewOpenBookBtn'),
  notesViewSyncBtn: document.getElementById('notesViewSyncBtn'),
  notesViewRepairBtn: document.getElementById('notesViewRepairBtn'),
  notesViewUndoRepairBtn: document.getElementById('notesViewUndoRepairBtn'),
  notesActionsMenu: document.getElementById('notesActionsMenu'),
  notesViewFilterInput: document.getElementById('notesViewFilterInput'),
  notesPdfControls: document.getElementById('notesPdfControls'),
  notesPdfZoomReset: document.getElementById('notesPdfZoomReset'),
  notesViewToolbar: document.getElementById('notesViewToolbar'),
  notesViewTabPdf: document.getElementById('notesViewTabPdf'),
  notesViewTabList: document.getElementById('notesViewTabList'),
  notesViewCountMeta: document.getElementById('notesViewCountMeta'),
  notesViewStageWrap: document.getElementById('notesViewStageWrap'),
  notesViewPdfStage: document.getElementById('notesViewPdfStage'),
  notesViewListStage: document.getElementById('notesViewListStage'),
  sidebarGithubDot: document.getElementById('sidebarGithubDot'),
  mobileGithubDot: document.getElementById('mobileGithubDot'),
  settingsStatusDot: document.getElementById('settingsStatusDot'),
  settingsConnectionText: document.getElementById('settingsConnectionText'),
  syncButtons: document.querySelectorAll('.sync-trigger-btn'),
  sidebarSyncLabel: document.getElementById('sidebarSyncLabel'),
  themeButtons: document.querySelectorAll('.theme-toggle-btn'),

  pdfFileInput: document.getElementById('pdfFileInput'),
  uploadButtons: [
    document.getElementById('sidebarUploadBtn'),
    document.getElementById('mobileUploadBtn'),
    document.getElementById('emptyUploadBtn'),
  ],

  continueSection: document.getElementById('continueReadingSection'),
  continueCover: document.getElementById('continueCover'),
  continueBookTitle: document.getElementById('continueBookTitle'),
  continueBookMeta: document.getElementById('continueBookMeta'),
  continueProgressFill: document.getElementById('continueProgressFill'),
  continueReadBtn: document.getElementById('continueReadBtn'),
  statPagesToday: document.getElementById('statPagesToday'),
  statPagesWeek: document.getElementById('statPagesWeek'),
  statStreak: document.getElementById('statStreak'),

  libraryStats: document.getElementById('libraryStats'),
  libraryFilterInput: document.getElementById('libraryFilterInput'),
  quickGlobalSearchBtn: document.getElementById('quickGlobalSearchBtn'),
  shelfPillsBar: document.getElementById('shelfPillsBar'),
  shelfPills: document.querySelectorAll('.shelf-pill'),
  cntShelfAll: document.getElementById('cntShelfAll'),
  cntShelfReading: document.getElementById('cntShelfReading'),
  cntShelfToRead: document.getElementById('cntShelfToRead'),
  cntShelfFinished: document.getElementById('cntShelfFinished'),
  cntShelfFavorites: document.getElementById('cntShelfFavorites'),
  tagFilterBar: document.getElementById('tagFilterBar'),

  githubHintBanner: document.getElementById('githubHintBanner'),
  bannerConnectGithubBtn: document.getElementById('bannerConnectGithubBtn'),
  emptyConnectGithubBtn: document.getElementById('emptyConnectGithubBtn'),
  emptyLibraryState: document.getElementById('emptyLibraryState'),
  libraryDropzone: document.getElementById('libraryDropzone'),
  booksGrid: document.getElementById('booksGrid'),

  globalSearchInput: document.getElementById('globalSearchInput'),
  globalVoiceSearchBtn: document.getElementById('globalVoiceSearchBtn'),
  clearGlobalSearchBtn: document.getElementById('clearGlobalSearchBtn'),
  runGlobalSearchBtn: document.getElementById('runGlobalSearchBtn'),
  searchScopeSelect: document.getElementById('searchScopeSelect'),
  diacriticToggle: document.getElementById('diacriticToggle'),
  fuzzyToggle: document.getElementById('fuzzyToggle'),
  globalSearchSummary: document.getElementById('globalSearchSummary'),
  globalSearchResults: document.getElementById('globalSearchResults'),

  githubSettingsForm: document.getElementById('githubSettingsForm'),
  ghOwner: document.getElementById('ghOwner'),
  ghRepo: document.getElementById('ghRepo'),
  ghBranch: document.getElementById('ghBranch'),
  ghToken: document.getElementById('ghToken'),
  ghAutoSync: document.getElementById('ghAutoSync'),
  toggleTokenVisBtn: document.getElementById('toggleTokenVisBtn'),
  buildAndroidApkBtn: document.getElementById('buildAndroidApkBtn'),
  apkBuildResultBox: document.getElementById('apkBuildResultBox'),
  disconnectGithubBtn: document.getElementById('disconnectGithubBtn'),
  syncLogBox: document.getElementById('syncLogBox'),

  showQrSyncBtn: document.getElementById('showQrSyncBtn'),
  toggleImportCodeBtn: document.getElementById('toggleImportCodeBtn'),
  qrDisplayBox: document.getElementById('qrDisplayBox'),
  qrSyncCanvas: document.getElementById('qrSyncCanvas'),
  qrSyncCodeOutput: document.getElementById('qrSyncCodeOutput'),
  copyQrCodeBtn: document.getElementById('copyQrCodeBtn'),
  qrImportBox: document.getElementById('qrImportBox'),
  qrSyncCodeInput: document.getElementById('qrSyncCodeInput'),
  applyQrCodeBtn: document.getElementById('applyQrCodeBtn'),

  offlineManagerStats: document.getElementById('offlineManagerStats'),
  downloadAllOfflineBtn: document.getElementById('downloadAllOfflineBtn'),
  clearCacheBtn: document.getElementById('clearCacheBtn'),

  uploadNameModal: document.getElementById('uploadNameModal'),
  uploadNameModalHeading: document.getElementById('uploadNameModalHeading'),
  uploadNameCover: document.getElementById('uploadNameCover'),
  uploadNameFileName: document.getElementById('uploadNameFileName'),
  uploadNameFileStats: document.getElementById('uploadNameFileStats'),
  uploadNameForm: document.getElementById('uploadNameForm'),
  uploadNameTitleInput: document.getElementById('uploadNameTitleInput'),
  uploadNameAuthorInput: document.getElementById('uploadNameAuthorInput'),
  uploadNameTagsInput: document.getElementById('uploadNameTagsInput'),
  autoNameRemainingBtn: document.getElementById('autoNameRemainingBtn'),
  closeUploadNameBtn: document.getElementById('closeUploadNameBtn'),
  cancelUploadNameBtn: document.getElementById('cancelUploadNameBtn'),

  uploadModal: document.getElementById('uploadModal'),
  uploadModalTitle: document.getElementById('uploadModalTitle'),
  uploadModalFile: document.getElementById('uploadModalFile'),
  uploadProgressFill: document.getElementById('uploadProgressFill'),
  uploadProgressStage: document.getElementById('uploadProgressStage'),
  uploadProgressPct: document.getElementById('uploadProgressPct'),

  editBookModal: document.getElementById('editBookModal'),
  editBookForm: document.getElementById('editBookForm'),
  editBookId: document.getElementById('editBookId'),
  editBookTitle: document.getElementById('editBookTitle'),
  editBookAuthor: document.getElementById('editBookAuthor'),
  editBookTags: document.getElementById('editBookTags'),
  editBookStatus: document.getElementById('editBookStatus'),
  editBookFavorite: document.getElementById('editBookFavorite'),
  closeEditModalBtn: document.getElementById('closeEditModalBtn'),
  cancelEditBookBtn: document.getElementById('cancelEditBookBtn'),

  globalDropOverlay: document.getElementById('globalDropOverlay'),
  toastContainer: document.getElementById('toastContainer'),
};

// ============================================================================
// Utilities & Notifications
// ============================================================================

function notify(message, type = 'info', options = {}) {
  // Bottom black toast notifications are disabled across the entire app.
  if (type === 'error' && message) {
    console.error('[Libroteka]', message);
  }
  if (el.toastContainer) {
    el.toastContainer.innerHTML = '';
    el.toastContainer.hidden = true;
  }
}

function formatFileSize(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getEffectiveStatus(book) {
  if (book.status === 'finished' || book.status === 'reading' || book.status === 'to-read') {
    return book.status;
  }
  if (book.pageCount && (book.lastReadPage || 1) >= book.pageCount && book.pageCount > 1) return 'finished';
  if ((book.lastReadPage || 1) > 1) return 'reading';
  return 'to-read';
}

function getAllUniqueTags() {
  const set = new Map();
  for (const b of state.books) {
    for (const t of b.tags || []) {
      const clean = String(t).trim();
      if (clean && !set.has(clean.toLowerCase())) set.set(clean.toLowerCase(), clean);
    }
  }
  return Array.from(set.values()).sort((a, b) => a.localeCompare(b));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.content = theme === 'dark' ? '#121214' : '#C85A32';
}

function switchView(viewName) {
  state.currentView = viewName;
  Object.entries(el.views).forEach(([key, node]) => {
    if (node) node.classList.toggle('active', key === viewName);
  });
  el.navItems.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'search') {
    setTimeout(() => el.globalSearchInput.focus(), 60);
  } else if (viewName === 'notes') {
    renderGlobalNotesView();
  } else if (viewName === 'flashcards') {
    flashcardsManager?.renderGlobalView();
  } else if (viewName === 'settings') {
    refreshOfflineSummary();
  }
}

function setSyncStatusVisual(status, labelText = '') {
  const dots = [el.sidebarGithubDot, el.mobileGithubDot, el.settingsStatusDot].filter(Boolean);
  dots.forEach((dot) => {
    dot.classList.remove('connected', 'syncing', 'error');
    if (status === 'connected') dot.classList.add('connected');
    else if (status === 'syncing') dot.classList.add('syncing');
    else if (status === 'error') dot.classList.add('error');
  });

  el.syncButtons.forEach((btn) => btn.classList.toggle('syncing', status === 'syncing'));
  if (el.sidebarSyncLabel) {
    el.sidebarSyncLabel.textContent = status === 'syncing' ? 'Duke sinkronizuar...' : 'Sinkronizo';
  }
  if (labelText && el.settingsConnectionText) {
    el.settingsConnectionText.textContent = labelText;
  }

  const hideGithubChrome = githubDb.isConfigured() && status !== 'error';
  state.githubConnected = hideGithubChrome;
  const appShell = document.getElementById('app');
  if (appShell) appShell.classList.toggle('github-connected', hideGithubChrome);
  if (el.githubHintBanner) el.githubHintBanner.hidden = true;
}

function updateFlashcardBadge() {
  const count = state.books.reduce((sum, b) => sum + (b.flashcards?.length || 0), 0);
  if (el.navFlashcardCount) el.navFlashcardCount.textContent = String(count);
  const notesCount = state.books.reduce(
    (sum, b) => sum + coalesceContinuousHighlights(b.highlights || [], state.textsById.get(b.id) || []).length,
    0
  );
  if (el.navNotesCount) el.navNotesCount.textContent = String(notesCount);
}

// ============================================================================
// Global Notes View (#view-notes) — Live Classic Book-Page PDF Preview & List
// ============================================================================

let notesViewState = {
  selectedBookId: 'all',
  activeTab: 'list',
  pdfDoc: null,
  renderToken: 0,
  zoom: 1,
  repairBusy: false,
  filter: '',
};

function getSelectedNotesBook() {
  if (notesViewState.selectedBookId === 'all') return null;
  const withNotes = state.books.filter((b) => (b.highlights || []).length > 0);
  if (!withNotes.length) return null;
  return (
    withNotes.find((b) => b.id === notesViewState.selectedBookId) ||
    withNotes.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  );
}

async function renderGlobalNotesView() {
  if (!el.notesViewBookSelect || !el.notesViewPdfStage) return;
  ++notesViewState.renderToken;
  const booksWithNotes = state.books
    .filter((b) => (b.highlights || []).length > 0)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  el.notesViewBookSelect.innerHTML = '';
  if (!booksWithNotes.length) {
    notesViewState.selectedBookId = 'all';
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Asnjë libër me shënime ende';
    el.notesViewBookSelect.appendChild(opt);
    el.notesViewBookSelect.disabled = true;
    el.notesViewDownloadPdfBtn.disabled = true;
    el.notesViewOpenBookBtn.disabled = true;
    el.notesViewOpenBookBtn.hidden = true;
    el.notesViewRepairBtn.disabled = true;
    el.notesViewUndoRepairBtn.hidden = true;
    el.notesViewFilterInput.hidden = true;
    el.notesPdfControls.hidden = true;
    if (el.notesViewToolbar) el.notesViewToolbar.hidden = true;
    el.notesViewPdfStage.hidden = false;
    el.notesViewListStage.hidden = true;
    el.notesViewListStage.innerHTML = '';
    if (notesViewState.pdfDoc) {
      notesViewState.pdfDoc.destroy().catch(() => {});
      notesViewState.pdfDoc = null;
    }
    el.notesViewPdfStage.innerHTML =
      '<div class="notes-preview-empty"><p>Nuk ke ende shënime. Hap një libër, zgjidh një fjali dhe shto mendimin tënd.</p><button type="button" class="btn btn-primary" id="notesOpenLibraryBtn">Hap bibliotekën</button></div>';
    document.getElementById('notesOpenLibraryBtn').addEventListener('click', () => switchView('library'));
    return;
  }

  el.notesViewBookSelect.disabled = false;
  const allOption = document.createElement('option');
  allOption.value = 'all'; allOption.textContent = 'Të gjithë librat';
  el.notesViewBookSelect.appendChild(allOption);
  for (const b of booksWithNotes) {
    const coalescedCount = coalesceContinuousHighlights(
      b.highlights || [],
      state.textsById.get(b.id) || []
    ).length;
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = `${b.title} (${coalescedCount})`;
    el.notesViewBookSelect.appendChild(opt);
  }

  const book = getSelectedNotesBook();
  const coalescedNotes = (book ? [book] : booksWithNotes).flatMap((entry) => coalesceContinuousHighlights(entry.highlights || [], state.textsById.get(entry.id) || []));
  notesViewState.selectedBookId = book?.id || 'all';
  el.notesViewBookSelect.value = notesViewState.selectedBookId;
  el.notesViewDownloadPdfBtn.disabled = !book;
  el.notesViewOpenBookBtn.disabled = !book;
  el.notesViewOpenBookBtn.hidden = !book;
  el.notesViewTabPdf.disabled = !book;
  el.notesViewTabPdf.title = book ? 'Shiko faqet për printim' : 'Zgjidh një libër për pamjen PDF';
  el.notesViewDownloadPdfBtn.textContent = book ? 'Shkarko shënimet si PDF' : 'Për PDF, zgjidh një libër sipër';
  el.notesViewRepairBtn.disabled = !book || notesViewState.repairBusy;
  el.notesViewUndoRepairBtn.hidden = !book?.notesRepairBackup;
  el.notesViewUndoRepairBtn.disabled = notesViewState.repairBusy;
  if (el.notesViewToolbar) el.notesViewToolbar.hidden = false;
  if (el.notesViewCountMeta) {
    const n = coalescedNotes.length;
    el.notesViewCountMeta.textContent = `${n} ${n === 1 ? 'shënim' : 'shënime'}`;
  }
  if (el.notesViewTabList) {
    el.notesViewTabList.textContent = `Shënimet (${coalescedNotes.length})`;
  }

  if (!book) notesViewState.activeTab = 'list';
  el.notesViewFilterInput.placeholder = book ? 'Kërko në shënimet e këtij libri…' : 'Kërko në të gjitha shënimet…';
  const isPdf = notesViewState.activeTab !== 'list';
  el.notesViewStageWrap.classList.toggle('is-list', !isPdf);
  el.notesViewFilterInput.hidden = isPdf;
  el.notesPdfControls.hidden = !isPdf;
  el.notesViewTabPdf?.classList.toggle('active', isPdf);
  el.notesViewTabPdf?.setAttribute('aria-selected', String(isPdf));
  el.notesViewTabList?.classList.toggle('active', !isPdf);
  el.notesViewTabList?.setAttribute('aria-selected', String(!isPdf));
  el.notesViewPdfStage.hidden = !isPdf;
  el.notesViewListStage.hidden = isPdf;

  if (isPdf) {
    await renderGlobalNotesPdfPreview(book);
  } else {
    renderGlobalNotesList(book);
  }
}

async function renderGlobalNotesPdfPreview(book) {
  const stage = el.notesViewPdfStage;
  if (!stage || !book) return;
  stage.innerHTML = '<div class="notes-preview-empty">Duke përgatitur pamjen e faqes së librit...</div>';
  const token = ++notesViewState.renderToken;
  notesViewState.zoom = 1;

  try {
    const { bytes, pageCount } = await buildBookSummaryPdfBytes(
      book,
      [595.28, 841.89],
      state.textsById.get(book.id) || []
    );
    if (token !== notesViewState.renderToken) return;
    if (notesViewState.pdfDoc) {
      try {
        await notesViewState.pdfDoc.destroy();
      } catch {
        // ignore
      }
    }
    const doc = await loadPdfDocument(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    if (token !== notesViewState.renderToken) {
      try {
        await doc.destroy();
      } catch {
        // ignore
      }
      return;
    }
    notesViewState.pdfDoc = doc;

    const wrapW = Math.max(280, (el.notesViewStageWrap?.clientWidth || 720) - 28);
    const targetCssW = Math.min(680, wrapW);
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5) * 1.4, 3);

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= doc.numPages; p++) {
      const pdfPage = await doc.getPage(p);
      const baseVp = pdfPage.getViewport({ scale: 1 });
      const cssScale = targetCssW / baseVp.width;
      const renderVp = pdfPage.getViewport({ scale: cssScale * dpr });

      const sheet = document.createElement('div');
      sheet.className = 'notes-preview-page-sheet';
      const baseCssW = Math.round(baseVp.width * cssScale);
      sheet.dataset.baseWidth = String(baseCssW);
      sheet.style.width = `${baseCssW}px`;

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(renderVp.width);
      canvas.height = Math.round(renderVp.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await pdfPage.render({ canvasContext: ctx, viewport: renderVp }).promise;
      pdfPage.cleanup();

      sheet.appendChild(canvas);
      frag.appendChild(sheet);

      if (pageCount > 1) {
        const cap = document.createElement('div');
        cap.className = 'notes-preview-page-caption';
        cap.textContent = `Faqja ${p} nga ${pageCount}`;
        frag.appendChild(cap);
      }
    }

    if (token !== notesViewState.renderToken) return;
    stage.innerHTML = '';
    stage.appendChild(frag);
    setNotesPdfZoom(notesViewState.zoom);
  } catch (err) {
    if (token !== notesViewState.renderToken) return;
    console.error('Global notes PDF preview failed:', err);
    stage.innerHTML = `<div class="notes-preview-empty">Nuk u hap pamja e shënimeve: ${escapeHtml(err.message)}</div>`;
  }
}

function renderGlobalNotesList(book) {
  const stage = el.notesViewListStage;
  if (!stage) return;
  const books = book ? [book] : state.books.filter((entry) => (entry.highlights || []).length);
  let notes = books.flatMap((entry) => coalesceContinuousHighlights(entry.highlights || [], state.textsById.get(entry.id) || []).map((note) => ({ ...note, sourceBook: entry })));
  const query = normalizeWithMap(notesViewState.filter).normalized;
  if (query) notes = notes.filter((note) => normalizeWithMap(`${note.sourceBook.title} ${note.sourceBook.author || ''} ${note.quote || ''} ${note.note || ''}`).normalized.includes(query));
  const frag = document.createDocumentFragment();
  for (const h of notes) {
    const noteBook = h.sourceBook;
    const card = document.createElement('div');
    card.className = 'notes-preview-list-item';
    card.dataset.noteId = h.id;
    card.innerHTML = `
      <div class="notes-preview-list-top"><span>${book ? '' : `${escapeHtml(noteBook.title)} · `}Faqja ${h.page || 1}</span></div>
      ${h.quote ? `<div class="notes-preview-list-quote">${escapeHtml(h.quote)}</div>` : ''}
      ${h.note ? `<div class="notes-preview-list-note">Shënim: ${escapeHtml(h.note)}</div>` : ''}
      <div class="notes-preview-list-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-act="jump">Hap faqen</button>
        <button type="button" class="btn btn-ghost btn-sm" data-act="edit">Ndrysho</button>
        <button type="button" class="btn btn-ghost btn-sm" data-act="del" aria-label="Fshi shënimin">Fshi</button>
      </div>
    `;
    card.querySelector('[data-act="jump"]').addEventListener('click', () => {
      openBookInReader(noteBook, { page: h.page || 1 });
    });
    card.querySelector('[data-act="edit"]').addEventListener('click', async () => {
      if (await openBookInReader(noteBook, { page: h.page || 1 }) === false) return;
      reader.openNoteModal('', h.id, h);
    });
    card.tabIndex = 0;
    card.addEventListener('keydown', async (e) => {
      if (e.key === 'Delete' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        try {
          await deleteBookHighlights(noteBook.id, h.mergedIds?.length ? h.mergedIds : [h.id]);
        } catch (err) {
          notify(`Shënimi nuk u fshi: ${err.message}`, 'error');
        }
      }
    });
    card.querySelector('[data-act="del"]').addEventListener('click', async () => {
      try {
        await deleteBookHighlights(noteBook.id, h.mergedIds?.length ? h.mergedIds : [h.id]);
      } catch (err) {
        notify(`Shënimi nuk u fshi: ${err.message}`, 'error');
      }
    });
    frag.appendChild(card);
  }
  stage.innerHTML = '';
  if (!notes.length) {
    const empty = document.createElement('p');
    empty.className = 'notes-preview-empty';
    empty.textContent = 'Nuk u gjetën shënime për këtë kërkim.';
    frag.appendChild(empty);
  }
  stage.appendChild(frag);
}

function setNotesPdfZoom(zoom) {
  notesViewState.zoom = Math.max(1, Math.min(3, zoom));
  el.notesPdfZoomReset.textContent = `${Math.round(notesViewState.zoom * 100)}%`;
  el.notesViewPdfStage.querySelectorAll('.notes-preview-page-sheet').forEach((sheet) => {
    sheet.style.width = `${Math.round(Number(sheet.dataset.baseWidth) * notesViewState.zoom)}px`;
  });
}

function bindGlobalNotesViewEvents() {
  el.notesViewBookSelect?.addEventListener('change', () => {
    notesViewState.filter = '';
    el.notesViewFilterInput.value = '';
    notesViewState.selectedBookId = el.notesViewBookSelect.value || null;
    renderGlobalNotesView();
  });
  el.notesViewFilterInput.addEventListener('input', () => {
    notesViewState.filter = el.notesViewFilterInput.value.trim();
    const book = getSelectedNotesBook();
    renderGlobalNotesList(book);
  });
  document.getElementById('notesPdfZoomIn').addEventListener('click', () => setNotesPdfZoom(notesViewState.zoom + 0.5));
  document.getElementById('notesPdfZoomOut').addEventListener('click', () => setNotesPdfZoom(notesViewState.zoom - 0.5));
  el.notesPdfZoomReset.addEventListener('click', () => setNotesPdfZoom(1));
  el.notesActionsMenu.addEventListener('click', (event) => {
    if (event.target.closest('button')) el.notesActionsMenu.open = false;
  });
  document.addEventListener('click', (event) => {
    if (!el.notesActionsMenu.contains(event.target)) el.notesActionsMenu.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') el.notesActionsMenu.open = false;
  });
  el.notesViewTabPdf?.addEventListener('click', () => {
    notesViewState.activeTab = 'pdf';
    renderGlobalNotesView();
  });
  el.notesViewTabList?.addEventListener('click', () => {
    notesViewState.activeTab = 'list';
    renderGlobalNotesView();
  });
  el.notesViewDownloadPdfBtn?.addEventListener('click', async () => {
    const book = getSelectedNotesBook();
    if (!book) return;
    try {
      notify('Duke gjeneruar përmbledhjen PDF të shënimeve...', 'info');
      await exportBookNotesToPdf(book, state.textsById.get(book.id) || []);
      notify('Përmbledhja PDF e shënimeve u shkarkua!', 'success');
    } catch (err) {
      notify(`Gabim gjatë shkarkimit: ${err.message}`, 'error');
    }
  });
  el.notesViewOpenBookBtn?.addEventListener('click', () => {
    const book = getSelectedNotesBook();
    if (book) openBookInReader(book, { page: book.lastReadPage || 1 });
  });
  el.notesViewSyncBtn?.addEventListener('click', () => syncWithGitHub({ silent: false }));
  el.notesViewRepairBtn?.addEventListener('click', () => repairExistingNotes());
  el.notesViewUndoRepairBtn?.addEventListener('click', () => repairExistingNotes(true));

  // Double-tap zoom on the Notes View book page preview too!
  let lastTap = null;
  el.notesViewPdfStage?.addEventListener('pointerup', (e) => {
    if (e.target.closest('button')) return;
    const now = Date.now();
    if (lastTap && now - lastTap.t < 290 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 42) {
      lastTap = null;
      setNotesPdfZoom(notesViewState.zoom > 1.15 ? 1 : 2);
      return;
    }
    lastTap = { x: e.clientX, y: e.clientY, t: now };
  });
}

async function repairExistingNotes(undo = false) {
  const book = getSelectedNotesBook();
  if (!book || notesViewState.repairBusy) return;
  notesViewState.repairBusy = true;
  el.notesViewRepairBtn.disabled = true;
  el.notesViewUndoRepairBtn.disabled = true;
  try {
    if (undo) {
      const saved = await storage.undoBookNotesRepair(book.id);
      applySavedHighlights(book.id, saved);
      notify('Bashkimi u zhbë. Shënimet e shtuara më pas mbetën të ruajtura.', 'success');
      return;
    }
    const previous = structuredClone(book.highlights || []);
    const pages = await getPagesForBook(book);
    if (!pages.some((page) => page.text?.trim())) {
      notify('Duhet teksti i librit për t’i lidhur saktë pjesët. Sinkronizo librin ose përdor OCR nëse është skanim.', 'info');
      return;
    }
    const groups = coalesceContinuousHighlights(previous, pages, { requirePageText: true });
    const count = groups.filter((group) => group.mergedIds?.length > 1).length;
    if (!count) {
      notify('Nuk u gjetën pjesë të tjera që mund të bashkohen me siguri.', 'info');
      return;
    }
    const saved = await storage.repairBookHighlights(book.id, groups, previous);
    applySavedHighlights(book.id, saved);
    notify(`U bashkuan pjesët në ${count} ${count === 1 ? 'shënim' : 'shënime'}. Kopja e mëparshme u ruajt në pajisje.`, 'success');
  } catch (err) {
    notify(`Shënimet nuk u ndryshuan: ${err.message}`, 'error');
  } finally {
    notesViewState.repairBusy = false;
    renderGlobalNotesView();
  }
}

// ============================================================================
// Offline Cache Manager
// ============================================================================

async function refreshOfflineSummary() {
  try {
    const { ids, totalBytes } = await storage.getOfflinePdfSummary();
    state.cachedPdfIds = ids;
    state.cachedPdfBytes = totalBytes;
    if (el.offlineManagerStats) {
      el.offlineManagerStats.textContent = `${ids.size} nga ${state.books.length} libra të ruajtur offline (${formatFileSize(totalBytes)}).`;
    }
  } catch {
    // ignore
  }
}

async function downloadBookForOffline(book) {
  if (!githubDb.isConfigured() || !book.syncedToGithub) return;
  notify(`Duke shkarkuar "${book.title}" për lexim offline...`, 'info');
  try {
    const buf = await githubDb.fetchBookPdf(book);
    await storage.savePdfData(book.id, buf);
    await refreshOfflineSummary();
    renderLibrary();
    notify(`"${book.title}" u ruajt offline!`, 'success');
  } catch (err) {
    notify(`Shkarkimi dështoi: ${err.message}`, 'error');
  }
}

async function downloadAllBooksOffline() {
  if (!githubDb.isConfigured()) {
    notify('Lidhu fillimisht me GitHub për të shkarkuar libra.', 'info');
    return;
  }
  const missing = state.books.filter((b) => b.syncedToGithub && !state.cachedPdfIds.has(b.id));
  if (!missing.length) {
    notify('Të gjithë librat janë tashmë të ruajtur offline!', 'success');
    return;
  }
  el.downloadAllOfflineBtn.disabled = true;
  let okCount = 0;
  for (const b of missing) {
    try {
      const buf = await githubDb.fetchBookPdf(b);
      await storage.savePdfData(b.id, buf);
      okCount++;
    } catch {
      // continue with rest
    }
  }
  el.downloadAllOfflineBtn.disabled = false;
  await refreshOfflineSummary();
  renderLibrary();
  notify(`U ruajtën ${okCount} libra për lexim offline!`, 'success');
}

// ============================================================================
// Data Loading, Continue Reading Hero, Shelves, Tags & Library Grid
// ============================================================================

async function loadLocalLibrary() {
  state.books = await storage.getAllBooks();
  const allTexts = await storage.getAllBookTexts();
  state.textsById.clear();
  for (const t of allTexts) state.textsById.set(t.id, t.pages || []);
  let repaired = false;
  for (const book of state.books) {
    if (book.notesRepairReviewed || book.notesRepairBackup || (book.highlights || []).length < 2) continue;
    const groups = coalesceContinuousHighlights(book.highlights, state.textsById.get(book.id) || [], { requirePageText: true });
    if (!groups.some((group) => group.mergedIds?.length > 1)) continue;
    try {
      Object.assign(book, await storage.repairBookHighlights(book.id, groups, book.highlights));
      repaired = true;
    } catch (err) {
      console.warn('Notes repair deferred:', err.message);
    }
  }
  await refreshOfflineSummary();
  renderLibrary();
  populateSearchScopeSelect();
  updateFlashcardBadge();
  flashcardsManager?.renderGlobalView();
  const activeBook = state.books.find((book) => book.id === reader?.book?.id);
  if (activeBook) refreshReaderNotes(activeBook);
  updateNotesSyncStatus();
  if (state.currentView === 'notes') renderGlobalNotesView();
  if (repaired) scheduleCatalogGitHubSync();
}

function renderContinueReadingHero() {
  if (!state.books.length) {
    el.continueSection.hidden = true;
    return;
  }

  const stats = readingStats.getSummary();
  const heroBook =
    state.books.find((b) => b.id === stats.lastOpenedBookId) ||
    state.books.find((b) => getEffectiveStatus(b) === 'reading') ||
    state.books[0];

  if (!heroBook) {
    el.continueSection.hidden = true;
    return;
  }

  el.continueSection.hidden = false;
  el.continueCover.innerHTML = heroBook.coverDataUrl
    ? `<img src="${heroBook.coverDataUrl}" alt="" />`
    : '';
  el.continueBookTitle.textContent = heroBook.title;
  const pct = heroBook.pageCount
    ? Math.min(100, Math.round(((heroBook.lastReadPage || 1) / heroBook.pageCount) * 100))
    : 0;
  el.continueBookMeta.textContent = `Faqja ${heroBook.lastReadPage || 1} / ${heroBook.pageCount || 1} (${pct}%) • ${readingStats.formatTimeRemaining(heroBook)}`;
  el.continueProgressFill.style.width = `${pct}%`;

  el.statPagesToday.textContent = String(stats.pagesToday);
  el.statPagesWeek.textContent = String(stats.pagesWeek);
  el.statStreak.textContent = `${stats.streak}${stats.streak > 0 ? '🔥' : ''}`;

  el.continueReadBtn.onclick = () => openBookInReader(heroBook);
}

function renderTagFilterBar() {
  const tags = getAllUniqueTags();
  if (!tags.length) {
    el.tagFilterBar.hidden = true;
    state.activeTag = 'all';
    return;
  }
  el.tagFilterBar.hidden = false;

  const frag = document.createDocumentFragment();
  const allChip = document.createElement('button');
  allChip.type = 'button';
  allChip.className = `tag-chip${state.activeTag === 'all' ? ' active' : ''}`;
  allChip.textContent = 'Të gjitha kategoritë';
  allChip.addEventListener('click', () => {
    state.activeTag = 'all';
    renderLibrary();
  });
  frag.appendChild(allChip);

  for (const tag of tags) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tag-chip${state.activeTag.toLowerCase() === tag.toLowerCase() ? ' active' : ''}`;
    btn.textContent = `#${tag}`;
    btn.addEventListener('click', () => {
      state.activeTag = state.activeTag.toLowerCase() === tag.toLowerCase() ? 'all' : tag;
      renderLibrary();
    });
    frag.appendChild(btn);
  }

  el.tagFilterBar.innerHTML = '';
  el.tagFilterBar.appendChild(frag);
}

function updateShelfCounts() {
  const total = state.books.length;
  el.shelfPillsBar.hidden = total === 0;
  let reading = 0,
    toRead = 0,
    finished = 0,
    favorites = 0;

  for (const b of state.books) {
    const st = getEffectiveStatus(b);
    if (st === 'reading') reading++;
    else if (st === 'finished') finished++;
    else toRead++;
    if (b.favorite) favorites++;
  }

  el.cntShelfAll.textContent = String(total);
  el.cntShelfReading.textContent = String(reading);
  el.cntShelfToRead.textContent = String(toRead);
  el.cntShelfFinished.textContent = String(finished);
  el.cntShelfFavorites.textContent = String(favorites);
}

function renderLibrary() {
  const total = state.books.length;
  el.navBookCount.textContent = String(total);
  updateShelfCounts();
  renderContinueReadingHero();
  renderTagFilterBar();

  const totalPages = state.books.reduce((sum, b) => sum + (b.pageCount || 0), 0);
  if (total === 0) {
    el.libraryStats.textContent = "Ngarko libra PDF për t'i lexuar dhe kërkuar brenda tyre.";
    el.emptyLibraryState.hidden = false;
    el.booksGrid.innerHTML = '';
    return;
  }

  el.emptyLibraryState.hidden = true;
  el.libraryStats.textContent = `${total} ${total === 1 ? 'libër' : 'libra'} • ${totalPages.toLocaleString()} faqe të indeksuara`;

  let filtered = state.books.filter((b) => {
    if (state.activeShelf === 'favorites' && !b.favorite) return false;
    if (state.activeShelf !== 'all' && state.activeShelf !== 'favorites') {
      if (getEffectiveStatus(b) !== state.activeShelf) return false;
    }
    if (state.activeTag !== 'all') {
      const hasTag = (b.tags || []).some(
        (t) => String(t).toLowerCase() === state.activeTag.toLowerCase()
      );
      if (!hasTag) return false;
    }
    return true;
  });

  const q = state.filterText.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter(
      (b) =>
        (b.title || '').toLowerCase().includes(q) ||
        (b.author || '').toLowerCase().includes(q) ||
        (b.tags || []).some((t) => String(t).toLowerCase().includes(q))
    );
  }

  if (!filtered.length) {
    el.booksGrid.innerHTML = `
      <div class="search-placeholder" style="grid-column: 1 / -1;">
        <h3>Nuk u gjet asnjë libër me këtë filtër</h3>
        <p>${q ? `Asnjë libër nuk përputhet me "${escapeHtml(state.filterText)}".` : 'Ndrysho raftin ose kategorinë lart.'}</p>
      </div>
    `;
    return;
  }

  const frag = document.createDocumentFragment();

  for (const book of filtered) {
    const status = getEffectiveStatus(book);
    const progressPct = book.pageCount
      ? Math.min(100, Math.round(((book.lastReadPage || 1) / book.pageCount) * 100))
      : 0;
    const isOfflineCached = state.cachedPdfIds.has(book.id);

    const card = document.createElement('article');
    card.className = 'book-card';

    const coverHtml = book.coverDataUrl
      ? `<img src="${book.coverDataUrl}" alt="Kopertina e ${escapeHtml(book.title)}" loading="lazy" />`
      : `<div class="book-cover-fallback">
           <span class="cover-label">PDF Libër</span>
           <span class="cover-title">${escapeHtml(book.title)}</span>
         </div>`;

    const rightBadge = isOfflineCached
      ? '<span class="book-pill offline-ok" title="I ruajtur lokalisht për lexim offline">✓ Offline</span>'
      : book.syncedToGithub
      ? '<button type="button" class="book-pill offline-dl" data-action="save-offline" title="Shkarko për lexim offline">⬇ Offline</button>'
      : '<span class="book-pill local">Lokal</span>';

    const tagsHtml = (book.tags || []).length
      ? `<div class="book-tags-row">${book.tags
          .slice(0, 3)
          .map((t) => `<span class="book-tag-mini">#${escapeHtml(t)}</span>`)
          .join('')}</div>`
      : '';

    card.innerHTML = `
      <div class="book-cover-wrap" data-action="open">
        ${coverHtml}
        <div class="book-badges">
          <span class="book-pill">${book.pageCount || '?'} fq</span>
          ${rightBadge}
        </div>
        <button type="button" class="book-fav-btn${book.favorite ? ' active' : ''}" data-action="favorite" title="${book.favorite ? 'Hiq nga të preferuarat' : 'Shto te të preferuarat'}" aria-label="Të preferuarat">★</button>
        <div class="book-progress-bar">
          <div class="book-progress-fill" style="width: ${progressPct}%"></div>
        </div>
      </div>
      <div class="book-body">
        <h3 class="book-title" data-action="open" title="${escapeHtml(book.title)}">${escapeHtml(book.title)}</h3>
        ${book.author ? `<p class="book-author">${escapeHtml(book.author)}</p>` : ''}
        <div class="book-meta-row">
          <span class="book-status-tag ${status}">${STATUS_LABELS[status]}</span>
          <span>Fq. ${book.lastReadPage || 1}/${book.pageCount || 1}</span>
        </div>
        ${tagsHtml}
        <div class="book-card-actions">
          <button type="button" class="btn btn-primary btn-read-open" data-action="open">Lexo</button>
          <button type="button" class="btn-card-icon" data-action="search-book" title="Kërko brenda këtij libri" aria-label="Kërko brenda këtij libri">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </button>
          <button type="button" class="btn-card-icon" data-action="edit" title="Ndrysho titullin, kategoritë ose statusin" aria-label="Ndrysho">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          </button>
          <button type="button" class="btn-card-icon delete" data-action="delete" title="Fshi librin" aria-label="Fshi">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>
      </div>
    `;

    card.querySelectorAll('[data-action="open"]').forEach((node) => {
      node.addEventListener('click', (e) => {
        if (e.target.closest('[data-action="favorite"], [data-action="save-offline"]')) return;
        openBookInReader(book);
      });
    });

    card.querySelector('[data-action="favorite"]').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBookFavorite(book);
    });

    card.querySelector('[data-action="save-offline"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadBookForOffline(book);
    });

    card.querySelector('[data-action="search-book"]').addEventListener('click', () => {
      el.searchScopeSelect.value = book.id;
      switchView('search');
      if (el.globalSearchInput.value.trim()) executeGlobalSearch();
    });

    card.tabIndex = 0;
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        handleDeleteBook(book);
      }
    });
    card.querySelector('[data-action="edit"]').addEventListener('click', () => openEditModal(book));
    card.querySelector('[data-action="delete"]').addEventListener('click', () => handleDeleteBook(book));

    frag.appendChild(card);
  }

  el.booksGrid.innerHTML = '';
  el.booksGrid.appendChild(frag);
}

async function toggleBookFavorite(book) {
  book.favorite = !book.favorite;
  book.updatedAt = Date.now();
  await storage.saveBook(book);
  renderLibrary();
  notify(
    book.favorite ? `"${book.title}" u shtua te të preferuarat ★` : `"${book.title}" u hoq nga të preferuarat.`
  );
  scheduleCatalogGitHubSync('Përditëso të preferuarat');
}

function populateSearchScopeSelect() {
  const prevValue = el.searchScopeSelect.value || 'all';
  el.searchScopeSelect.innerHTML = `<option value="all">Të gjithë librat (${state.books.length})</option>`;

  const tags = getAllUniqueTags();
  if (tags.length) {
    const tagGroup = document.createElement('optgroup');
    tagGroup.label = 'Kategori';
    for (const tag of tags) {
      const opt = document.createElement('option');
      opt.value = `tag:${tag}`;
      opt.textContent = `#${tag}`;
      tagGroup.appendChild(opt);
    }
    el.searchScopeSelect.appendChild(tagGroup);
  }

  if (state.books.length) {
    const bookGroup = document.createElement('optgroup');
    bookGroup.label = 'Libër specifik';
    for (const book of state.books) {
      const opt = document.createElement('option');
      opt.value = book.id;
      opt.textContent = book.title;
      bookGroup.appendChild(opt);
    }
    el.searchScopeSelect.appendChild(bookGroup);
  }

  const stillExists = Array.from(el.searchScopeSelect.options).some((o) => o.value === prevValue);
  el.searchScopeSelect.value = stillExists ? prevValue : 'all';
}

// ============================================================================
// Upload with Anti-Duplicate Detection & Android Web Share Target
// ============================================================================

async function checkSharedFilesFromAndroid() {
  const params = new URLSearchParams(location.search);
  if (params.get('shared') !== '1' || !('caches' in window)) return;
  history.replaceState({}, '', location.pathname);

  try {
    const cache = await caches.open(SHARED_CACHE_NAME);
    const manifestRes = await cache.match('./__shared_manifest.json');
    if (!manifestRes) return;

    const manifest = await manifestRes.json();
    const files = [];
    for (const item of manifest) {
      const fileRes = await cache.match(item.key);
      if (fileRes) {
        const blob = await fileRes.blob();
        files.push(new File([blob], item.name || 'liber.pdf', { type: 'application/pdf' }));
        await cache.delete(item.key);
      }
    }
    await cache.delete('./__shared_manifest.json');

    if (files.length) {
      notify(`U pranua skedari PDF nga Share (${files.length})!`, 'info');
      await handlePdfFilesUpload(files);
    }
  } catch (err) {
    console.error('Error reading shared PDFs:', err);
  }
}

/**
 * Show the Pre-Upload Naming Modal so the uploader can either accept the book's detected title
 * or type a custom title/author/tags before indexing & saving.
 * Returns { action: 'confirm' | 'auto-all' | 'cancel', title, author, tags }.
 */
function promptBookNameBeforeUpload(file, preview, index, total) {
  return new Promise((resolve) => {
    el.uploadNameModalHeading.textContent =
      total > 1 ? `Emërto librin (${index + 1} nga ${total})` : 'Emërto librin';
    el.uploadNameCover.innerHTML = preview.coverDataUrl
      ? `<img src="${preview.coverDataUrl}" alt="" />`
      : '';
    el.uploadNameFileName.textContent = file.name;
    el.uploadNameFileStats.textContent = `${preview.pageCount} faqe • ${formatFileSize(file.size)}`;
    el.uploadNameTitleInput.value = preview.suggestedTitle || '';
    el.uploadNameAuthorInput.value = preview.suggestedAuthor || '';
    el.uploadNameTagsInput.value = '';
    el.autoNameRemainingBtn.hidden = total <= 1;
    el.uploadNameModal.hidden = false;

    setTimeout(() => {
      el.uploadNameTitleInput.focus();
      el.uploadNameTitleInput.select();
    }, 30);

    const cleanup = () => {
      el.uploadNameForm.removeEventListener('submit', onSubmit);
      el.cancelUploadNameBtn.removeEventListener('click', onCancel);
      el.closeUploadNameBtn.removeEventListener('click', onCancel);
      el.autoNameRemainingBtn.removeEventListener('click', onAutoAll);
      el.uploadNameModal.hidden = true;
    };

    const extractPayload = () => ({
      title: el.uploadNameTitleInput.value.trim() || preview.suggestedTitle,
      author: el.uploadNameAuthorInput.value.trim(),
      tags: el.uploadNameTagsInput.value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    });

    const onSubmit = (e) => {
      e.preventDefault();
      const data = extractPayload();
      cleanup();
      resolve({ action: 'confirm', ...data });
    };

    const onAutoAll = () => {
      const data = extractPayload();
      cleanup();
      resolve({ action: 'auto-all', ...data });
    };

    const onCancel = () => {
      cleanup();
      resolve({ action: 'cancel' });
    };

    el.uploadNameForm.addEventListener('submit', onSubmit);
    el.cancelUploadNameBtn.addEventListener('click', onCancel);
    el.closeUploadNameBtn.addEventListener('click', onCancel);
    el.autoNameRemainingBtn.addEventListener('click', onAutoAll);
  });
}

async function handlePdfFilesUpload(fileList) {
  const files = Array.from(fileList || []).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
  );
  if (!files.length) {
    notify('Të lutem zgjidh skedarë në formatin PDF.', 'error');
    return;
  }

  let autoNameRest = false;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];

    try {
      // 1. Quick preview & anti-duplicate inspection
      el.uploadModalTitle.textContent =
        files.length > 1 ? `Duke përgatitur librin ${i + 1} nga ${files.length}...` : 'Duke lexuar librin...';
      el.uploadModalFile.textContent = `${file.name} (${formatFileSize(file.size)})`;
      el.uploadProgressFill.style.width = '8%';
      el.uploadProgressStage.textContent = 'Duke lexuar titullin dhe kopertinën...';
      el.uploadProgressPct.textContent = '8%';
      el.uploadModal.hidden = false;

      const preview = await inspectPdfForNaming(file);

      // Anti-Duplicate check (SHA-256 hash or identical name + size)
      const duplicate = state.books.find(
        (b) =>
          (b.fileHash && b.fileHash === preview.fileHash) ||
          (b.fileName === file.name && b.fileSize === file.size)
      );
      if (duplicate) {
        el.uploadModal.hidden = true;
        const proceed = window.confirm(
          `Ky libër ekziston tashmë në bibliotekë ("${duplicate.title}").\n\nA dëshiron ta ngarkosh prapë si kopje?`
        );
        if (!proceed) continue;
      }

      // 2. Ask uploader to confirm or type the book's name before indexing & saving
      let chosenTitle = preview.suggestedTitle;
      let chosenAuthor = preview.suggestedAuthor;
      let chosenTags = [];

      if (!autoNameRest) {
        el.uploadModal.hidden = true;
        const decision = await promptBookNameBeforeUpload(file, preview, i, files.length);
        if (decision.action === 'cancel') {
          continue;
        }
        if (decision.action === 'auto-all') {
          autoNameRest = true;
        }
        chosenTitle = decision.title;
        chosenAuthor = decision.author;
        chosenTags = decision.tags;
      }

      // 3. Full page-by-page indexing & saving
      el.uploadModalTitle.textContent =
        files.length > 1 ? `Duke ngarkuar librin ${i + 1} nga ${files.length}...` : 'Duke ngarkuar librin...';
      el.uploadModalFile.textContent = `${chosenTitle} (${formatFileSize(file.size)})`;
      el.uploadModal.hidden = false;

      const { book, pages, arrayBuffer } = await processPdfFile(
        file,
        (prog) => {
          el.uploadProgressFill.style.width = `${prog.percent}%`;
          el.uploadProgressStage.textContent = prog.stage;
          el.uploadProgressPct.textContent = `${prog.percent}%`;
        },
        {
          arrayBuffer: preview.arrayBuffer,
          fileHash: preview.fileHash,
          coverDataUrl: preview.coverDataUrl,
          title: chosenTitle,
          author: chosenAuthor,
          tags: chosenTags,
        }
      );

      await storage.saveBook(book);
      await storage.saveBookText(book.id, pages);
      await storage.savePdfData(book.id, arrayBuffer);

      state.books.unshift(book);
      state.textsById.set(book.id, pages);
      state.cachedPdfIds.add(book.id);

      if (!book.hasText) {
        notify(
          `"${book.title}" duket skanim foto — hape dhe kliko butonin OCR për ta bërë të kërkueshëm!`,
          'info'
        );
      }

      if (githubDb.isConfigured() && state.settings.github.autoSync) {
        try {
          el.uploadProgressFill.style.width = '92%';
          el.uploadProgressPct.textContent = '92%';
          const syncedBook = await githubDb.uploadBook(
            book,
            pages,
            arrayBuffer,
            state.books,
            (msg) => {
              el.uploadProgressStage.textContent = msg;
            }
          );
          await storage.saveBook(syncedBook);
          const idx = state.books.findIndex((b) => b.id === syncedBook.id);
          if (idx !== -1) state.books[idx] = syncedBook;
          el.uploadProgressFill.style.width = '100%';
          el.uploadProgressPct.textContent = '100%';
          notify(`"${book.title}" u ngarkua dhe u sinkronizua!`, 'success');
        } catch (ghErr) {
          console.error('Cloud upload failed:', ghErr);
          notify(
            `"${book.title}" u ruajt lokalisht (sinkronizimi dështoi: ${ghErr.message})`,
            'error'
          );
        }
      } else {
        notify(`"${book.title}" u shtua dhe u indeksua (${book.pageCount} faqe)!`, 'success');
      }
    } catch (err) {
      console.error('PDF processing error:', err);
      notify(`Gabim gjatë leximit të "${file.name}": ${err.message}`, 'error');
    }
  }

  el.uploadModal.hidden = true;
  el.pdfFileInput.value = '';
  await refreshOfflineSummary();
  renderLibrary();
  populateSearchScopeSelect();
  if (el.globalSearchInput.value.trim()) executeGlobalSearch();
}

// ============================================================================
// Edit & Delete Book
// ============================================================================

function openEditModal(book) {
  el.editBookId.value = book.id;
  el.editBookTitle.value = book.title || '';
  el.editBookAuthor.value = book.author || '';
  el.editBookTags.value = (book.tags || []).join(', ');
  el.editBookStatus.value = getEffectiveStatus(book);
  el.editBookFavorite.checked = Boolean(book.favorite);
  el.editBookModal.hidden = false;
  el.editBookTitle.focus();
}

async function handleSaveBookEdit(e) {
  e.preventDefault();
  const id = el.editBookId.value;
  const book = state.books.find((b) => b.id === id);
  if (!book) return;

  book.title = el.editBookTitle.value.trim() || book.title;
  book.author = el.editBookAuthor.value.trim();
  book.tags = el.editBookTags.value
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  book.status = el.editBookStatus.value;
  book.favorite = el.editBookFavorite.checked;
  book.updatedAt = Date.now();

  await storage.saveBook(book);
  el.editBookModal.hidden = true;
  reader?.refreshBookMetadata(book);
  renderLibrary();
  populateSearchScopeSelect();
  flashcardsManager?.renderGlobalView();
  notify('Emri dhe të dhënat e librit u përditësuan!', 'success');

  if (githubDb.isConfigured() && book.syncedToGithub && state.settings.github.autoSync) {
    scheduleCatalogGitHubSync(`Përditëso: ${book.title}`);
  }
}

async function handleDeleteBook(book) {
  const scopeText = githubDb.isConfigured()
    ? 'nga kjo pajisje dhe nga GitHub'
    : 'nga kjo pajisje';
  if (!window.confirm(`A je i sigurt që dëshiron ta fshish "${book.title}" ${scopeText}?`)) return;

  // Record deletion tombstone immediately so in-flight syncs or other devices never resurrect this book!
  storage.markBookDeleted(book);
  await storage.deleteBookLocal(book.id);
  state.books = state.books.filter((b) => b.id !== book.id);
  state.textsById.delete(book.id);
  state.noteUndo = state.noteUndo.filter((u) => u.bookId !== book.id);
  if (reader?.book?.id === book.id && !document.getElementById('readerOverlay')?.hidden) {
    reader.close();
  }
  await refreshOfflineSummary();
  renderLibrary();
  populateSearchScopeSelect();
  updateFlashcardBadge();
  if (state.currentView === 'notes') renderGlobalNotesView();
  if (state.currentView === 'flashcards') flashcardsManager?.renderGlobalView();
  if (el.globalSearchInput?.value.trim()) executeGlobalSearch();

  if (githubDb.isConfigured()) {
    try {
      setSyncStatusVisual('syncing', `Duke fshirë "${book.title}" nga GitHub...`);
      const res = await githubDb.deleteBook(book, state.books, storage.getDeletedBooks());
      if (res?.deletedBooks) storage.mergeDeletedBooks(res.deletedBooks);
      setSyncStatusVisual('connected', `Lidhur: ${githubDb.owner}/${githubDb.repo}`);
      notify(`"${book.title}" u fshi edhe nga GitHub.`, 'success');
    } catch (err) {
      setSyncStatusVisual('error', `Fshirja në GitHub në pritje: ${err.message}`);
      scheduleCatalogGitHubSync(`Fshi librin: ${book.title}`, state.syncRetryDelay || 5000, {
        forceSync: true,
      });
      notify(`U fshi lokalisht; fshirja në GitHub do të kryhet sapo të ketë lidhje: ${err.message}`, 'error');
    }
  } else {
    notify(`"${book.title}" u fshi.`, 'info');
  }
}

// ============================================================================
// Global, Category & Specific-Book Smart Search
// ============================================================================

let globalSearchDebounce = null;

function executeGlobalSearch() {
  const query = el.globalSearchInput.value.trim();
  el.clearGlobalSearchBtn.hidden = !query;
  state.expandedSearchBooks.clear();

  if (!query) {
    el.globalSearchSummary.hidden = true;
    el.globalSearchResults.innerHTML = '';
    return;
  }

  if (!state.books.length) {
    el.globalSearchSummary.hidden = true;
    el.globalSearchResults.innerHTML = `
      <div class="search-placeholder">
        <h3>Biblioteka është bosh</h3>
        <p>Ngarko fillimisht një ose më shumë libra PDF për të kërkuar brenda tyre.</p>
      </div>
    `;
    return;
  }

  const result = searchAllBooks(state.books, state.textsById, query, {
    bookId: el.searchScopeSelect.value,
    diacriticInsensitive: el.diacriticToggle.checked,
    fuzzy: el.fuzzyToggle.checked,
  });

  renderGlobalSearchResults(result);
}

function renderGlobalSearchResults(result) {
  el.globalSearchSummary.hidden = false;

  if (result.totalMatches === 0) {
    el.globalSearchSummary.textContent = `0 rezultate për "${result.query}"`;
    el.globalSearchResults.innerHTML = `
      <div class="search-placeholder">
        <h3>Nuk u gjet asnjë rezultat</h3>
        <p>Provo një fjalë tjetër, ose sigurohu që "Injorimi i ë / ç" dhe "Tolerancë gabimesh" janë aktive.</p>
      </div>
    `;
    return;
  }

  const bookWord = result.matchedBooksCount === 1 ? 'libër' : 'libra';
  const matchPhrase =
    result.totalMatches === 1
      ? 'U gjet <strong>1</strong> rezultat'
      : `U gjetën <strong>${result.totalMatches}</strong> rezultate`;
  const fuzzyNote = result.hasFuzzyMatches ? ' <span class="fuzzy-tag">përfshirë afërsi</span>' : '';

  el.globalSearchSummary.innerHTML = `
    <span>${matchPhrase} në <strong>${result.matchedBooksCount}</strong> ${bookWord} për "<strong>${escapeHtml(result.query)}</strong>"${fuzzyNote}</span>
  `;

  const frag = document.createDocumentFragment();
  const INITIAL_SHOW = 6;

  for (const group of result.groups) {
    const card = document.createElement('section');
    card.className = 'search-group-card';

    const thumbHtml = group.book.coverDataUrl
      ? `<img class="search-group-thumb" src="${group.book.coverDataUrl}" alt="" />`
      : `<div class="search-group-thumb"></div>`;

    card.innerHTML = `
      <div class="search-group-header">
        ${thumbHtml}
        <div class="search-group-info">
          <h3 class="search-group-title">${escapeHtml(group.book.title)}</h3>
          <div class="search-group-meta">${group.book.author ? escapeHtml(group.book.author) + ' • ' : ''}${group.book.pageCount} faqe</div>
        </div>
        <span class="search-match-count-pill">${group.totalCount} ${group.totalCount === 1 ? 'rezultat' : 'rezultate'}</span>
      </div>
      <div class="search-match-list"></div>
    `;

    const listEl = card.querySelector('.search-match-list');
    const isExpanded = state.expandedSearchBooks.has(group.book.id);
    const visibleMatches = isExpanded ? group.matches : group.matches.slice(0, INITIAL_SHOW);

    const appendMatchRows = (matchesSubset) => {
      for (const m of matchesSubset) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'search-match-item';
        const tagBadge = m.fuzzy
          ? '<span class="fuzzy-tag">afërsi</span>'
          : m.andMatch
          ? '<span class="fuzzy-tag">të gjitha fjalët</span>'
          : '';
        row.innerHTML = `
          <span class="match-page-tag">Faqja ${m.page}</span>
          <span class="match-snippet">${m.snippetHtml}${tagBadge}</span>
        `;
        row.addEventListener('click', () => {
          openBookInReader(group.book, {
            page: m.page,
            query: result.query,
            pageMatchIdx: m.pageMatchIdx,
          });
        });
        listEl.appendChild(row);
      }
    };

    appendMatchRows(visibleMatches);

    if (!isExpanded && group.matches.length > INITIAL_SHOW) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'search-group-more';
      moreBtn.textContent = `Shfaq edhe ${group.matches.length - INITIAL_SHOW} rezultate të tjera në këtë libër`;
      moreBtn.addEventListener('click', () => {
        state.expandedSearchBooks.add(group.book.id);
        appendMatchRows(group.matches.slice(INITIAL_SHOW));
        moreBtn.remove();
      });
      card.appendChild(moreBtn);
    }

    frag.appendChild(card);
  }

  el.globalSearchResults.innerHTML = '';
  el.globalSearchResults.appendChild(frag);
}

function toggleGlobalVoiceSearch() {
  if (state.globalVoiceRec) {
    state.globalVoiceRec.stop();
    state.globalVoiceRec = null;
    return;
  }
  state.globalVoiceRec = startVoiceSearch({
    lang: 'sq-AL',
    onStart: () => el.globalVoiceSearchBtn.classList.add('listening'),
    onEnd: () => {
      el.globalVoiceSearchBtn.classList.remove('listening');
      state.globalVoiceRec = null;
    },
    onError: (msg) => notify(msg, 'error'),
    onResult: (transcript, isFinal) => {
      el.globalSearchInput.value = transcript;
      if (isFinal) executeGlobalSearch(true);
    },
  });
}

// ============================================================================
// Reader, QR Sync & GitHub Sync
// ============================================================================

async function openBookInReader(book, options = {}) {
  return await reader.open(book, options);
}

function notesSyncMessage() {
  const pending = state.books.some((book) => book.notesSyncPending);
  if (!githubDb.isConfigured()) return 'Ruajtur në këtë pajisje';
  if (state.isSyncing) return 'Ruajtur · duke sinkronizuar…';
  if (pending && !state.settings.github.autoSync) return 'Ruajtur këtu · sinkronizimi automatik është i ndalur';
  if (pending && !navigator.onLine) return 'Ruajtur këtu · sinkronizohet kur të kthehet interneti';
  if (pending) return 'Ruajtur këtu · në pritje të sinkronizimit';
  if (!state.lastSuccessfulSync) return 'Ruajtur këtu · lidhja ende nuk është kontrolluar';
  return 'Ruajtur dhe sinkronizuar';
}

function updateNotesSyncStatus() {
  document.querySelectorAll('[data-notes-sync-status]').forEach((node) => {
    node.textContent = notesSyncMessage();
    node.dataset.syncState = state.isSyncing ? 'syncing' : state.books.some((book) => book.notesSyncPending) && githubDb.isConfigured() ? 'pending' : 'saved';
  });
}

async function saveBookHighlights(bookId, highlights) {
  const book = state.books.find((item) => item.id === bookId);
  const saved = await storage.saveBookHighlights(bookId, highlights, (book?.highlights || []).map((note) => note.id));
  return applySavedHighlights(bookId, saved);
}

function applySavedHighlights(bookId, saved, { forceSync = false } = {}) {
  const book = state.books.find((item) => item.id === bookId);
  if (book) {
    Object.assign(book, saved);
    if (!saved.notesRepairBackup) delete book.notesRepairBackup;
  }
  if (reader?.book?.id === bookId) refreshReaderNotes(book || saved);
  updateFlashcardBadge();
  if (state.currentView === 'notes') renderGlobalNotesView();
  scheduleCatalogGitHubSync(
    forceSync ? 'Fshi shënimin në GitHub' : 'Përditëso shënimet dhe nënvizimet',
    forceSync ? 150 : 800,
    { forceSync }
  );
  return saved;
}

function refreshReaderNotes(book) {
  reader.refreshBookMetadata(book);
  reader._notesPreviewDirtyPdf = true;
  reader.renderNotesDrawer();
  if (reader.mode === 'text') reader.renderTextMode();
  else reader.drawPdfHighlights();
  if (reader.el.notesPreviewModal && !reader.el.notesPreviewModal.hidden) {
    reader.renderNotesPreviewList();
    if (!reader.el.notesPreviewPdfStage.hidden) reader.renderNotesPreviewPdf();
  }
  renderNoteUndoActions();
}

function renderNoteUndoActions() {
  document.querySelectorAll('.note-undo-slot').forEach((slot) => {
    slot.replaceChildren();
    for (const item of state.noteUndo) {
      const row = document.createElement('div');
      row.className = 'note-undo-message';
      const text = document.createElement('span');
      text.textContent = `Shënimi u fshi · ${item.title}`;
      row.appendChild(text);
      const undo = document.createElement('button');
      undo.type = 'button'; undo.textContent = 'Zhbëj';
      undo.className = 'btn btn-secondary btn-sm';
      undo.dataset.noteUndo = item.id;
      undo.disabled = Boolean(item.busy);
      undo.addEventListener('click', async () => {
        if (item.busy) return;
        item.busy = true;
        renderNoteUndoActions();
        try {
          applySavedHighlights(item.bookId, await storage.restoreBookHighlights(item.bookId, item.removed));
          state.noteUndo = state.noteUndo.filter((entry) => entry !== item);
        } catch (err) {
          item.title = `Rikthimi dështoi: ${err.message}`;
        } finally {
          item.busy = false;
          renderNoteUndoActions();
        }
      });
      row.appendChild(undo);
      const close = document.createElement('button');
      close.type = 'button'; close.className = 'btn btn-ghost btn-sm';
      close.textContent = '×'; close.setAttribute('aria-label', 'Mbyll mundësinë e rikthimit');
      close.addEventListener('click', () => {
        state.noteUndo = state.noteUndo.filter((entry) => entry !== item);
        renderNoteUndoActions();
      });
      row.appendChild(close); slot.appendChild(row);
    }
  });
}

async function deleteBookHighlights(bookId, ids) {
  const { book, removed } = await storage.removeBookHighlights(bookId, ids);
  applySavedHighlights(bookId, book, { forceSync: removed.length > 0 });
  if (!removed.length) return;
  state.noteUndo.push({ id: `${Date.now()}-${Math.random()}`, bookId, title: book.title, removed });
  renderNoteUndoActions();
}

function scheduleCatalogGitHubSync(
  message = 'Përditëso katalogun Libroteka',
  delay = 800,
  { forceSync = false } = {}
) {
  updateNotesSyncStatus();
  if (!githubDb.isConfigured() || (!state.settings.github.autoSync && !forceSync)) return;
  clearTimeout(state.progressSyncTimer);
  state.progressSyncTimer = setTimeout(() => syncWithGitHub({ silent: true }), delay);
}

async function getPdfBufferForBook(book, onStatus = () => {}) {
  let buf = await storage.getPdfData(book.id);
  if (buf) return buf;
  if (githubDb.isConfigured() && book.syncedToGithub) {
    onStatus('Duke shkarkuar PDF (ruhet offline pas shkarkimit)...');
    buf = await githubDb.fetchBookPdf(book);
    await storage.savePdfData(book.id, buf);
    await refreshOfflineSummary();
    return buf;
  }
  return null;
}

async function getPagesForBook(book) {
  let pages = state.textsById.get(book.id);
  if (!pages) {
    const rec = await storage.getBookText(book.id);
    pages = rec?.pages || null;
  }
  if (!pages && githubDb.isConfigured() && book.syncedToGithub) {
    pages = await githubDb.fetchBookText(book);
    if (pages) {
      await storage.saveBookText(book.id, pages);
      state.textsById.set(book.id, pages);
    }
  }
  return pages || [];
}

function populateSettingsForm() {
  const gh = state.settings.github;
  el.ghOwner.value = gh.owner || '';
  el.ghRepo.value = gh.repo || '';
  el.ghBranch.value = gh.branch || 'main';
  el.ghToken.value = gh.token || '';
  el.ghAutoSync.checked = gh.autoSync !== false;

  if (githubDb.isConfigured()) {
    setSyncStatusVisual('connected', `Konfiguruar: ${gh.owner}/${gh.repo} (${gh.branch})`);
  } else {
    setSyncStatusVisual('disconnected', 'Nuk është lidhur');
  }
}

function setSyncLog(msg) {
  el.syncLogBox.hidden = false;
  el.syncLogBox.textContent = msg;
}

async function applyImportedGithubConfig(ghConfig) {
  state.lastSuccessfulSync = 0;
  state.settings.github = ghConfig;
  storage.saveSettings(state.settings);
  githubDb = new GitHubDatabase(ghConfig);
  populateSettingsForm();
  const ok = await syncWithGitHub({ silent: false });
  if (ok) switchView('library');
}

async function syncWithGitHub({ silent = false } = {}) {
  if (!githubDb.isConfigured()) {
    if (!silent) {
      switchView('settings');
      notify('Konfiguro fillimisht të dhënat e GitHub repository-t.', 'info');
    }
    return false;
  }
  if (state.isSyncing) { state.syncAgain = true; return false; }

  clearTimeout(state.progressSyncTimer);
  state.isSyncing = true;
  updateNotesSyncStatus();
  setSyncStatusVisual('syncing', 'Duke sinkronizuar me GitHub...');

  try {
    const repoInfo = await githubDb.testConnection();
    if (!silent) setSyncLog(`U lidh me ${repoInfo.fullName}. Duke sinkronizuar katalogun...`);

    const remote = await githubDb.fetchIndex();
    storage.mergeDeletedBooks(remote.deletedBooks);
    const initialDeletedTs = storage.getDeletedBooksTimestamps();

    // Remove any local books that were deleted on GitHub / another device
    for (const lBook of [...state.books]) {
      if (isBookDeleted(lBook, initialDeletedTs)) {
        await storage.deleteBookLocal(lBook.id);
        state.books = state.books.filter((b) => b.id !== lBook.id);
        state.textsById.delete(lBook.id);
        if (reader?.book?.id === lBook.id && !document.getElementById('readerOverlay')?.hidden) {
          reader.close();
        }
      }
    }

    const remoteMap = new Map(
      remote.books.filter((b) => !isBookDeleted(b, initialDeletedTs)).map((b) => [b.id, b])
    );
    const localMap = new Map(
      state.books.filter((b) => !isBookDeleted(b, initialDeletedTs)).map((b) => [b.id, b])
    );

    let downloadedTexts = 0;
    let uploadedBooks = 0;

    for (const rBook of remote.books) {
      if (isBookDeleted(rBook, storage.getDeletedBooksTimestamps())) continue;
      const merged = await storage.mergeRemoteBook({ ...rBook, syncedToGithub: true });
      if (isBookDeleted(merged, storage.getDeletedBooksTimestamps())) {
        await storage.deleteBookLocal(merged.id);
        continue;
      }
      localMap.set(merged.id, merged);
      const current = state.books.find((book) => book.id === merged.id);
      if (current) Object.assign(current, merged);
      if (reader?.book?.id === merged.id) reader.refreshBookMetadata(current || merged);

      if (!state.textsById.has(merged.id)) {
        if (!silent) setSyncLog(`Duke shkarkuar indeksin për "${merged.title}"...`);
        const pages = await githubDb.fetchBookText(merged);
        if (pages) {
          await storage.saveBookText(merged.id, pages);
          state.textsById.set(merged.id, pages);
          downloadedTexts++;
        }
      }
    }

    const unsyncedLocal = Array.from(localMap.values()).filter(
      (b) => !b.syncedToGithub && !remoteMap.has(b.id) && !isBookDeleted(b, storage.getDeletedBooksTimestamps())
    );
    for (const lBook of unsyncedLocal) {
      if (isBookDeleted(lBook, storage.getDeletedBooksTimestamps())) continue;
      const pdfBuf = await storage.getPdfData(lBook.id);
      const textPages = state.textsById.get(lBook.id) || [];
      if (!pdfBuf) continue;

      if (!silent) setSyncLog(`Duke ngarkuar "${lBook.title}" në GitHub...`);
      const synced = await githubDb.uploadBook(
        lBook,
        textPages,
        pdfBuf,
        Array.from(localMap.values()).filter((b) => !isBookDeleted(b, storage.getDeletedBooksTimestamps()))
      );
      await storage.mergeRemoteBook(synced);
      localMap.set(synced.id, synced);
      uploadedBooks++;
    }

    // Always send local catalog changes (and sweep any offline-deleted books on GitHub!).
    const liveDeletedTs = storage.getDeletedBooksTimestamps();
    const rawSnapshot = await storage.getAllBooks();
    const snapshot = [];
    for (const book of rawSnapshot) {
      if (isBookDeleted(book, liveDeletedTs)) {
        await storage.deleteBookLocal(book.id);
      } else {
        snapshot.push(book);
      }
    }
    const acknowledged = new Map(snapshot.map((book) => [book.id, book.notesSyncPending]));
    const committed = await githubDb.saveIndexCatalog(
      snapshot,
      'Përditëso katalogun Libroteka',
      storage.getDeletedBooks()
    );
    if (committed?.deletedBooks) storage.mergeDeletedBooks(committed.deletedBooks);
    for (const book of committed) {
      if (isBookDeleted(book, storage.getDeletedBooksTimestamps())) continue;
      await storage.mergeRemoteBook(book, acknowledged.get(book.id));
    }
    await loadLocalLibrary();
    state.syncRetryDelay = 15000;
    state.lastSuccessfulSync = Date.now();

    const summary =
      `Sinkronizimi përfundoi: ${state.books.length} libra` +
      (downloadedTexts ? `, ${downloadedTexts} indekse të reja` : '') +
      (uploadedBooks ? `, ${uploadedBooks} libra të ngarkuar` : '') +
      '.';

    setSyncStatusVisual('connected', `Lidhur: ${repoInfo.fullName}`);
    if (!silent) {
      setSyncLog(summary);
      notify(summary, 'success');
    }
    return true;
  } catch (err) {
    console.error('Cloud sync error:', err);
    setSyncStatusVisual('error', `Gabim lidhjeje: ${err.message}`);
    if (state.settings.github.autoSync) {
      scheduleCatalogGitHubSync('Riprovo sinkronizimin', state.syncRetryDelay);
      state.syncRetryDelay = Math.min(state.syncRetryDelay * 2, 60000);
    }
    if (!silent) {
      setSyncLog(`Gabim: ${err.message}`);
      notify(`Sinkronizimi dështoi: ${err.message}`, 'error');
    }
    return false;
  } finally {
    state.isSyncing = false;
    updateNotesSyncStatus();
    if (state.syncAgain) {
      state.syncAgain = false;
      scheduleCatalogGitHubSync();
    }
  }
}

// ============================================================================
// Event Wiring & Bootstrap
// ============================================================================

function bindAppEvents() {
  document.getElementById('appVersionLabel').textContent = `Libroteka ${APP_VERSION}`;
  const syncVisibleViewport = () => {
    const viewport = window.visualViewport;
    document.documentElement.style.setProperty('--visible-height', `${viewport?.height || window.innerHeight}px`);
    document.documentElement.style.setProperty('--visible-top', `${viewport?.offsetTop || 0}px`);
  };
  syncVisibleViewport();
  window.visualViewport?.addEventListener('resize', syncVisibleViewport);
  window.visualViewport?.addEventListener('scroll', syncVisibleViewport);
  window.addEventListener('resize', syncVisibleViewport);
  window.addEventListener('online', () => scheduleCatalogGitHubSync());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' || state.books.some((book) => book.notesSyncPending)) {
      scheduleCatalogGitHubSync('Sinkronizo shënimet', 0);
    }
  });
  el.navItems.forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  el.quickGlobalSearchBtn.addEventListener('click', () => switchView('search'));
  el.bannerConnectGithubBtn?.addEventListener('click', () => switchView('settings'));
  el.emptyConnectGithubBtn?.addEventListener('click', () => switchView('settings'));

  el.shelfPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      state.activeShelf = pill.dataset.shelf;
      el.shelfPills.forEach((p) => p.classList.toggle('active', p === pill));
      renderLibrary();
    });
  });

  el.themeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = state.settings.theme === 'dark' ? 'light' : 'dark';
      state.settings.theme = next;
      storage.saveSettings(state.settings);
      applyTheme(next);
    });
  });

  el.uploadButtons.forEach((btn) => btn.addEventListener('click', () => el.pdfFileInput.click()));
  el.pdfFileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) handlePdfFilesUpload(e.target.files);
  });

  // Global Drag & Drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    el.globalDropOverlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.globalDropOverlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.globalDropOverlay.hidden = true;
    if (e.dataTransfer?.files?.length) handlePdfFilesUpload(e.dataTransfer.files);
  });

  el.libraryFilterInput.addEventListener('input', (e) => {
    state.filterText = e.target.value;
    renderLibrary();
  });

  // Search events
  if (el.globalVoiceSearchBtn && isVoiceSearchSupported()) {
    el.globalVoiceSearchBtn.hidden = false;
    el.globalVoiceSearchBtn.addEventListener('click', toggleGlobalVoiceSearch);
  }
  el.globalSearchInput.addEventListener('input', () => {
    clearTimeout(globalSearchDebounce);
    globalSearchDebounce = setTimeout(() => executeGlobalSearch(false), 180);
  });
  el.globalSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      executeGlobalSearch(true);
    }
  });
  el.runGlobalSearchBtn.addEventListener('click', () => executeGlobalSearch(true));
  el.clearGlobalSearchBtn.addEventListener('click', () => {
    el.globalSearchInput.value = '';
    executeGlobalSearch(false);
    el.globalSearchInput.focus();
  });
  el.searchScopeSelect.addEventListener('change', () => {
    if (el.globalSearchInput.value.trim()) executeGlobalSearch(false);
  });
  el.diacriticToggle.addEventListener('change', () => {
    state.settings.diacriticInsensitive = el.diacriticToggle.checked;
    storage.saveSettings(state.settings);
    if (el.globalSearchInput.value.trim()) executeGlobalSearch(false);
  });
  el.fuzzyToggle.addEventListener('change', () => {
    state.settings.fuzzySearch = el.fuzzyToggle.checked;
    storage.saveSettings(state.settings);
    if (el.globalSearchInput.value.trim()) executeGlobalSearch(false);
  });

  // GitHub Form & QR Sync
  el.toggleTokenVisBtn.addEventListener('click', () => {
    const isPass = el.ghToken.type === 'password';
    el.ghToken.type = isPass ? 'text' : 'password';
    el.toggleTokenVisBtn.textContent = isPass ? 'Fshih' : 'Shfaq';
  });

  el.githubSettingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await applyImportedGithubConfig({
      owner: el.ghOwner.value.trim(),
      repo: el.ghRepo.value.trim(),
      branch: el.ghBranch.value.trim() || 'main',
      token: el.ghToken.value.trim(),
      autoSync: el.ghAutoSync.checked,
    });
  });

  // 1-Click Publish App to GitHub & Trigger Cloud Android APK Build directly from Browser
  el.buildAndroidApkBtn?.addEventListener('click', async () => {
    const gh = {
      owner: el.ghOwner.value.trim(),
      repo: el.ghRepo.value.trim(),
      branch: el.ghBranch.value.trim() || 'main',
      token: el.ghToken.value.trim(),
      autoSync: el.ghAutoSync.checked,
    };
    if (!gh.owner || !gh.repo || !gh.token) {
      notify('Plotëso GitHub Username, Repository dhe Token (me lejet repo + workflow).', 'error');
      return;
    }

    state.settings.github = gh;
    storage.saveSettings(state.settings);
    githubDb = new GitHubDatabase(gh);

    el.buildAndroidApkBtn.disabled = true;
    el.apkBuildResultBox.hidden = false;
    el.apkBuildResultBox.textContent = 'Duke nisur publikimin e Libroteka në GitHub...';

    try {
      const links = await githubDb.publishAppAndBuildApk((msg) => {
        el.apkBuildResultBox.textContent = msg;
      });
      el.apkBuildResultBox.innerHTML = `
        <strong>Sukses! Aplikacioni u publikua në real-time (GitHub Pages) dhe GitHub Actions po ndërton <code>Libroteka.apk</code>:</strong><br>
        • <a href="${links.publicWebUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;">Hap Libroteka Live (Real-Time Web & Telefon) &rarr;</a><br>
        • <a href="${links.actionsUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;">Shiko progresin e APK (GitHub Actions) &rarr;</a><br>
        • <a href="${links.apkReleaseUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;">Shkarko Libroteka.apk për Android (Releases) &rarr;</a>
      `;
      notify('Aplikacioni u publikua në GitHub! Ndërtimi i Libroteka.apk filloi!', 'success');
      await syncWithGitHub({ silent: true });
    } catch (err) {
      console.error('APK publish error:', err);
      el.apkBuildResultBox.textContent = `Gabim: ${err.message}`;
      notify(`Publikimi dështoi: ${err.message}`, 'error');
    } finally {
      el.buildAndroidApkBtn.disabled = false;
    }
  });

  el.showQrSyncBtn.addEventListener('click', async () => {
    const gh = {
      owner: el.ghOwner.value.trim(),
      repo: el.ghRepo.value.trim(),
      branch: el.ghBranch.value.trim() || 'main',
      token: el.ghToken.value.trim(),
    };
    if (!gh.owner || !gh.repo || !gh.token) {
      notify('Plotëso fillimisht Owner, Repository dhe Token për të gjeneruar QR.', 'error');
      return;
    }
    el.qrImportBox.hidden = true;
    const { url, code } = buildAndroidSyncUrl(gh);
    el.qrSyncCodeOutput.value = code;
    el.qrDisplayBox.hidden = false;
    try {
      await renderQrToCanvas(el.qrSyncCanvas, url);
    } catch (err) {
      notify(`QR gabim: ${err.message}`, 'error');
    }
  });

  el.copyQrCodeBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el.qrSyncCodeOutput.value);
      notify('Kodi i sinkronizimit u kopjua!', 'success');
    } catch {
      el.qrSyncCodeOutput.select();
      document.execCommand('copy');
      notify('Kodi u kopjua!', 'success');
    }
  });

  el.toggleImportCodeBtn.addEventListener('click', () => {
    el.qrDisplayBox.hidden = true;
    el.qrImportBox.hidden = !el.qrImportBox.hidden;
    if (!el.qrImportBox.hidden) el.qrSyncCodeInput.focus();
  });

  el.applyQrCodeBtn.addEventListener('click', async () => {
    const decoded = decodeGithubConfigCode(el.qrSyncCodeInput.value);
    if (!decoded) {
      notify('Kodi nuk është i vlefshëm.', 'error');
      return;
    }
    el.qrImportBox.hidden = true;
    el.qrSyncCodeInput.value = '';
    await applyImportedGithubConfig(decoded);
  });

  // Discreet Settings Reopen (#settings, Ctrl+Shift+G, 3x tap brand)
  const openSettingsDiscreetly = () => switchView('settings');
  window.addEventListener('hashchange', () => {
    if (location.hash === '#settings') openSettingsDiscreetly();
  });
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      openSettingsDiscreetly();
    }
  });
  let brandTapCount = 0;
  let brandTapTimer = null;
  document.querySelectorAll('.brand, .brand-compact').forEach((brandEl) => {
    brandEl.addEventListener('click', () => {
      brandTapCount++;
      clearTimeout(brandTapTimer);
      if (brandTapCount >= 3) {
        brandTapCount = 0;
        openSettingsDiscreetly();
      } else {
        brandTapTimer = setTimeout(() => (brandTapCount = 0), 700);
      }
    });
  });

  el.disconnectGithubBtn.addEventListener('click', () => {
    state.settings.github = { owner: '', repo: '', branch: 'main', token: '', autoSync: true };
    storage.saveSettings(state.settings);
    githubDb = new GitHubDatabase(state.settings.github);
    populateSettingsForm();
    el.syncLogBox.hidden = true;
    el.qrDisplayBox.hidden = true;
    notify('Lidhja me GitHub u shkëput. Librat lokalë mbetën në pajisje.', 'info');
  });

  el.syncButtons.forEach((btn) => btn.addEventListener('click', () => syncWithGitHub({ silent: false })));
  el.downloadAllOfflineBtn.addEventListener('click', downloadAllBooksOffline);

  el.clearCacheBtn.addEventListener('click', async () => {
    if (!githubDb.isConfigured()) {
      const ok = window.confirm(
        "Nuk je i lidhur me GitHub! Nëse pastron cache-in e PDF-ve, nuk do të mund t'i hapësh përsëri librat derisa t'i ngarkosh sërish. Vazhdo?"
      );
      if (!ok) return;
    }
    await storage.clearPdfCache();
    await refreshOfflineSummary();
    renderLibrary();
    notify('Cache-i lokal i PDF-ve u pastrua me sukses.', 'success');
  });

  // Edit Book Modal
  el.editBookForm.addEventListener('submit', handleSaveBookEdit);
  el.closeEditModalBtn.addEventListener('click', () => (el.editBookModal.hidden = true));
  el.cancelEditBookBtn.addEventListener('click', () => (el.editBookModal.hidden = true));
  el.editBookModal.addEventListener('click', (e) => {
    if (e.target === el.editBookModal) el.editBookModal.hidden = true;
  });
}

async function init() {
  applyTheme(state.settings.theme || 'light');
  el.diacriticToggle.checked = state.settings.diacriticInsensitive !== false;
  el.fuzzyToggle.checked = state.settings.fuzzySearch !== false;

  quoteCardStudio = new QuoteCardStudio(notify);

  flashcardsManager = new FlashcardsManager({
    getBooks: () => state.books,
    onSaveBookFlashcards: async (bookId, nextCards) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book) return;
      const wasDeleted = (nextCards?.length || 0) < (book.flashcards?.length || 0);
      book.flashcards = nextCards;
      const now = Date.now();
      book.updatedAt = now;
      book.flashcardsUpdatedAt = now;
      await storage.saveBook(book);
      updateFlashcardBadge();
      if (reader && reader.book?.id === bookId) {
        reader.book.flashcards = nextCards;
        reader.renderFlashcardsDrawer();
      }
      scheduleCatalogGitHubSync(
        wasDeleted ? 'Fshi kartelën në GitHub' : 'Përditëso kartelat e studimit',
        wasDeleted ? 150 : 800,
        { forceSync: wasDeleted }
      );
    },
    onJumpToBookPage: (bookId, page) => {
      const book = state.books.find((b) => b.id === bookId);
      if (book) openBookInReader(book, { page });
    },
    notify,
  });

  splitReader = new SplitComparisonReader({
    getBooks: () => state.books,
    getPdfBuffer: getPdfBufferForBook,
    getBookPages: getPagesForBook,
    notify,
  });

  reader = new BookReader({
    getSettings: () => state.settings,
    saveSettings: (next) => {
      state.settings = next;
      storage.saveSettings(next);
    },
    getBooks: () => state.books,
    getBookPages: getPagesForBook,
    getPdfBuffer: getPdfBufferForBook,
    onBookOpened: (bookId) => {
      readingStats.recordBookOpened(bookId);
      renderContinueReadingHero();
    },
    onEditBook: (book) => {
      openEditModal(book);
    },
    onProgressChange: async (bookId, page) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book || book.lastReadPage === page) return;
      book.lastReadPage = page;
      readingStats.recordPageRead(bookId);
      if (book.pageCount > 1 && page >= book.pageCount) book.status = 'finished';
      else if (page > 1 && getEffectiveStatus(book) === 'to-read') book.status = 'reading';
      book.updatedAt = Date.now();
      await storage.saveBook(book);
      renderLibrary();
      scheduleCatalogGitHubSync('Përditëso progresin e leximit');
    },
    onBookmarksChange: async (bookId, bookmarks) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book) return;
      const wasDeleted = (bookmarks?.length || 0) < (book.bookmarks?.length || 0);
      book.bookmarks = bookmarks;
      const now = Date.now();
      book.updatedAt = now;
      book.bookmarksUpdatedAt = now;
      await storage.saveBook(book);
      scheduleCatalogGitHubSync(
        wasDeleted ? 'Fshi faqerojtësin në GitHub' : 'Përditëso faqerojtësit',
        wasDeleted ? 150 : 800,
        { forceSync: wasDeleted }
      );
    },
    onDeleteFlashcard: async (bookId, cardId) => {
      await flashcardsManager?.deleteCard(bookId, cardId);
    },
    onHighlightsChange: saveBookHighlights,
    onDeleteHighlights: deleteBookHighlights,
    onNotesViewRendered: renderNoteUndoActions,
    getNotesSyncStatus: notesSyncMessage,
    onSaveBookTextOcr: async (bookId, updatedPages) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book) return;
      book.hasText = true;
      book.updatedAt = Date.now();
      await storage.saveBookText(bookId, updatedPages);
      await storage.saveBook(book);
      state.textsById.set(bookId, updatedPages);
      if (githubDb.isConfigured() && book.syncedToGithub && state.settings.github.autoSync) {
        githubDb.saveBookTextOnly(book, updatedPages, `OCR: ${book.title}`).catch(() => {});
      }
    },
    onSaveEditedBookText: async (bookId, updatedPages, pageNum) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book) return;
      book.hasText = true;
      book.updatedAt = Date.now();
      await storage.saveBookText(bookId, updatedPages);
      await storage.saveBook(book);
      state.textsById.set(bookId, updatedPages);
      if (el.globalSearchInput.value.trim()) {
        executeGlobalSearch();
      }
      if (githubDb.isConfigured() && book.syncedToGithub && state.settings.github.autoSync) {
        githubDb
          .saveBookTextOnly(book, updatedPages, `Edito faqen ${pageNum}: ${book.title}`)
          .catch((err) => console.warn('Background text edit sync skipped:', err.message));
      }
    },
    onSaveModifiedPdf: async (bookId, newPdfArrayBuffer, updatedPages, pageNum, extraMeta = null) => {
      const book = state.books.find((b) => b.id === bookId);
      if (!book) return;
      book.fileSize = newPdfArrayBuffer.byteLength;
      if (extraMeta?.totalPages) book.pageCount = extraMeta.totalPages;
      if (typeof extraMeta?.notesSummaryPagesCount === 'number') {
        book.notesSummaryPagesCount = extraMeta.notesSummaryPagesCount;
      }
      book.updatedAt = Date.now();
      await storage.savePdfData(bookId, newPdfArrayBuffer);
      await storage.saveBookText(bookId, updatedPages);
      await storage.saveBook(book);
      state.textsById.set(bookId, updatedPages);
      await refreshOfflineSummary();
      renderLibrary();
      if (el.globalSearchInput.value.trim()) executeGlobalSearch();

      if (githubDb.isConfigured() && book.syncedToGithub && state.settings.github.autoSync) {
        githubDb
          .uploadBook(book, updatedPages, newPdfArrayBuffer, state.books)
          .catch((err) => console.warn('Background modified PDF sync skipped:', err.message));
      }
    },
    onOpenFlashcardCreate: (book, page, prefillBack) => {
      flashcardsManager.openCreateModal(book, page, prefillBack);
    },
    onOpenFlashcardStudy: (bookId) => {
      flashcardsManager.startStudy(bookId);
    },
    onOpenQuoteCard: (book, page, quoteText) => {
      quoteCardStudio.open(book, page, quoteText);
    },
    onToggleSplitScreen: (primaryBookId) => {
      if (splitReader.active) {
        splitReader.close();
        return false;
      }
      splitReader.open(primaryBookId);
      return true;
    },
    onCloseSplitScreen: () => splitReader.close(),
    notify,
  });

  bindAppEvents();
  bindGlobalNotesViewEvents();

  // Android Hardware / System Edge-Back Gesture Handling (steps back cleanly 1 layer instead of quitting app!)
  const handleAppBackGesture = () => {
    if (reader && !document.getElementById('readerOverlay')?.hidden) {
      return reader.handleHardwareBack();
    }
    const openModal = Array.from(document.querySelectorAll('.modal-backdrop')).find((m) => !m.hidden);
    if (openModal) {
      openModal.hidden = true;
      return true;
    }
    return false;
  };

  window.addEventListener('popstate', () => {
    const handled = handleAppBackGesture();
    if (handled && !document.getElementById('readerOverlay')?.hidden) {
      history.pushState({ librotekaLayer: true }, '');
    }
  });

  // Native Capacitor Android hardware back button listener (when running inside Libroteka.apk)
  if (window.Capacitor?.Plugins?.App?.addListener) {
    window.Capacitor.Plugins.App.addListener('backButton', () => {
      if (!handleAppBackGesture()) {
        window.Capacitor.Plugins.App.minimizeApp?.() || window.Capacitor.Plugins.App.exitApp?.();
      }
    });
  }

  populateSettingsForm();
  await loadLocalLibrary();
  await checkSharedFilesFromAndroid();

  // Check if opened by scanning Android QR Sync link (#ghsync=...)
  const qrImported = consumeUrlGithubSyncConfig();
  if (qrImported) {
    notify('U lexua konfigurimi i GitHub nga QR Code! Duke u lidhur...', 'info');
    await applyImportedGithubConfig(qrImported);
  } else if (location.hash === '#settings') {
    switchView('settings');
  } else if (githubDb.isConfigured() && state.settings.github.autoSync) {
    syncWithGitHub({ silent: true });
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
