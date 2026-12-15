/**
 * Book Reader Controller for Libroteka (V3 Complete)
 * Features:
 *  - High-DPI PDF rendering + PDF Night/Sepia Mode + Smart Auto-Crop + 2-Page Spread + Continuous Vertical Scroll
 *  - Mobile Text Reader (Light / Sepia / Dark + font sizing + Bionic Reading + Colored Highlights)
 *  - In-Book Smart Search (diacritic + fuzzy + AND/-exclude + Voice) + Scrubber Search Heatmap
 *  - Fullscreen Immersive Mode + Automatic Screen Wake Lock
 *  - Back-Jump History Pill (↩ Kthehu te fq. X)
 *  - PDF Table of Contents (Kapitujt), Lazy Page Thumbnails Grid, Multi-Book Tabs & Desktop Split-Screen
 *  - Audio Reader (TTS), Reading Focus Timer (Pomodoro), On-Demand OCR for Scanned PDFs
 *  - Colored Highlights & Notes with Obsidian Markdown (.md) Export, Bookmarks & Flashcards
 */

import {
  loadPdfDocument,
  renderPdfPage,
  renderPageThumbnail,
  computePdfHighlightRects,
  renderPdfTextLayer,
  filterOccludedTextContent,
  reconstructPageText,
} from './pdf-engine.js?v=62';
import {
  searchInBook,
  highlightPageTextHtml,
  normalizeWithMap,
  isVoiceSearchSupported,
  startVoiceSearch,
  escapeHtml,
} from './search-engine.js?v=25';
import {
  extractPdfOutline,
  AudioTtsController,
  FocusTimerController,
  runPdfOcr,
  exportBookNotesToMarkdown,
  buildBookSummaryPdfBytes,
  exportBookNotesToPdf,
  appendNotesSummaryToBookPdf,
  coalesceContinuousHighlights,
  cleanContinuousQuoteText,
} from './reader-extras.js?v=61';
import { PdfDirectEditor } from './pdf-direct-editor.js?v=62';
import {
  mergeMarkerFragments,
  orderPdfWordBoxes,
  joinOrderedWordBoxes,
} from './pdf-text-utils.js?v=61';
import { storage } from './storage.js?v=61';

const PDF_THEMES = ['normal', 'sepia', 'dark'];
const PDF_THEME_LABELS = { normal: '☀ Dritë', sepia: '◐ Sepia', dark: '🌙 Natë' };
const TIMER_PRESETS = [15, 20, 25, 45];

export class BookReader {
  constructor(callbacks) {
    this.callbacks = callbacks;

    this.book = null;
    this.pdfDoc = null;
    this.pagesText = [];
    this.outlineItems = [];
    this.currentPage = 1;
    this.totalPages = 1;

    this.mode = 'pdf'; // 'pdf' | 'text'
    this.scrollMode = false; // Continuous vertical scroll in PDF mode
    this.immersive = false;
    this.wakeLockSentinel = null;

    this.zoomMode = 'fit';
    this.scale = 1.0;
    this.autoCrop = false;
    this.spreadMode = false;
    this.spreadHalf = 'left';

    this.lastTextContent = null;
    this.lastViewport = null;
    this.lastCropTransform = null;
    this.renderToken = 0;

    // Open Tabs & Back-Jump stack
    this.openTabs = [];
    this.jumpHistory = [];

    // Continuous scroll observers
    this.scrollRenderObserver = null;
    this.scrollPageObserver = null;
    this.scrollBuiltForKey = null;

    // In-book search state
    this.searchQuery = '';
    this.searchMatches = [];
    this.searchCountsByPage = new Map();
    this.activeMatchIdx = -1;
    this.searchDebounce = null;
    this.activeDrawerTab = 'matches';
    this.voiceRec = null;

    // Thumbnails lazy observer
    this.thumbObserver = null;
    this.thumbsBuiltForBookId = null;

    // Selection, 1-Finger Marker & Note Modal state
    this.selectedTextCache = '';
    this.selectedRectsCache = null;
    this.activeNoteColor = 'yellow';
    this.editingHighlightId = null;
    this.isEditingPage = false;
    this.highlightPenActive = false;
    this.markerEraserMode = false;
    this.markerColor = 'yellow';
    this.markerWordBoxes = [];
    this.renderedHighlightHits = [];
    this.highlightUndoStack = [];
    this.selChangeTimer = null;

    // Touch swipe state
    this.touchStartX = 0;
    this.touchStartY = 0;

    this.cacheDom();
    this.initExtras();
    this.bindEvents();
  }

  cacheDom() {
    this.el = {
      overlay: document.getElementById('readerOverlay'),
      tabsBar: document.getElementById('readerTabsBar'),
      tabsList: document.getElementById('readerTabsList'),
      quickSwitchSelect: document.getElementById('readerQuickSwitchSelect'),

      backBtn: document.getElementById('readerBackBtn'),
      title: document.getElementById('readerBookTitle'),
      editTitleBtn: document.getElementById('readerEditTitleBtn'),
      pageMeta: document.getElementById('readerPageMeta'),

      modePdfBtn: document.getElementById('readerModePdfBtn'),
      modeTextBtn: document.getElementById('readerModeTextBtn'),
      searchToggleBtn: document.getElementById('readerSearchToggleBtn'),
      bookmarkToggleBtn: document.getElementById('readerBookmarkToggleBtn'),
      drawerToggleBtn: document.getElementById('readerDrawerToggleBtn'),

      pdfThemeBtn: document.getElementById('readerPdfThemeBtn'),
      scrollModeBtn: document.getElementById('readerScrollModeBtn'),
      autoCropBtn: document.getElementById('readerAutoCropBtn'),
      spreadBtn: document.getElementById('readerSpreadBtn'),
      thumbnailsBtn: document.getElementById('readerThumbnailsBtn'),
      ttsBtn: document.getElementById('readerTtsBtn'),
      ttsSpeedBtn: document.getElementById('readerTtsSpeedBtn'),
      timerBtn: document.getElementById('readerTimerBtn'),
      immersiveBtn: document.getElementById('readerImmersiveBtn'),
      tapZonesBtn: document.getElementById('readerTapZonesBtn'),
      immersiveExitPill: document.getElementById('immersiveExitPill'),
      backJumpPill: document.getElementById('backJumpPill'),
      tapFlashLeft: document.getElementById('tapFlashLeft'),
      tapFlashRight: document.getElementById('tapFlashRight'),
      ocrBtn: document.getElementById('readerOcrBtn'),
      splitToggleBtn: document.getElementById('readerSplitToggleBtn'),
      moreToolsBtn: document.getElementById('readerMoreToolsBtn'),
      moreToolsSheet: document.getElementById('readerMoreToolsSheet'),
      closeMoreToolsSheetBtn: document.getElementById('closeMoreToolsSheetBtn'),
      highlightPenBtn: document.getElementById('readerHighlightPenBtn'),
      markerToolbar: document.getElementById('pdfMarkerToolbar'),
      markerCustomColor: document.getElementById('pdfMarkerCustomColor'),
      markerCustomColorWrap: document.getElementById('pdfMarkerCustomColorWrap'),
      markerEraserBtn: document.getElementById('pdfMarkerEraserBtn'),
      markerUndoBtn: document.getElementById('pdfMarkerUndoBtn'),
      markerHint: document.querySelector('.pdf-marker-hint'),
      markerCloseBtn: document.getElementById('pdfMarkerCloseBtn'),
      pdfMarkerLayer: document.getElementById('pdfMarkerLayer'),
      editTextBtn: document.getElementById('readerEditTextBtn'),
      previewNotesBtn: document.getElementById('readerPreviewNotesBtn'),
      notesPreviewModal: document.getElementById('notesPreviewModal'),
      notesPreviewTitle: document.getElementById('notesPreviewTitle'),
      notesPreviewMeta: document.getElementById('notesPreviewMeta'),
      notesPreviewTabPdf: document.getElementById('notesPreviewTabPdf'),
      notesPreviewTabList: document.getElementById('notesPreviewTabList'),
      closeNotesPreviewBtn: document.getElementById('closeNotesPreviewBtn'),
      notesPreviewCloseFooterBtn: document.getElementById('notesPreviewCloseFooterBtn'),
      notesPreviewBody: document.getElementById('notesPreviewBody'),
      notesPreviewPdfStage: document.getElementById('notesPreviewPdfStage'),
      notesPreviewListStage: document.getElementById('notesPreviewListStage'),
      notesPreviewDownloadPdfBtn: document.getElementById('notesPreviewDownloadPdfBtn'),
      notesPreviewAppendPdfBtn: document.getElementById('notesPreviewAppendPdfBtn'),
      zoomHudPill: document.getElementById('readerZoomHudPill'),
      addNoteBtn: document.getElementById('readerAddNoteBtn'),
      addFlashcardBtn: document.getElementById('readerAddFlashcardBtn'),
      quoteCardBtn: document.getElementById('readerQuoteCardBtn'),

      searchBar: document.getElementById('readerSearchBar'),
      searchInput: document.getElementById('inBookSearchInput'),
      voiceSearchBtn: document.getElementById('inBookVoiceSearchBtn'),
      matchCounter: document.getElementById('inBookMatchCounter'),
      prevMatchBtn: document.getElementById('inBookPrevMatchBtn'),
      nextMatchBtn: document.getElementById('inBookNextMatchBtn'),
      showListBtn: document.getElementById('inBookShowListBtn'),
      closeSearchBtn: document.getElementById('inBookCloseSearchBtn'),

      stage: document.getElementById('readerStage'),
      loading: document.getElementById('readerLoading'),
      loadingText: document.getElementById('readerLoadingText'),

      pdfWrap: document.getElementById('pdfViewportWrap'),
      pdfPageFrame: document.querySelector('#pdfViewportWrap .pdf-page-frame'),
      pdfCanvas: document.getElementById('pdfCanvas'),
      pdfHighlightLayer: document.getElementById('pdfHighlightLayer'),
      pdfTextLayer: document.getElementById('pdfTextLayer'),
      scrollWrap: document.getElementById('continuousScrollWrap'),

      textWrap: document.getElementById('textReaderWrap'),
      textFontDec: document.getElementById('textFontDecBtn'),
      textFontInc: document.getElementById('textFontIncBtn'),
      textFontSizeLabel: document.getElementById('textFontSizeLabel'),
      textFontFamilySelect: document.getElementById('textFontFamilySelect'),
      textBionicBtn: document.getElementById('textBionicBtn'),
      textEditPageBtn: document.getElementById('textEditPageBtn'),
      textPageBadge: document.getElementById('textReaderPageBadge'),
      textContent: document.getElementById('textReaderContent'),

      // Inline Page Text Editor
      editorWrap: document.getElementById('pageTextEditorWrap'),
      editorHeading: document.getElementById('pageEditorHeading'),
      editorWordCount: document.getElementById('pageEditorWordCount'),
      editorInput: document.getElementById('pageTextEditorInput'),
      toggleFindReplaceBtn: document.getElementById('toggleFindReplaceBtn'),
      findReplaceBar: document.getElementById('findReplaceBar'),
      editorFindInput: document.getElementById('editorFindInput'),
      editorReplaceInput: document.getElementById('editorReplaceInput'),
      replaceInPageBtn: document.getElementById('replaceInPageBtn'),
      replaceInBookBtn: document.getElementById('replaceInBookBtn'),
      restoreOriginalTextBtn: document.getElementById('restoreOriginalTextBtn'),
      cancelPageEditBtn: document.getElementById('cancelPageEditBtn'),
      savePageEditBtn: document.getElementById('savePageEditBtn'),

      selPopover: document.getElementById('textSelectionPopover'),
      selCustomColor: document.getElementById('selCustomColor'),
      selCustomColorWrap: document.getElementById('selCustomColorWrap'),
      selSnippetRow: document.getElementById('selSnippetRow'),
      selSnippetText: document.getElementById('selSnippetText'),
      selClosePopoverBtn: document.getElementById('selClosePopoverBtn'),
      selCopyBtn: document.getElementById('selCopyBtn'),
      selAddNoteBtn: document.getElementById('selAddNoteBtn'),
      selQuoteBtn: document.getElementById('selCreateQuoteBtn'),
      selFlashcardBtn: document.getElementById('selCreateFlashcardBtn'),
      selDeleteHighlightBtn: document.getElementById('selDeleteHighlightBtn'),

      thumbsOverlay: document.getElementById('thumbnailsOverlay'),
      closeThumbsBtn: document.getElementById('closeThumbnailsBtn'),
      thumbsGrid: document.getElementById('thumbnailsGrid'),

      drawer: document.getElementById('readerDrawer'),
      closeDrawerBtn: document.getElementById('closeDrawerBtn'),
      drawerMatchCount: document.getElementById('drawerMatchCount'),
      drawerNotesCount: document.getElementById('drawerNotesCount'),
      drawerBookmarkCount: document.getElementById('drawerBookmarkCount'),
      drawerFlashcardCount: document.getElementById('drawerFlashcardCount'),
      drawerTocTab: document.getElementById('drawerTocTab'),
      drawerMatchesTab: document.getElementById('drawerMatchesTab'),
      drawerNotesTab: document.getElementById('drawerNotesTab'),
      drawerBookmarksTab: document.getElementById('drawerBookmarksTab'),
      drawerFlashcardsTab: document.getElementById('drawerFlashcardsTab'),

      // Note Modal
      noteModal: document.getElementById('noteModal'),
      noteCustomColor: document.getElementById('noteCustomColor'),
      noteCustomColorWrap: document.getElementById('noteCustomColorWrap'),
      noteModalMeta: document.getElementById('noteModalMeta'),
      noteForm: document.getElementById('noteForm'),
      noteQuoteInput: document.getElementById('noteQuoteInput'),
      noteCommentInput: document.getElementById('noteCommentInput'),
      closeNoteModalBtn: document.getElementById('closeNoteModalBtn'),
      cancelNoteModalBtn: document.getElementById('cancelNoteModalBtn'),

      // OCR Modal
      ocrModal: document.getElementById('ocrModal'),
      closeOcrModalBtn: document.getElementById('closeOcrModalBtn'),
      cancelOcrBtn: document.getElementById('cancelOcrBtn'),
      ocrSetupBox: document.getElementById('ocrSetupBox'),
      ocrProgressBox: document.getElementById('ocrProgressBox'),
      ocrLangSelect: document.getElementById('ocrLangSelect'),
      ocrScopeSelect: document.getElementById('ocrScopeSelect'),
      startOcrBtn: document.getElementById('startOcrBtn'),
      ocrProgressFill: document.getElementById('ocrProgressFill'),
      ocrProgressStage: document.getElementById('ocrProgressStage'),
      ocrProgressPct: document.getElementById('ocrProgressPct'),

      prevPageBtn: document.getElementById('readerPrevPageBtn'),
      nextPageBtn: document.getElementById('readerNextPageBtn'),
      pageInput: document.getElementById('readerPageInput'),
      totalPagesSpan: document.getElementById('readerTotalPages'),
      pageSlider: document.getElementById('readerPageSlider'),
      heatmapTrack: document.getElementById('readerHeatmapTrack'),

      zoomGroup: document.getElementById('readerZoomGroup'),
      zoomOutBtn: document.getElementById('readerZoomOutBtn'),
      zoomFitBtn: document.getElementById('readerZoomFitBtn'),
      zoomInBtn: document.getElementById('readerZoomInBtn'),
    };

    if (this.el.voiceSearchBtn && isVoiceSearchSupported()) {
      this.el.voiceSearchBtn.hidden = false;
    }
  }

  initExtras() {
    this.tts = new AudioTtsController({
      getCurrentPageText: () => {
        const p = this.pagesText.find((x) => x.page === this.currentPage);
        return p ? p.text : '';
      },
      onPageFinished: () => {
        if (this.currentPage < this.totalPages) {
          this.goToPage(this.currentPage + 1);
          return true;
        }
        return false;
      },
      onStateChange: ({ speaking, rate }) => {
        this.el.ttsBtn.classList.toggle('active', speaking);
        this.el.ttsBtn.querySelector('span').textContent = speaking ? '⏹ Ndal zërin' : '🔊 Dëgjo';
        this.el.ttsSpeedBtn.hidden = !speaking;
        this.el.ttsSpeedBtn.querySelector('span').textContent = `${rate}x`;
      },
      notify: this.callbacks.notify,
    });

    this.timer = new FocusTimerController({
      onTick: ({ running, display }) => {
        this.el.timerBtn.classList.toggle('active', running);
        this.el.timerBtn.querySelector('span').textContent = `⏱ ${display}`;
      },
      onComplete: (mins) => {
        this.callbacks.notify(`Bravo! Përfundove seancën e fokusit prej ${mins} minutash!`, 'success');
      },
    });

    this.pdfDirectEditor = new PdfDirectEditor({
      getCurrentContext: () => ({
        book: this.book,
        pageNum: this.currentPage,
        viewport: this.lastViewport,
        textContent: this.lastTextContent,
        cropTransform: this.lastCropTransform,
        pdfPageObj: this.lastPdfPage,
        canvas: this.el.pdfCanvas,
      }),
      getCurrentPdfBuffer: async () => {
        if (!this.book) return null;
        return this.callbacks.getPdfBuffer(this.book, () => {});
      },
      onApplyModifiedPdf: async (newArrayBuffer, pageNum, appliedPatches) => {
        if (!this.book) return;
        // 1. Update searchable text index cleanly from applied patches
        let pageObj = this.pagesText.find((p) => p.page === pageNum);
        if (!pageObj) {
          pageObj = { page: pageNum, text: '', edited: true, originalText: '' };
          this.pagesText.push(pageObj);
          this.pagesText.sort((a, b) => a.page - b.page);
        }
        if (typeof pageObj.originalText !== 'string') {
          pageObj.originalText = pageObj.text || '';
        }
        let updatedText = pageObj.text || '';
        for (const p of appliedPatches || []) {
          if (p.type === 'replace' && p.originalText) {
            if (updatedText.includes(p.originalText)) {
              updatedText = updatedText.replace(p.originalText, p.text);
            } else if (p.text.trim()) {
              updatedText = `${updatedText}\n${p.text}`.trim();
            }
          } else if (p.type === 'add' && p.text.trim()) {
            updatedText = `${updatedText}\n${p.text}`.trim();
          }
        }
        pageObj.text = updatedText.replace(/\n{3,}/g, '\n\n').trim();
        pageObj.edited = true;

        // 2. Persist modified PDF binary + updated text index
        await this.callbacks.onSaveModifiedPdf?.(this.book.id, newArrayBuffer, this.pagesText, pageNum);

        // 3. Reload live PDF.js document from the newly saved PDF binary & re-render without scroll jump!
        const prevScrollTop = this.el.stage?.scrollTop || 0;
        const prevScrollLeft = this.el.stage?.scrollLeft || 0;
        if (this.pdfDoc) {
          try {
            await this.pdfDoc.destroy();
          } catch {
            // ignore
          }
        }
        this.pdfDoc = await loadPdfDocument(newArrayBuffer);
        this.thumbsBuiltForBookId = null;
        this.scrollBuiltForKey = null;
        await this.renderCurrentPage();
        if (this.el.stage) {
          this.el.stage.scrollTop = prevScrollTop;
          this.el.stage.scrollLeft = prevScrollLeft;
        }
        // Re-extract clean visible page text (excluding white-out-covered old text) for accurate search & notes!
        try {
          let cleanTC = null;
          if (this.currentPage === pageNum && !this.spreadMode && this.lastTextContent) {
            cleanTC = this.lastTextContent;
          } else {
            const savedPdfPage = await this.pdfDoc.getPage(pageNum);
            const vp1 = savedPdfPage.getViewport({ scale: 1 });
            const rawTC = await savedPdfPage.getTextContent();
            cleanTC = filterOccludedTextContent(rawTC, vp1);
            savedPdfPage.cleanup();
          }
          const cleanText = reconstructPageText(cleanTC);
          if (cleanText) {
            pageObj.text = cleanText;
            await this.callbacks.onSaveModifiedPdf?.(this.book.id, newArrayBuffer, this.pagesText, pageNum);
          }
        } catch {
          // keep patched text fallback
        }
      },
      onModeChosen: (chosenTool) => {
        if (!this.book || this.mode !== 'pdf' || !this.pdfDoc) return;
        if (this.highlightPenActive) this.toggleHighlightPen(false);
        if (this.immersive) this.setImmersive(false);
        if (this.scrollMode) this.toggleScrollMode();
        this.el.editTextBtn?.classList.add('active');
        this.pdfDirectEditor.open(chosenTool);
      },
      onExit: () => {
        this.el.editTextBtn?.classList.remove('active');
      },
      notify: this.callbacks.notify,
    });
  }

  bindEvents() {
    this.el.backBtn.addEventListener('click', () => this.close());
    this.el.editTitleBtn?.addEventListener('click', () => {
      if (this.book && this.callbacks.onEditBook) {
        this.callbacks.onEditBook(this.book);
      }
    });

    this.el.quickSwitchSelect?.addEventListener('change', () => {
      const targetId = this.el.quickSwitchSelect.value;
      if (!targetId) return;
      this.el.quickSwitchSelect.value = '';
      const targetBook = this.callbacks.getBooks().find((b) => b.id === targetId);
      if (targetBook) this.open(targetBook);
    });

    this.el.modePdfBtn.addEventListener('click', () => this.setMode('pdf'));
    this.el.modeTextBtn.addEventListener('click', () => this.setMode('text'));

    // Pro Tools Strip
    this.el.pdfThemeBtn.addEventListener('click', () => this.cyclePdfColorMode());
    this.el.scrollModeBtn.addEventListener('click', () => this.toggleScrollMode());
    this.el.autoCropBtn.addEventListener('click', () => this.toggleAutoCrop());
    this.el.spreadBtn.addEventListener('click', () => this.toggleSpreadMode());
    this.el.thumbnailsBtn.addEventListener('click', () => this.toggleThumbnailsOverlay());
    this.el.closeThumbsBtn.addEventListener('click', () => (this.el.thumbsOverlay.hidden = true));
    this.el.ttsBtn.addEventListener('click', () => this.tts.toggle());
    this.el.ttsSpeedBtn.addEventListener('click', () => this.tts.cycleSpeed());

    this.el.timerBtn.addEventListener('click', () => this.timer.toggle());
    this.el.timerBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const idx = TIMER_PRESETS.indexOf(this.timer.presetMinutes);
      const nextMin = TIMER_PRESETS[(idx + 1) % TIMER_PRESETS.length];
      this.timer.setPreset(nextMin);
      this.callbacks.notify(`Timer u vendos në ${nextMin} minuta.`);
    });

    this.el.immersiveBtn.addEventListener('click', () => this.setImmersive(true));
    this.el.immersiveExitPill.addEventListener('click', () => this.setImmersive(false));

    // Toggle One-Handed Kindle Tap Zones
    this.el.tapZonesBtn?.addEventListener('click', () => {
      const settings = this.callbacks.getSettings();
      settings.tapZonesEnabled = settings.tapZonesEnabled === false ? true : false;
      settings.tapZonesPreferenceSet = true;
      this.callbacks.saveSettings(settings);
      this.el.tapZonesBtn.classList.toggle('active', settings.tapZonesEnabled);
      this.callbacks.notify(
        settings.tapZonesEnabled
          ? 'Tap Zones aktive: majtas/djathtas për faqe, në mes për Fullscreen.'
          : 'Tap Zones u çaktivizuan.'
      );
    });

    // Kindle-Style One-Handed Tap Zones (Left 25% = Prev, Right 25% = Next, Center 50% = Fullscreen)
    let tapDown = null;
    this.el.stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      tapDown = { x: e.clientX, y: e.clientY, t: Date.now(), hadSel: Boolean(window.getSelection()?.toString()?.trim()) };
    });

    this.el.stage.addEventListener('pointerup', (e) => {
      if (!tapDown || !this.book || this.el.overlay.hidden) return;
      const down = tapDown;
      tapDown = null;

      // If selection popover is visible, tapping the page simply dismisses it (never flips page!)
      if (!this.el.selPopover.hidden) {
        if (!e.target.closest('.selection-popover')) {
          this.hideSelectionBar();
          window.getSelection()?.removeAllRanges();
        }
        return;
      }

      // Ignore taps on interactive UI elements or overlays (or while editing / highlighting!)
      if (
        this.isEditingPage ||
        this.pdfDirectEditor?.active ||
        this.highlightPenActive ||
        !this.el.thumbsOverlay.hidden ||
        (this.el.moreToolsSheet && !this.el.moreToolsSheet.hidden) ||
        e.target.closest('button, a, input, select, textarea, .text-reader-toolbar, .page-text-editor, .pdf-direct-edit-layer, .pdf-marker-layer, .selection-popover, .thumbnails-overlay, .back-jump-pill, .immersive-exit-pill, .reader-sheet-backdrop')
      ) {
        return;
      }

      // Respect Android's 24px left/right edge-back system gesture zone!
      if (e.clientX < 24 || e.clientX > window.innerWidth - 24) {
        return;
      }

      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const elapsed = Date.now() - down.t;
      const currentSel = window.getSelection()?.toString()?.trim() || '';

      // Skip if user dragged/swiped, long-pressed to select text, pinched, or has active selection
      if (
        this._pinching ||
        Date.now() - (this._lastPinchEnd || 0) < 380 ||
        dist > 12 ||
        elapsed > 360 ||
        currentSel.length > 0 ||
        down.hadSel
      ) {
        clearTimeout(this._singleTapTimer);
        return;
      }

      // Native-phone Double-Tap-to-Zoom (PDF mode): double-tap zooms in 2x on the tapped paragraph, or snaps back to Fit!
      if (this.mode === 'pdf') {
        const now = Date.now();
        const prev = this._lastTap;
        if (prev && now - prev.t < 290 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 42) {
          clearTimeout(this._singleTapTimer);
          this._lastTap = null;
          this.handleDoubleTapZoom(e.clientX, e.clientY);
          return;
        }
        this._lastTap = { x: e.clientX, y: e.clientY, t: now };
      }

      const clickX = e.clientX;
      const clickY = e.clientY;
      clearTimeout(this._singleTapTimer);
      this._singleTapTimer = setTimeout(() => {
        if (this._pinching || !this.book || this.el.overlay.hidden) return;

        // 1-Tap directly on ANY highlighted text on the PDF page -> opens action bar with "↩ Kthe" to restore it!
        if (this.mode === 'pdf' && !this.scrollMode) {
          const hitHl = this.findRenderedHighlightAtPoint(clickX, clickY);
          if (hitHl) {
            this.showSelectionBar(hitHl.quote || '', null, hitHl.id, hitHl.color);
            return;
          }
        }

        const settings = this.callbacks.getSettings();
        if (settings.tapZonesEnabled === false) {
          if (this.immersive) this.setImmersive(false);
          return;
        }
        // When zoomed in wider than screen on phone, don't accidentally turn pages on single tap
        const isZoomedPan = this.mode === 'pdf' && this.el.stage.scrollWidth > this.el.stage.clientWidth + 24;
        const rect = this.el.stage.getBoundingClientRect();
        if (rect.width <= 0) return;
        const relX = (clickX - rect.left) / rect.width;

        if (!isZoomedPan && relX < 0.25 && !this.scrollMode) {
          if (!this.el.prevPageBtn.disabled) {
            this.flashTapEdge('left');
            this.stepPage(-1);
          }
        } else if (!isZoomedPan && relX > 0.75 && !this.scrollMode) {
          if (!this.el.nextPageBtn.disabled) {
            this.flashTapEdge('right');
            this.stepPage(1);
          }
        } else if (relX >= 0.25 && relX <= 0.75) {
          this.setImmersive(!this.immersive);
        }
      }, this.mode === 'pdf' ? 230 : 0);
    });

    // Back-Jump Pill
    this.el.backJumpPill.addEventListener('click', () => {
      const prev = this.jumpHistory.pop();
      this.updateBackJumpPill();
      if (prev) this.goToPage(prev, { recordJump: false });
    });

    // OCR Modal
    this.el.ocrBtn.addEventListener('click', () => this.openOcrModal());
    this.el.closeOcrModalBtn.addEventListener('click', () => (this.el.ocrModal.hidden = true));
    this.el.cancelOcrBtn.addEventListener('click', () => (this.el.ocrModal.hidden = true));
    this.el.startOcrBtn.addEventListener('click', () => this.executeOcr());

    // Split-Screen
    this.el.splitToggleBtn?.addEventListener('click', () => {
      if (!this.book) return;
      const isActive = this.callbacks.onToggleSplitScreen(this.book.id);
      this.el.splitToggleBtn.classList.toggle('active', isActive);
    });

    // Notes, Preview Modal, Flashcards & Quote Card
    this.el.previewNotesBtn?.addEventListener('click', () => {
      if (!this.book) return;
      this.openNotesPreviewModal('list');
    });
    this.el.closeNotesPreviewBtn?.addEventListener('click', () => this.closeNotesPreviewModal());
    this.el.notesPreviewCloseFooterBtn?.addEventListener('click', () => this.closeNotesPreviewModal());
    this.el.notesPreviewModal?.addEventListener('click', (e) => {
      if (e.target === this.el.notesPreviewModal) this.closeNotesPreviewModal();
    });
    this.el.notesPreviewTabPdf?.addEventListener('click', () => this.setNotesPreviewTab('pdf'));
    this.el.notesPreviewTabList?.addEventListener('click', () => this.setNotesPreviewTab('list'));
    this.el.notesPreviewDownloadPdfBtn?.addEventListener('click', () => this.handleExportNotesPdf());
    this.el.notesPreviewAppendPdfBtn?.addEventListener('click', async () => {
      this.closeNotesPreviewModal();
      await this.handleAppendNotesToBookPdf();
    });

    this.el.addNoteBtn.addEventListener('click', () => {
      if (!this.book) return;
      const sel = window.getSelection()?.toString()?.trim() || '';
      this.openNoteModal(sel);
    });
    this.el.addFlashcardBtn.addEventListener('click', () => {
      if (!this.book) return;
      const sel = window.getSelection()?.toString()?.trim() || '';
      this.callbacks.onOpenFlashcardCreate(this.book, this.currentPage, sel);
    });
    this.el.quoteCardBtn.addEventListener('click', () => {
      if (!this.book) return;
      const sel = window.getSelection()?.toString()?.trim() || this.getCurrentPageSnippet();
      this.callbacks.onOpenQuoteCard(this.book, this.currentPage, sel);
    });

    // Note Modal wiring
    this.el.closeNoteModalBtn.addEventListener('click', () => (this.el.noteModal.hidden = true));
    this.el.cancelNoteModalBtn.addEventListener('click', () => (this.el.noteModal.hidden = true));
    this.el.noteModal.addEventListener('click', (e) => {
      if (e.target === this.el.noteModal) this.el.noteModal.hidden = true;
    });
    this.el.noteModal.querySelectorAll('[data-note-color]').forEach((dot) => {
      dot.addEventListener('click', () => {
        this.activeNoteColor = dot.dataset.noteColor;
        this.el.noteModal.querySelectorAll('[data-note-color]').forEach((d) =>
          d.classList.toggle('active', d === dot)
        );
        this.el.noteCustomColorWrap?.classList.remove('active');
      });
    });
    this.el.noteCustomColor?.addEventListener('input', () => {
      this.activeNoteColor = this.el.noteCustomColor.value;
      this.el.noteModal.querySelectorAll('[data-note-color]').forEach((d) => d.classList.remove('active'));
      if (this.el.noteCustomColorWrap) {
        this.el.noteCustomColorWrap.style.background = this.activeNoteColor;
        this.el.noteCustomColorWrap.classList.add('active');
      }
    });
    this.el.noteForm.addEventListener('submit', (e) => this.handleSaveNoteSubmit(e));
    this.el.noteModal.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); this.el.noteModal.hidden = true;
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = [...this.el.noteModal.querySelectorAll('button:not([disabled]),textarea,input')].filter((node) => node.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    this.el.noteQuoteInput.addEventListener('input', () => this.saveCurrentNoteDraft());
    this.el.noteCommentInput.addEventListener('input', () => this.saveCurrentNoteDraft());
    this.el.noteModal.querySelectorAll('[data-note-color]').forEach((dot) => dot.addEventListener('click', () => this.saveCurrentNoteDraft()));
    this.el.noteCustomColor?.addEventListener('input', () => this.saveCurrentNoteDraft());
    document.getElementById('discardNoteDraftBtn').addEventListener('click', () => {
      if (!this.noteDraftKey) return;
      storage.clearNoteDraft(this.noteDraftKey);
      this.el.noteQuoteInput.value = this.noteDraftInitial.quote;
      this.el.noteCommentInput.value = this.noteDraftInitial.note;
      this.activeNoteColor = this.noteDraftInitial.color;
      this.noteDraftRects = this.noteDraftInitialRects;
      this.el.noteModal.querySelectorAll('[data-note-color]').forEach((dot) => dot.classList.toggle('active', dot.dataset.noteColor === this.activeNoteColor));
      const isCustom = /^#[0-9a-f]{6}$/i.test(this.activeNoteColor || '');
      this.el.noteCustomColorWrap?.classList.toggle('active', isCustom);
      if (isCustom && this.el.noteCustomColor) this.el.noteCustomColor.value = this.activeNoteColor;
      if (this.el.noteCustomColorWrap) this.el.noteCustomColorWrap.style.background = isCustom ? this.activeNoteColor : '';
      document.getElementById('noteDraftStatus').textContent = 'Drafti u hoq. Shënimi i ruajtur nuk u ndryshua.';
      document.getElementById('discardNoteDraftBtn').hidden = true;
      document.getElementById('noteFormFeedback').hidden = true;
    });

    // 1-Finger Native-Style PDF Marker / Highlighter wiring (ZERO Android OS Copy/Share overlap!)
    this.el.highlightPenBtn?.addEventListener('click', () => this.toggleHighlightPen());
    this.el.markerCloseBtn?.addEventListener('click', () => this.toggleHighlightPen(false));
    this.el.markerEraserBtn?.addEventListener('click', () => this.setMarkerEraserMode(!this.markerEraserMode));
    this.el.markerUndoBtn?.addEventListener('click', () => this.undoLastHighlightAction());
    this.el.markerToolbar?.querySelectorAll('[data-marker-color]').forEach((dot) => {
      dot.addEventListener('click', () => {
        this.setMarkerEraserMode(false);
        this.markerColor = dot.dataset.markerColor || 'yellow';
        this.el.markerToolbar.querySelectorAll('[data-marker-color]').forEach((d) =>
          d.classList.toggle('active', d === dot)
        );
        this.el.markerCustomColorWrap?.classList.remove('active');
      });
    });
    this.el.markerCustomColor?.addEventListener('input', () => {
      this.setMarkerEraserMode(false);
      this.markerColor = this.el.markerCustomColor.value;
      this.el.markerToolbar?.querySelectorAll('[data-marker-color]').forEach((d) => d.classList.remove('active'));
      if (this.el.markerCustomColorWrap) {
        this.el.markerCustomColorWrap.style.background = this.markerColor;
        this.el.markerCustomColorWrap.classList.add('active');
      }
    });
    this.bindMarkerLayerGestures();
    this.bindTouchLongPressHighlight();
    this.bindMoreToolsSheet();
    this.bindPinchZoom();

    // Suppress competing Android OS long-press contextmenu (Copy/Share/Web Search) inside the Reader!
    this.el.stage.addEventListener('contextmenu', (e) => {
      if (e.target.closest('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
    });

    // Text Selection action bar (bottom-docked on mobile so it NEVER overlaps Android's Copy/Share menu!)
    const handleTextSelection = () => {
      if (this.el.overlay.hidden || this.pdfDirectEditor?.active || this.highlightPenActive) {
        return;
      }
      const selection = window.getSelection();
      if (!this.el.noteModal.hidden) return;
      const activeContainer = this.mode === 'pdf' ? this.el.pdfTextLayer : this.el.textContent;
      const rawText = selection?.toString() || '';
      if (!selection?.anchorNode || !activeContainer?.contains(selection.anchorNode)) {
        if (!this.editingHighlightId) this.hideSelectionBar();
        return;
      }
      const text =
        this.mode === 'pdf'
          ? this.extractCleanPdfSelectionText(selection, rawText)
          : cleanContinuousQuoteText(rawText);
      if (text.length < 2) {
        if (!this.editingHighlightId) this.hideSelectionBar();
        return;
      }
      this.editingHighlightId = null;
      this.selectedRectsCache = this.mode === 'pdf' ? this.captureSelectionRectsFrac(selection) : null;
      const rect = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      this.showSelectionBar(text, rect, null);
    };

    this.el.textContent.addEventListener('mouseup', () => setTimeout(handleTextSelection, 20));
    this.el.textContent.addEventListener('touchend', () => setTimeout(handleTextSelection, 90));
    this.el.pdfTextLayer.addEventListener('mouseup', () => setTimeout(handleTextSelection, 20));
    this.el.pdfTextLayer.addEventListener('touchend', () => setTimeout(handleTextSelection, 90));
    document.addEventListener('selectionchange', () => {
      if (this.el.overlay.hidden || !this.el.noteModal.hidden || this.pdfDirectEditor?.active || this.highlightPenActive) return;
      clearTimeout(this.selChangeTimer);
      this.selChangeTimer = setTimeout(() => {
        const sel = window.getSelection()?.toString()?.trim() || '';
        if (!sel) {
          if (!this.editingHighlightId) this.hideSelectionBar();
        } else {
          handleTextSelection();
        }
      }, 120);
    });
    this.el.stage.addEventListener('scroll', () => {
      // Keep bottom-docked mobile bar steady during small scrolls; hide floating desktop popover
      if (!this.el.selPopover.classList.contains('mobile-dock')) {
        this.hideSelectionBar();
      }
    });

    this.el.selClosePopoverBtn?.addEventListener('click', () => {
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
    });

    this.el.selPopover.querySelectorAll('[data-hl-color]').forEach((dot) => {
      dot.addEventListener('click', async () => {
        const color = dot.dataset.hlColor || 'yellow';
        if (!this.book) return;
        this.markerColor = color;
        if (this.editingHighlightId) {
          await this.updateHighlightColor(this.editingHighlightId, color);
          this.el.selPopover.querySelectorAll('[data-hl-color]').forEach((d) =>
            d.classList.toggle('active', d === dot)
          );
          this.el.selCustomColorWrap?.classList.remove('active');
        } else if (this.selectedTextCache) {
          const rectsFrac = this.selectedRectsCache;
          this.hideSelectionBar();
          await this.saveHighlightDirect(this.selectedTextCache, '', color, rectsFrac);
          window.getSelection()?.removeAllRanges();
        }
      });
    });

    this.el.selCustomColor?.addEventListener('change', async () => {
      const hex = this.el.selCustomColor.value;
      if (!this.book || !hex) return;
      this.markerColor = hex;
      if (this.el.selCustomColorWrap) {
        this.el.selCustomColorWrap.style.background = hex;
        this.el.selCustomColorWrap.classList.add('active');
      }
      this.el.selPopover.querySelectorAll('[data-hl-color]').forEach((d) => d.classList.remove('active'));
      if (this.editingHighlightId) {
        await this.updateHighlightColor(this.editingHighlightId, hex);
      } else if (this.selectedTextCache) {
        const rectsFrac = this.selectedRectsCache;
        this.hideSelectionBar();
        await this.saveHighlightDirect(this.selectedTextCache, '', hex, rectsFrac);
        window.getSelection()?.removeAllRanges();
      }
    });

    this.el.selCopyBtn?.addEventListener('click', async () => {
      const txt = this.selectedTextCache || '';
      if (!txt) return;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(txt);
        } else {
          const ta = document.createElement('textarea');
          ta.value = txt;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        navigator.vibrate?.(12);
        this.callbacks.notify('Teksti u kopjua!', 'success');
      } catch {
        this.callbacks.notify('Nuk u kopjua teksti.', 'error');
      }
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
    });

    this.el.selAddNoteBtn.addEventListener('click', () => {
      const targetId = this.editingHighlightId;
      const quote = this.selectedTextCache;
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      this.openNoteModal(quote, targetId);
    });
    this.el.selQuoteBtn.addEventListener('click', () => {
      const quote = this.selectedTextCache;
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      if (this.book) this.callbacks.onOpenQuoteCard(this.book, this.currentPage, quote);
    });
    this.el.selFlashcardBtn.addEventListener('click', () => {
      const quote = this.selectedTextCache;
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      if (this.book) this.callbacks.onOpenFlashcardCreate(this.book, this.currentPage, quote);
    });
    this.el.selDeleteHighlightBtn?.addEventListener('click', async () => {
      const targetId = this.editingHighlightId;
      this.hideSelectionBar();
      if (targetId) await this.deleteHighlight(targetId);
    });

    // Bionic Reading, Font Family & Page Text Editor
    this.el.textBionicBtn.addEventListener('click', () => {
      const settings = this.callbacks.getSettings();
      settings.bionicReading = !settings.bionicReading;
      this.callbacks.saveSettings(settings);
      this.el.textBionicBtn.classList.toggle('active', settings.bionicReading);
      if (this.mode === 'text') this.renderTextMode();
    });

    this.el.textFontFamilySelect?.addEventListener('change', () => {
      const settings = this.callbacks.getSettings();
      settings.readerFontFamily = this.el.textFontFamilySelect.value || 'serif';
      this.callbacks.saveSettings(settings);
      this.applyTextReaderPrefs(settings);
    });

    this.el.editTextBtn?.addEventListener('click', () => this.togglePageEditMode());
    this.el.textEditPageBtn?.addEventListener('click', () => this.togglePageEditMode());
    this.el.cancelPageEditBtn?.addEventListener('click', () => this.exitPageEditMode());
    this.el.savePageEditBtn?.addEventListener('click', () => this.savePageTextEdit());
    this.el.restoreOriginalTextBtn?.addEventListener('click', () => this.restoreOriginalPageText());
    this.el.editorInput?.addEventListener('input', () => this.updateEditorWordCount());
    this.el.toggleFindReplaceBtn?.addEventListener('click', () => {
      this.el.findReplaceBar.hidden = !this.el.findReplaceBar.hidden;
      if (!this.el.findReplaceBar.hidden) this.el.editorFindInput.focus();
    });
    this.el.replaceInPageBtn?.addEventListener('click', () => this.runFindAndReplace(false));
    this.el.replaceInBookBtn?.addEventListener('click', () => this.runFindAndReplace(true));

    // In-book Search & Voice
    this.el.searchToggleBtn.addEventListener('click', () => this.toggleSearchBar());
    this.el.closeSearchBtn.addEventListener('click', () => this.closeSearchBar());
    this.el.voiceSearchBtn?.addEventListener('click', () => this.toggleInBookVoiceSearch());

    this.el.searchInput.addEventListener('input', () => {
      clearTimeout(this.searchDebounce);
      this.searchDebounce = setTimeout(() => {
        this.runInBookSearch(this.el.searchInput.value, { autoJump: true });
      }, 180);
    });

    this.el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.searchMatches.length) this.stepMatch(e.shiftKey ? -1 : 1);
        else this.runInBookSearch(this.el.searchInput.value, { autoJump: true });
      }
    });

    this.el.prevMatchBtn.addEventListener('click', () => this.stepMatch(-1));
    this.el.nextMatchBtn.addEventListener('click', () => this.stepMatch(1));
    this.el.showListBtn.addEventListener('click', () => this.openDrawer('matches'));

    // Bookmarks & Drawer
    this.el.bookmarkToggleBtn.addEventListener('click', () => this.toggleCurrentPageBookmark());
    this.el.drawerToggleBtn.addEventListener('click', () => {
      if (this.el.drawer.hidden) {
        this.openDrawer(this.searchMatches.length ? 'matches' : this.outlineItems.length ? 'toc' : 'notes');
      } else {
        this.el.drawer.hidden = true;
      }
    });
    this.el.closeDrawerBtn.addEventListener('click', () => (this.el.drawer.hidden = true));

    this.el.drawer.querySelectorAll('.drawer-tab').forEach((btn) => {
      btn.addEventListener('click', () => this.switchDrawerTab(btn.dataset.drawerTab));
    });

    // Page Navigation
    this.el.prevPageBtn.addEventListener('click', () => this.stepPage(-1));
    this.el.nextPageBtn.addEventListener('click', () => this.stepPage(1));

    this.el.pageInput.addEventListener('change', () => {
      const target = parseInt(this.el.pageInput.value, 10);
      if (!Number.isNaN(target)) this.goToPage(target);
      else this.el.pageInput.value = String(this.currentPage);
    });

    this.el.pageSlider.addEventListener('input', () => {
      const target = parseInt(this.el.pageSlider.value, 10);
      this.el.pageInput.value = String(target);
      this.el.pageMeta.textContent = `Faqja ${target} / ${this.totalPages}`;
    });
    this.el.pageSlider.addEventListener('change', () => {
      this.goToPage(parseInt(this.el.pageSlider.value, 10));
    });

    // Zoom controls
    this.el.zoomOutBtn.addEventListener('click', () => this.adjustZoom(-0.2));
    this.el.zoomInBtn.addEventListener('click', () => this.adjustZoom(0.2));
    this.el.zoomFitBtn.addEventListener('click', () => {
      this.zoomMode = 'fit';
      this.renderCurrentPage();
    });

    // Text Reader font & theme
    this.el.textFontDec.addEventListener('click', () => this.adjustTextFont(-2));
    this.el.textFontInc.addEventListener('click', () => this.adjustTextFont(2));
    this.el.textWrap.querySelectorAll('[data-rtheme]').forEach((btn) => {
      btn.addEventListener('click', () => this.setReaderTheme(btn.dataset.rtheme));
    });

    // Touch swipe left/right on Android (disabled during continuous scroll)
    this.el.stage.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        this.touchStartX = e.touches[0].clientX;
        this.touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );

    this.el.stage.addEventListener(
      'touchend',
      (e) => {
        if (
          !this.book ||
          this.scrollMode ||
          this._pinching ||
          Date.now() - (this._lastPinchEnd || 0) < 380 ||
          this.pdfDirectEditor?.active ||
          this.highlightPenActive ||
          this.isEditingPage ||
          !this.el.thumbsOverlay.hidden ||
          !this.el.selPopover.hidden ||
          (this.el.moreToolsSheet && !this.el.moreToolsSheet.hidden) ||
          (window.getSelection()?.toString()?.trim()?.length || 0) > 0 ||
          e.changedTouches.length !== 1
        ) {
          return;
        }
        // Never fight Android's 32px left/right edge-back system gesture!
        if (this.touchStartX < 32 || this.touchStartX > window.innerWidth - 32) return;
        if (this.mode === 'pdf' && this.el.stage.scrollWidth > this.el.stage.clientWidth + 24) return;
        const dx = e.changedTouches[0].clientX - this.touchStartX;
        const dy = e.changedTouches[0].clientY - this.touchStartY;
        if (Math.abs(dx) > 70 && Math.abs(dy) < 50) {
          this.stepPage(dx < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (this.el.overlay.hidden) return;
      const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        this.openSearchBar();
        return;
      }

      if (e.key === 'Escape') {
        if (!this.el.noteModal.hidden) { this.el.noteModal.hidden = true; return; }
        if (this.pdfDirectEditor?.isChooserOpen?.()) {
          this.pdfDirectEditor.hideStartChooser();
          this.el.editTextBtn?.classList.remove('active');
          return;
        }
        if (this.guardPdfEdits()) return;
        if (this.pdfDirectEditor?.isChooserOpen?.()) {
      this.pdfDirectEditor.hideStartChooser();
      this.el.editTextBtn?.classList.remove('active');
    }
    if (this.pdfDirectEditor?.active) this.pdfDirectEditor.close();
        else if (this.isEditingPage) this.exitPageEditMode();
        else if (this.immersive) this.setImmersive(false);
        else if (!this.el.thumbsOverlay.hidden) this.el.thumbsOverlay.hidden = true;
        else if (!this.el.searchBar.hidden) this.closeSearchBar();
        else if (!this.el.drawer.hidden) this.el.drawer.hidden = true;
        else this.close();
        return;
      }

      if (!inInput && !this.pdfDirectEditor?.active && !this.isEditingPage && this.el.noteModal.hidden) {
        if (
          (e.key === 'Delete' || e.key === 'Backspace') &&
          this.editingHighlightId &&
          this.el.selDeleteHighlightBtn &&
          !this.el.selDeleteHighlightBtn.hidden
        ) {
          e.preventDefault();
          const targetId = this.editingHighlightId;
          this.hideSelectionBar();
          this.deleteHighlight(targetId);
          return;
        }
      }

      if (!inInput && !this.scrollMode) {
        if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          this.stepPage(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          this.stepPage(-1);
        }
      }
    });

    // Resize refit (skip while PDF editing so Android virtual keyboard never resets live edits!)
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (this.el.overlay.hidden || this.mode !== 'pdf' || this.zoomMode !== 'fit' || this.pdfDirectEditor?.active) {
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (this.scrollMode) {
          this.scrollBuiltForKey = null;
          this.buildContinuousScrollPages();
        } else {
          this.renderCurrentPage();
        }
      }, 180);
    });
  }

  refreshBookMetadata(book) {
    if (!book) return;
    const tab = this.openTabs.find((t) => t.id === book.id);
    if (tab) tab.title = book.title;
    if (this.book && this.book.id === book.id) {
      this.book = book;
      this.el.title.textContent = book.title;
    }
    this.renderOpenTabs();
  }

  getCurrentPageSnippet() {
    const pageObj = this.pagesText.find((p) => p.page === this.currentPage);
    return pageObj?.text ? pageObj.text.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
  }

  // --- Screen Wake Lock ---
  async acquireWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLockSentinel) {
        this.wakeLockSentinel = await navigator.wakeLock.request('screen');
        this.wakeLockSentinel.addEventListener('release', () => {
          this.wakeLockSentinel = null;
        });
      }
    } catch {
      // Wake lock is best-effort
    }
  }

  releaseWakeLock() {
    if (this.wakeLockSentinel) {
      this.wakeLockSentinel.release().catch(() => {});
      this.wakeLockSentinel = null;
    }
  }

  setImmersive(active) {
    this.immersive = Boolean(active);
    this.el.overlay.classList.toggle('immersive', this.immersive);
    this.el.immersiveExitPill.hidden = !this.immersive;
    this.el.immersiveExitPill.classList.remove('faded');
    this.el.immersiveBtn.classList.toggle('active', this.immersive);
    this.syncStageImmersiveTheme();

    clearTimeout(this._exitFadeTimer);
    if (this.immersive) {
      // Request native browser/Android fullscreen if supported (hides status/address bar)
      if (!document.fullscreenElement && this.el.overlay.requestFullscreen) {
        this.el.overlay.requestFullscreen().catch(() => {});
      }
      // Gently fade the corner exit pill after 2.2s so the page is 100% unobstructed
      this._exitFadeTimer = setTimeout(() => {
        if (this.immersive) this.el.immersiveExitPill.classList.add('faded');
      }, 2200);
    } else if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }

    if (this.mode === 'pdf') {
      this.zoomMode = 'fit';
      setTimeout(() => {
        if (this.scrollMode) {
          this.scrollBuiltForKey = null;
          this.buildContinuousScrollPages();
        } else {
          this.renderCurrentPage();
        }
      }, 60);
    }
  }

  syncStageImmersiveTheme() {
    const settings = this.callbacks.getSettings();
    const theme =
      this.mode === 'pdf'
        ? settings.pdfColorMode || 'normal'
        : settings.readerTheme === 'dark'
        ? 'dark'
        : settings.readerTheme === 'sepia'
        ? 'sepia'
        : 'normal';
    this.el.stage.dataset.stageTheme = theme;
  }

  updateBackJumpPill() {
    if (!this.jumpHistory.length) {
      this.el.backJumpPill.hidden = true;
      return;
    }
    const last = this.jumpHistory[this.jumpHistory.length - 1];
    this.el.backJumpPill.textContent = `↩ Kthehu te fq. ${last}`;
    this.el.backJumpPill.hidden = false;
  }

  // --- PDF Night / Sepia Mode ---
  applyPdfColorMode(mode) {
    const valid = PDF_THEMES.includes(mode) ? mode : 'normal';
    this.el.pdfWrap.dataset.pdfTheme = valid;
    this.el.scrollWrap.dataset.pdfTheme = valid;
    this.el.pdfThemeBtn.querySelector('span').textContent = PDF_THEME_LABELS[valid];
    this.el.pdfThemeBtn.classList.toggle('active', valid !== 'normal');
    this.syncStageImmersiveTheme();
  }

  cyclePdfColorMode() {
    const settings = this.callbacks.getSettings();
    const cur = settings.pdfColorMode || 'normal';
    const next = PDF_THEMES[(PDF_THEMES.indexOf(cur) + 1) % PDF_THEMES.length];
    settings.pdfColorMode = next;
    this.callbacks.saveSettings(settings);
    this.applyPdfColorMode(next);
  }

  // --- Continuous Vertical Scroll Mode ---
  toggleScrollMode() {
    if (this.guardPdfEdits()) return;
    if (!this.pdfDoc) {
      this.callbacks.notify('Scroll i vazhdueshëm kërkon skedarin PDF.', 'info');
      return;
    }
    if (this.mode !== 'pdf') this.setMode('pdf');
    this.scrollMode = !this.scrollMode;
    this.el.scrollModeBtn.classList.toggle('active', this.scrollMode);
    this.el.pdfWrap.hidden = this.scrollMode;
    this.el.scrollWrap.hidden = !this.scrollMode;

    if (this.scrollMode) {
      this.buildContinuousScrollPages();
    } else {
      this.renderCurrentPage();
    }
  }

  async buildContinuousScrollPages() {
    if (!this.pdfDoc || !this.book) return;
    const isPhone = window.innerWidth <= 820;
    const availW = this.immersive
      ? isPhone
        ? this.el.stage.clientWidth
        : Math.min(this.el.stage.clientWidth, 1080)
      : Math.max(280, Math.min(this.el.stage.clientWidth - 28, 920));
    const key = `${this.book.id}-${Math.round(availW)}-${this.scale.toFixed(2)}-${this.zoomMode}-${this.immersive}`;
    if (this.scrollBuiltForKey !== key) {
      if (this.scrollRenderObserver) this.scrollRenderObserver.disconnect();
      if (this.scrollPageObserver) this.scrollPageObserver.disconnect();
      this.el.scrollWrap.innerHTML = '';
      this.scrollBuiltForKey = key;

      const firstPage = await this.pdfDoc.getPage(1);
      const vp1 = firstPage.getViewport({ scale: 1 });
      const effectiveScale =
        this.zoomMode === 'fit' ? Math.max(0.5, Math.min(2.2, availW / vp1.width)) : this.scale;
      const slotW = Math.floor(vp1.width * effectiveScale);
      const slotH = Math.floor(vp1.height * effectiveScale);

      this.scrollRenderObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const slot = entry.target;
            if (slot.dataset.rendered === '1') continue;
            slot.dataset.rendered = '1';
            const pNum = parseInt(slot.dataset.page, 10);
            const canvas = slot.querySelector('canvas');
            const hlLayer = slot.querySelector('.pdf-highlight-layer');
            const txtLayer = slot.querySelector('.pdf-text-layer');
            if (this.pdfDoc && canvas) {
              renderPdfPage(this.pdfDoc, pNum, canvas, { scale: effectiveScale })
                .then((res) => {
                  if (txtLayer) renderPdfTextLayer(res.textContent, res.viewport, txtLayer, res.cropTransform);
                  if (hlLayer) this.renderHighlightsIntoLayer(hlLayer, pNum, res.textContent, res.viewport, res.cropTransform);
                })
                .catch(() => {});
            }
          }
        },
        { root: this.el.stage, rootMargin: '600px 0px' }
      );

      this.scrollPageObserver = new IntersectionObserver(
        (entries) => {
          let best = null;
          for (const entry of entries) {
            if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
              best = entry;
            }
          }
          if (best) {
            const pNum = parseInt(best.target.dataset.page, 10);
            if (pNum && pNum !== this.currentPage) {
              this.currentPage = pNum;
              this.updatePageUi();
              this.callbacks.onProgressChange(this.book.id, pNum);
            }
          }
        },
        { root: this.el.stage, threshold: [0.35, 0.6] }
      );

      const frag = document.createDocumentFragment();
      for (let p = 1; p <= this.totalPages; p++) {
        const slot = document.createElement('div');
        slot.className = 'scroll-page-slot pdf-page-frame';
        slot.dataset.page = String(p);
        slot.style.width = `${slotW}px`;
        slot.style.minHeight = `${slotH}px`;
        slot.innerHTML = `<canvas></canvas><div class="pdf-highlight-layer"></div><div class="pdf-text-layer"></div><span class="scroll-page-badge">${p} / ${this.totalPages}</span>`;
        this.scrollRenderObserver.observe(slot);
        this.scrollPageObserver.observe(slot);
        frag.appendChild(slot);
      }
      this.el.scrollWrap.appendChild(frag);
    }

    const targetSlot = this.el.scrollWrap.querySelector(`[data-page="${this.currentPage}"]`);
    if (targetSlot) targetSlot.scrollIntoView({ behavior: 'instant', block: 'start' });
  }

  // --- Open / Close Reader ---
  guardPdfEdits() {
    const editor = this.pdfDirectEditor;
    if (!editor?.active || editor.applyingSavedPdf) return false;
    if (editor.activeBlockState) editor.syncBlockStateFromDom(editor.activeBlockState, false);
    if (!editor.getChangedCount()) return false;
    editor.el.feedback.hidden = false;
    editor.el.feedback.setAttribute('role', 'alert');
    editor.el.feedback.textContent = 'Ke ndryshime të paruajtura në PDF. Përdor “Ruaj në PDF” për t’i mbajtur ose “Hidh ndryshimet” për t’i hequr para se të vazhdosh.';
    return true;
  }

  async open(book, options = {}) {
    if (this.guardPdfEdits()) return false;
    const { page = null, query = '', pageMatchIdx = 0 } = options;
    const settings = this.callbacks.getSettings();

    this.tts.stop(true);
    if (this.pdfDirectEditor?.isChooserOpen?.()) {
      this.pdfDirectEditor.hideStartChooser();
      this.el.editTextBtn?.classList.remove('active');
    }
    if (this.pdfDirectEditor?.active) this.pdfDirectEditor.close();
    if (this.highlightPenActive) this.toggleHighlightPen(false);
    if (this.isEditingPage) this.exitPageEditMode();
    if (this.book) {
      const prevTab = this.openTabs.find((t) => t.id === this.book.id);
      if (prevTab) prevTab.page = this.currentPage;
    }

    this.book = book;
    this.mode = settings.readerMode || 'pdf';
    this.autoCrop = settings.pdfAutoCrop ?? (window.innerWidth <= 820);
    this.scrollMode = false;
    this.el.scrollModeBtn.classList.remove('active');
    this.el.scrollWrap.hidden = true;
    this.scrollBuiltForKey = null;
    this.zoomMode = 'fit';
    this.spreadHalf = 'left';
    this.jumpHistory = [];
    this.updateBackJumpPill();
    this.setImmersive(false);
    this.thumbsBuiltForBookId = null;
    this.el.thumbsOverlay.hidden = true;
    this.el.selPopover.hidden = true;
    this.outlineItems = [];

    const existingTab = this.openTabs.find((t) => t.id === book.id);
    const desiredPage = page || existingTab?.page || book.lastReadPage || 1;
    this.currentPage = Math.max(1, Math.min(desiredPage, book.pageCount || 1));
    this.totalPages = book.pageCount || 1;

    if (!existingTab) {
      this.openTabs.push({ id: book.id, title: book.title, page: this.currentPage });
      if (this.openTabs.length > 6) this.openTabs.shift();
    } else {
      existingTab.title = book.title;
      existingTab.page = this.currentPage;
    }

    this.searchQuery = '';
    this.searchMatches = [];
    this.searchCountsByPage = new Map();
    this.activeMatchIdx = -1;

    this.el.title.textContent = book.title;
    this.el.totalPagesSpan.textContent = String(this.totalPages);
    this.el.pageSlider.max = String(this.totalPages);
    this.el.drawer.hidden = true;
    this.el.searchBar.hidden = true;
    this.el.searchInput.value = '';
    this.el.matchCounter.textContent = '';
    this.renderSearchHeatmap();
    this.renderOpenTabs();

    this.el.overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    try {
      history.pushState({ librotekaLayer: true }, '');
    } catch {
      // ignore in restricted contexts
    }
    this.acquireWakeLock();
    this.callbacks.onBookOpened?.(book.id);

    this.applyTextReaderPrefs(settings);
    this.applyPdfColorMode(settings.pdfColorMode || 'normal');
    this.el.tapZonesBtn?.classList.toggle('active', settings.tapZonesEnabled !== false);
    this.updateModeButtons();
    this.updateBookmarkIcon();
    this.renderBookmarksDrawer();
    this.renderNotesDrawer();
    this.renderFlashcardsDrawer();
    this.renderTocDrawer();

    this.pagesText = (await this.callbacks.getBookPages(book)) || [];

    this.showLoading('Duke ngarkuar skedarin PDF...');
    try {
      if (this.pdfDoc) {
        await this.pdfDoc.destroy();
        this.pdfDoc = null;
      }

      const buffer = await this.callbacks.getPdfBuffer(book, (msg) => this.showLoading(msg));
      if (buffer) {
        this.pdfDoc = await loadPdfDocument(buffer);
        this.totalPages = this.pdfDoc.numPages;
        this.el.totalPagesSpan.textContent = String(this.totalPages);
        this.el.pageSlider.max = String(this.totalPages);
        if (this.currentPage > this.totalPages) this.currentPage = this.totalPages;

        // Extract Table of Contents asynchronously
        extractPdfOutline(this.pdfDoc).then((items) => {
          this.outlineItems = items;
          this.renderTocDrawer();
        });
      } else if (this.pagesText.length) {
        this.mode = 'text';
        this.updateModeButtons();
      }
    } catch (err) {
      console.error(err);
      this.callbacks.notify(`Nuk u hap PDF: ${err.message}`, 'error');
      if (this.pagesText.length) {
        this.mode = 'text';
        this.updateModeButtons();
      }
    } finally {
      this.hideLoading();
    }

    if (query && query.trim()) {
      this.el.searchBar.hidden = false;
      this.el.searchToggleBtn.classList.add('active');
      this.el.searchInput.value = query.trim();
      this.runInBookSearch(query.trim(), {
        autoJump: false,
        targetPage: this.currentPage,
        targetPageMatchIdx: pageMatchIdx,
      });
    } else {
      this.el.searchToggleBtn.classList.remove('active');
    }

    await this.renderCurrentPage();
  }

  async close() {
    if (this.guardPdfEdits()) return false;
    this.hideMarkerSelectionPreview();
    this.closeNotesPreviewModal();
    if (this.pdfDirectEditor?.isChooserOpen?.()) {
      this.pdfDirectEditor.hideStartChooser();
      this.el.editTextBtn?.classList.remove('active');
    }
    if (this.pdfDirectEditor?.active) this.pdfDirectEditor.close();
    if (this.highlightPenActive) this.toggleHighlightPen(false);
    if (this.isEditingPage) this.exitPageEditMode();
    this.hideSelectionBar();
    this.tts.stop();
    this.timer.pause();
    this.releaseWakeLock();
    this.setImmersive(false);
    this.el.overlay.hidden = true;
    this.el.thumbsOverlay.hidden = true;
    this.el.selPopover.hidden = true;
    document.body.style.overflow = '';
    if (this.voiceRec) {
      try {
        this.voiceRec.stop();
      } catch {
        // ignore
      }
    }
    if (this.callbacks.onCloseSplitScreen) await this.callbacks.onCloseSplitScreen();
    if (this.pdfDoc) {
      try {
        await this.pdfDoc.destroy();
      } catch {
        // ignore
      }
      this.pdfDoc = null;
    }
    this.book = null;
  }

  // --- Native-App Selection Action Bar & 1-Finger PDF Marker Tool ---
  showMarkerSelectionPreview(words) {
    const preview = document.getElementById('readerSelectionPreview');
    if (!preview || !words?.length) return;
    const previewText = this.joinMarkerWordBoxes(words).replace(/\s+/g, ' ');
    preview.textContent = `${words.length} fjalë · ${previewText.length > 150 ? previewText.slice(0, 147) + '…' : previewText}`;
    preview.style.top = `${Math.max(8, this.el.stage.getBoundingClientRect().top + 8)}px`;
    preview.hidden = false;
  }

  hideMarkerSelectionPreview() {
    const preview = document.getElementById('readerSelectionPreview');
    if (preview) preview.hidden = true;
  }

  showSelectionBar(text, anchorRect = null, existingHighlightId = null, existingColor = null) {
    if (!text) return;
    this.selectedTextCache = text;
    this.editingHighlightId = existingHighlightId;

    const singleLine = text.replace(/\s+/g, ' ').trim();
    const short = singleLine.length > 56 ? `${singleLine.slice(0, 56)}…` : singleLine;
    if (this.el.selSnippetText) this.el.selSnippetText.textContent = `"${short}"`;
    if (this.el.selSnippetRow) this.el.selSnippetRow.hidden = false;
    if (this.el.selDeleteHighlightBtn) this.el.selDeleteHighlightBtn.hidden = !existingHighlightId;

    this.el.selPopover.querySelectorAll('[data-hl-color]').forEach((d) => {
      d.classList.toggle('active', Boolean(existingColor && d.dataset.hlColor === existingColor));
    });
    if (this.el.selCustomColorWrap && this.el.selCustomColor) {
      const isHex = /^#[0-9a-f]{6}$/i.test(existingColor || '');
      this.el.selCustomColorWrap.classList.toggle('active', isHex);
      if (isHex) {
        this.el.selCustomColor.value = existingColor;
        this.el.selCustomColorWrap.style.background = existingColor;
      } else {
        this.el.selCustomColorWrap.style.background = '';
      }
    }

    const isMobileLike =
      window.innerWidth <= 820 ||
      Boolean(window.matchMedia?.('(pointer: coarse)')?.matches) ||
      this.highlightPenActive;

    this.el.selPopover.hidden = false;

    if (isMobileLike || !anchorRect) {
      // Bottom-docked native-app bar -> ZERO overlap with Android's top Copy/Share menu!
      this.el.selPopover.classList.add('mobile-dock');
      this.el.selPopover.style.left = '';
      this.el.selPopover.style.top = '';
    } else {
      this.el.selPopover.classList.remove('mobile-dock');
      const popW = this.el.selPopover.offsetWidth || 310;
      const popH = this.el.selPopover.offsetHeight || 76;
      const left = Math.max(10, Math.min(window.innerWidth - popW - 10, anchorRect.left + anchorRect.width / 2 - popW / 2));
      // Prefer placing BELOW selection if near top, else cleanly above
      let top = anchorRect.bottom + 10;
      if (top + popH > window.innerHeight - 64) {
        top = Math.max(58, anchorRect.top - popH - 10);
      }
      this.el.selPopover.style.left = `${left}px`;
      this.el.selPopover.style.top = `${top}px`;
    }
  }

  hideSelectionBar() {
    this.editingHighlightId = null;
    if (this.el.selPopover) {
      this.el.selPopover.hidden = true;
      this.el.selPopover.classList.remove('mobile-dock');
    }
    if (this.el.selDeleteHighlightBtn) this.el.selDeleteHighlightBtn.hidden = true;
  }

  toggleHighlightPen(forceState = null) {
    if (this.guardPdfEdits()) return;
    if (!this.book) return;
    const next = forceState === null ? !this.highlightPenActive : Boolean(forceState);
    if (next && this.mode !== 'pdf') {
      if (this.pdfDoc) this.setMode('pdf');
      else {
        this.callbacks.notify('Selekto direkt tekstin në Pamjen Tekst për ta theksuar.', 'info');
        return;
      }
    }

    this.highlightPenActive = next;
    this.el.highlightPenBtn?.classList.toggle('active', next);
    if (this.el.markerToolbar) this.el.markerToolbar.hidden = !next;
    if (this.el.pdfMarkerLayer) {
      this.el.pdfMarkerLayer.hidden = !next;
      this.el.pdfMarkerLayer.innerHTML = '';
    }

    if (next) {
      if (this.pdfDirectEditor?.isChooserOpen?.()) {
      this.pdfDirectEditor.hideStartChooser();
      this.el.editTextBtn?.classList.remove('active');
    }
    if (this.pdfDirectEditor?.active) this.pdfDirectEditor.close();
      if (this.immersive) this.setImmersive(false);
      if (this.scrollMode) this.toggleScrollMode();
      window.getSelection()?.removeAllRanges();
      this.hideSelectionBar();
      this.setMarkerEraserMode(false);
      this.updateHighlightUndoBtn();
      this.buildMarkerWordBoxes();
    } else {
      this.setMarkerEraserMode(false);
      this.markerWordBoxes = [];
      this.hideSelectionBar();
    }
  }

  buildMarkerWordBoxes(force = false) {
    this.markerWordBoxes = [];
    const layer = this.el.pdfMarkerLayer;
    if ((!force && !this.highlightPenActive) || !this.lastTextContent || !this.lastViewport) return;

    const vp = this.lastViewport;
    const crop = this.lastCropTransform;
    const offX = crop?.offsetX || 0;
    const offY = crop?.offsetY || 0;
    const maxW = crop?.displayWidth || vp.width;
    const maxH = crop?.displayHeight || vp.height;

    if (layer) {
      layer.style.width = `${Math.floor(maxW)}px`;
      layer.style.height = `${Math.floor(maxH)}px`;
    }

    const mCanvas = this._markerMeasureCanvas || (this._markerMeasureCanvas = document.createElement('canvas'));
    const mCtx = mCanvas.getContext('2d');
    const vt = vp.transform;

    const multiply = (a, b) => [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5],
    ];

    const words = [];
    const textLayerRect = this.el.pdfTextLayer.getBoundingClientRect();
    const textSpans = new Map([...this.el.pdfTextLayer.querySelectorAll('[data-pdf-item-index]')].map((span) => [Number(span.dataset.pdfItemIndex), span]));
    const visibleTC = filterOccludedTextContent(this.lastTextContent, vp);
    const textItems = visibleTC.items || [];
    for (let itemIndex = 0; itemIndex < textItems.length; itemIndex++) {
      const item = textItems[itemIndex];
      const str = item.str;
      if (typeof str !== 'string' || !str.trim()) continue;
      const tx = multiply(vt, item.transform);
      const fontH = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12;
      const style = this.lastTextContent.styles?.[item.fontName] || {};
      const ascent = typeof style.ascent === 'number' ? Math.max(0.72, Math.min(0.85, style.ascent)) : 0.84;
      const descent = typeof style.descent === 'number' ? Math.max(-0.19, Math.min(-0.1, style.descent)) : -0.18;
      const itemLeft = tx[4] - offX;
      const itemTop = tx[5] - fontH * ascent - offY;
      const itemH = fontH * (ascent - descent);
      const totalW = Math.max((item.width || 0) * vp.scale, 6);

      const family = style.fontFamily || 'sans-serif';
      mCtx.font = `${fontH}px ${family}`;
      const fullMeasured = mCtx.measureText(str).width || 1;
      const scaleRatio = totalW / fullMeasured;

      const tokenRe = /\S+/g;
      let m;
      while ((m = tokenRe.exec(str))) {
        const wText = m[0];
        const preW = mCtx.measureText(str.slice(0, m.index)).width * scaleRatio;
        const wordW = Math.max(6, mCtx.measureText(wText).width * scaleRatio);
        let left = itemLeft + preW;
        const top = itemTop;
        let width = wordW;
        const height = itemH;
        const textNode = textSpans.get(itemIndex)?.firstChild;
        if (textNode?.nodeType === Node.TEXT_NODE && textNode.length >= m.index + wText.length) {
          const range = document.createRange();
          range.setStart(textNode, m.index);
          range.setEnd(textNode, m.index + wText.length);
          const bounds = range.getBoundingClientRect();
          if (bounds.width > 0 && bounds.height > 0) {
            const bLeft = bounds.left - textLayerRect.left;
            if (Math.abs(bLeft - left) <= Math.max(6, fontH * 0.6)) {
              left = bLeft;
              width = bounds.width;
            }
          }
        }
        if (left + width < 0 || left > maxW || top + height < 0 || top > maxH) continue;
        words.push({
          text: wText,
          itemIndex,
          spaceBefore: m.index > 0 && /\s/.test(str[m.index - 1]),
          spaceAfter: /\s/.test(str[m.index + wText.length] || '') || Boolean(item.hasEOL),
          left,
          top,
          width,
          height,
          cx: left + width / 2,
          cy: top + height / 2,
        });
      }
    }

    // Sort with 100% transitive visual line clustering (attaching raised superscripts to their true line)
    // and merge kerning-split fragments without ever scrambling reading order!
    this.markerWordBoxes = mergeMarkerFragments(orderPdfWordBoxes(words));
  }

  extractCleanPdfSelectionText(selection, fallbackRaw = '') {
    const fallback = cleanContinuousQuoteText(fallbackRaw || selection?.toString() || '');
    if (!selection?.rangeCount || !this.el.pdfTextLayer || !this.lastTextContent || !this.lastViewport) {
      return fallback;
    }
    try {
      if (!this.markerWordBoxes.length) this.buildMarkerWordBoxes(true);
      if (!this.markerWordBoxes.length) return fallback;

      const layerRect = this.el.pdfTextLayer.getBoundingClientRect();
      const selRects = Array.from(selection.getRangeAt(0).getClientRects())
        .map((r) => ({
          left: r.left - layerRect.left,
          top: r.top - layerRect.top,
          right: r.right - layerRect.left,
          bottom: r.bottom - layerRect.top,
          width: r.width,
          height: r.height,
        }))
        .filter((r) => r.width >= 2 && r.height >= 3);
      if (!selRects.length) return fallback;

      const matched = [];
      for (const w of this.markerWordBoxes) {
        const wArea = Math.max(1, w.width * w.height);
        let hit = false;
        for (const sr of selRects) {
          const ix = Math.max(0, Math.min(w.left + w.width, sr.right) - Math.max(w.left, sr.left));
          const iy = Math.max(0, Math.min(w.top + w.height, sr.bottom) - Math.max(w.top, sr.top));
          const inter = ix * iy;
          if (inter / wArea >= 0.48 || (w.cx >= sr.left && w.cx <= sr.right && w.cy >= sr.top && w.cy <= sr.bottom)) {
            hit = true;
            break;
          }
        }
        if (hit) matched.push(w);
      }

      if (!matched.length) return fallback;
      const joined = joinOrderedWordBoxes(matched);
      if (!joined) return fallback;

      // Verify compact alphanumerics match closely so mid-word partial selections still stay exact
      const compact = (s) =>
        String(s || '')
          .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch)))
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '');
      const cJoined = compact(joined);
      const cFallback = compact(fallback);
      if (cJoined && cFallback && (cJoined === cFallback || Math.abs(cJoined.length - cFallback.length) <= 2)) {
        return joined;
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  captureSelectionRectsFrac(selection) {
    if (!selection?.rangeCount || !this.lastViewport || !this.el.pdfTextLayer) return null;
    try {
      const layerRect = this.el.pdfTextLayer.getBoundingClientRect();
      const vp = this.lastViewport;
      const offX = this.lastCropTransform?.offsetX || 0;
      const offY = this.lastCropTransform?.offsetY || 0;
      if (!vp.width || !vp.height) return null;

      const rawRects = Array.from(selection.getRangeAt(0).getClientRects())
        .map((r) => ({
          left: r.left - layerRect.left + offX,
          top: r.top - layerRect.top + offY,
          width: r.width,
          height: r.height,
        }))
        .filter((r) => r.width >= 3 && r.height >= 4 && r.width < vp.width * 0.96);

      if (!rawRects.length) return null;
      return this.mergeBoxesToRectsFrac(rawRects, vp.width, vp.height);
    } catch {
      return null;
    }
  }

  joinMarkerWordBoxes(selectedWords) {
    return joinOrderedWordBoxes(selectedWords);
  }

  wordBoxesToRectsFrac(selectedWords) {
    if (!selectedWords?.length || !this.lastViewport) return null;
    const vp = this.lastViewport;
    const offX = this.lastCropTransform?.offsetX || 0;
    const offY = this.lastCropTransform?.offsetY || 0;
    if (!vp.width || !vp.height) return null;
    const raw = selectedWords.map((w) => ({
      left: w.left + offX,
      top: w.top + offY,
      width: w.width,
      height: w.height,
    }));
    return this.mergeBoxesToRectsFrac(raw, vp.width, vp.height);
  }

  mergeBoxesToRectsFrac(boxes, vpW, vpH) {
    const sorted = [...boxes].sort((a, b) => {
      if (Math.abs(a.top - b.top) > Math.min(a.height, b.height) * 0.45) return a.top - b.top;
      return a.left - b.left;
    });
    const merged = [];
    for (const b of sorted) {
      const prev = merged[merged.length - 1];
      // Merge ONLY across a normal single word space; NEVER bridge across wide empty spaces, margins, or columns!
      const sameLine =
        prev &&
        Math.abs(prev.top - b.top) <= Math.min(prev.height, b.height) * 0.42 &&
        b.left <= prev.left + prev.width + Math.max(prev.height, b.height) * 0.55 &&
        b.left >= prev.left - 2;
      if (sameLine) {
        const right = Math.max(prev.left + prev.width, b.left + b.width);
        const bot = Math.max(prev.top + prev.height, b.top + b.height);
        prev.left = Math.min(prev.left, b.left);
        prev.top = Math.min(prev.top, b.top);
        prev.width = right - prev.left;
        prev.height = bot - prev.top;
      } else {
        merged.push({ ...b });
      }
    }
    return merged.map((r) => ({
      x: Math.round((r.left / vpW) * 10000) / 10000,
      y: Math.round((r.top / vpH) * 10000) / 10000,
      w: Math.round((r.width / vpW) * 10000) / 10000,
      h: Math.round((r.height / vpH) * 10000) / 10000,
    }));
  }

  bindMarkerLayerGestures() {
    const layer = this.el.pdfMarkerLayer;
    if (!layer) return;

    const findNearestWordIdx = (x, y) => {
      const words = this.markerWordBoxes;
      if (!words.length) return -1;
      let bestIdx = -1;
      let bestScore = Infinity;

      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const dx = x < w.left ? w.left - x : x > w.left + w.width ? x - (w.left + w.width) : 0;
        const dy = y < w.top ? w.top - y : y > w.top + w.height ? y - (w.top + w.height) : 0;
        // Weight vertical distance stronger so finger stays locked on the touched line
        const score = dx + dy * 2.6;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      return bestScore <= 46 ? bestIdx : -1;
    };

    const renderLiveRange = (idxA, idxB) => {
      layer.innerHTML = '';
      if (idxA < 0 || idxB < 0) return;
      const lo = Math.min(idxA, idxB);
      const hi = Math.max(idxA, idxB);
      const frag = document.createDocumentFragment();
      for (let i = lo; i <= hi; i++) {
        const w = this.markerWordBoxes[i];
        const d = document.createElement('div');
        if (this.markerEraserMode) {
          d.className = 'pdf-marker-live is-eraser';
        } else {
          const col = this.markerColor || 'yellow';
          if (/^#[0-9a-f]{6}$/i.test(col)) {
            const r = parseInt(col.slice(1, 3), 16);
            const g = parseInt(col.slice(3, 5), 16);
            const b = parseInt(col.slice(5, 7), 16);
            d.className = 'pdf-marker-live';
            d.style.background = `rgba(${r}, ${g}, ${b}, 0.48)`;
          } else {
            d.className = `pdf-marker-live hl-${col}`;
          }
        }
        d.style.left = `${w.left.toFixed(1)}px`;
        d.style.top = `${w.top.toFixed(1)}px`;
        d.style.width = `${w.width.toFixed(1)}px`;
        d.style.height = `${w.height.toFixed(1)}px`;
        frag.appendChild(d);
      }
      layer.appendChild(frag);
      this.showMarkerSelectionPreview(this.markerWordBoxes.slice(lo, hi + 1));
    };

    let dragging = false;
    let startIdx = -1;
    let curIdx = -1;
    let dragPointerId = null;

    layer.addEventListener('pointerdown', (e) => {
      if (!this.highlightPenActive) return;
      if (!e.isPrimary) {
        dragging = false;
        layer.innerHTML = '';
        this.hideMarkerSelectionPreview();
        return;
      }
      if (e.button !== 0) return;
      if (!this.markerWordBoxes.length) this.buildMarkerWordBoxes();
      const rect = layer.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = findNearestWordIdx(x, y);
      if (hit === -1) return;

      e.preventDefault();
      e.stopPropagation();
      try {
        layer.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragging = true;
      dragPointerId = e.pointerId;
      startIdx = hit;
      curIdx = hit;
      this.hideSelectionBar();
      renderLiveRange(startIdx, curIdx);
    });

    layer.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== dragPointerId) return;
      e.preventDefault();
      const rect = layer.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = findNearestWordIdx(x, y);
      if (hit !== -1 && hit !== curIdx) {
        curIdx = hit;
        renderLiveRange(startIdx, curIdx);
      }
    });

    const finishSwipe = async (e) => {
      if (!dragging || e.pointerId !== dragPointerId) return;
      this.hideMarkerSelectionPreview();
      dragging = false;
      try {
        layer.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const lo = Math.min(startIdx, curIdx);
      const hi = Math.max(startIdx, curIdx);
      layer.innerHTML = '';
      if (lo < 0 || hi < 0 || !this.markerWordBoxes.length) return;

      const selectedWords = this.markerWordBoxes.slice(lo, hi + 1);
      const quote = this.joinMarkerWordBoxes(selectedWords);
      if (!quote) return;
      const rectsFrac = this.wordBoxesToRectsFrac(selectedWords);

      if (this.markerEraserMode) {
        await this.eraseHighlightsInRectsFrac(rectsFrac, quote);
        return;
      }

      const saved = await this.saveHighlightDirect(quote, '', this.markerColor || 'yellow', rectsFrac);
      if (saved) {
        this.showSelectionBar(saved.quote || quote, null, saved.id, saved.color);
      } else {
        // If already highlighted with same color, surface its action bar so the user can tap "↩ Kthe" to remove it!
        const hit = this.findOverlappingHighlight(this.currentPage, quote, rectsFrac);
        if (hit?.highlight) {
          this.showSelectionBar(hit.highlight.quote || quote, null, hit.highlight.id, hit.highlight.color);
        }
      }
    };

    layer.addEventListener('pointerup', finishSwipe);
    layer.addEventListener('pointercancel', () => {
      this.hideMarkerSelectionPreview();
      dragging = false;
      layer.innerHTML = '';
    });
  }

  /**
   * Native-App Long-Press (320ms) + Slide-to-Highlight on Touch Devices (ZERO Android OS Copy/Share popup!):
   * Holding a finger on any word on the PDF activates Libroteka's own smooth word-snapping highlighter
   * with gentle haptic feedback, even when "🖍 Thekso" mode is OFF!
   */
  bindTouchLongPressHighlight() {
    const textLayer = this.el.pdfTextLayer;
    const markerLayer = this.el.pdfMarkerLayer;
    if (!textLayer || !markerLayer) return;

    let holdTimer = null;
    let activeDrag = false;
    let startX = 0;
    let startY = 0;
    let startIdx = -1;
    let curIdx = -1;

    const findNearest = (x, y) => {
      const words = this.markerWordBoxes;
      if (!words.length) return -1;
      let best = -1;
      let bestScore = Infinity;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const dx = x < w.left ? w.left - x : x > w.left + w.width ? x - (w.left + w.width) : 0;
        const dy = y < w.top ? w.top - y : y > w.top + w.height ? y - (w.top + w.height) : 0;
        const score = dx + dy * 2.6;
        if (score < bestScore) {
          bestScore = score;
          best = i;
        }
      }
      return bestScore <= 48 ? best : -1;
    };

    const paintRange = (idxA, idxB) => {
      markerLayer.hidden = false;
      markerLayer.innerHTML = '';
      if (idxA < 0 || idxB < 0) return;
      const lo = Math.min(idxA, idxB);
      const hi = Math.max(idxA, idxB);
      const col = this.markerColor || 'yellow';
      const frag = document.createDocumentFragment();
      for (let i = lo; i <= hi; i++) {
        const w = this.markerWordBoxes[i];
        const d = document.createElement('div');
        if (/^#[0-9a-f]{6}$/i.test(col)) {
          const r = parseInt(col.slice(1, 3), 16);
          const g = parseInt(col.slice(3, 5), 16);
          const b = parseInt(col.slice(5, 7), 16);
          d.className = 'pdf-marker-live';
          d.style.background = `rgba(${r}, ${g}, ${b}, 0.48)`;
        } else {
          d.className = `pdf-marker-live hl-${col}`;
        }
        d.style.left = `${w.left.toFixed(1)}px`;
        d.style.top = `${w.top.toFixed(1)}px`;
        d.style.width = `${w.width.toFixed(1)}px`;
        d.style.height = `${w.height.toFixed(1)}px`;
        frag.appendChild(d);
      }
      markerLayer.appendChild(frag);
      this.showMarkerSelectionPreview(this.markerWordBoxes.slice(lo, hi + 1));
    };

    const cancelHold = () => {
      clearTimeout(holdTimer);
      holdTimer = null;
    };

    const cancelTouchSelection = () => {
      cancelHold();
      activeDrag = false;
      markerLayer.innerHTML = '';
      this.hideMarkerSelectionPreview();
      if (!this.highlightPenActive) markerLayer.hidden = true;
    };

    textLayer.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) {
          cancelTouchSelection();
          return;
        }
        if (
          this.mode !== 'pdf' ||
          this.highlightPenActive ||
          this.pdfDirectEditor?.active ||
          e.touches.length !== 1
        ) {
          return;
        }
        const t = e.touches[0];
        startX = t.clientX;
        startY = t.clientY;
        activeDrag = false;
        cancelHold();

        holdTimer = setTimeout(() => {
          holdTimer = null;
          if (this.mode !== 'pdf' || this.pdfDirectEditor?.active || this.highlightPenActive) return;
          if (!this.markerWordBoxes.length) {
            // Temporarily build word boxes even when marker toolbar is hidden
            const prevPen = this.highlightPenActive;
            this.highlightPenActive = true;
            this.buildMarkerWordBoxes();
            this.highlightPenActive = prevPen;
          }
          const rect = textLayer.getBoundingClientRect();
          const hit = findNearest(startX - rect.left, startY - rect.top);
          if (hit === -1) return;

          activeDrag = true;
          startIdx = hit;
          curIdx = hit;
          window.getSelection()?.removeAllRanges();
          navigator.vibrate?.(18);
          this.hideSelectionBar();
          paintRange(startIdx, curIdx);
        }, 320);
      },
      { passive: true }
    );

    textLayer.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length !== 1) {
          cancelTouchSelection();
          return;
        }
        const t = e.touches[0];
        if (!activeDrag) {
          if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) cancelHold();
          return;
        }
        e.preventDefault();
        const rect = textLayer.getBoundingClientRect();
        const hit = findNearest(t.clientX - rect.left, t.clientY - rect.top);
        if (hit !== -1 && hit !== curIdx) {
          curIdx = hit;
          paintRange(startIdx, curIdx);
        }
      },
      { passive: false }
    );

    const endTouch = async () => {
      cancelHold();
      this.hideMarkerSelectionPreview();
      if (!activeDrag) return;
      activeDrag = false;
      const lo = Math.min(startIdx, curIdx);
      const hi = Math.max(startIdx, curIdx);
      markerLayer.innerHTML = '';
      if (!this.highlightPenActive) markerLayer.hidden = true;
      if (lo < 0 || hi < 0 || !this.markerWordBoxes.length) return;

      const selectedWords = this.markerWordBoxes.slice(lo, hi + 1);
      const quote = this.joinMarkerWordBoxes(selectedWords);
      if (!quote) return;
      const rectsFrac = this.wordBoxesToRectsFrac(selectedWords);
      const saved = await this.saveHighlightDirect(quote, '', this.markerColor || 'yellow', rectsFrac);
      if (saved) {
        this.showSelectionBar(saved.quote || quote, null, saved.id, saved.color);
      }
    };

    textLayer.addEventListener('touchend', endTouch, { passive: true });
    textLayer.addEventListener('touchcancel', cancelTouchSelection);
  }

  bindMoreToolsSheet() {
    const sheet = this.el.moreToolsSheet;
    if (!sheet) return;

    const syncTileStates = () => {
      sheet.querySelectorAll('[data-proxy-btn]').forEach((tile) => {
        const src = document.getElementById(tile.dataset.proxyBtn);
        tile.classList.toggle('active', Boolean(src?.classList.contains('active')));
      });
    };

    this.el.moreToolsBtn?.addEventListener('click', () => {
      syncTileStates();
      sheet.hidden = false;
    });
    this.el.closeMoreToolsSheetBtn?.addEventListener('click', () => {
      sheet.hidden = true;
    });
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) sheet.hidden = true;
    });
    sheet.querySelectorAll('.sheet-tool-tile').forEach((tile) => {
      tile.addEventListener('click', () => {
        sheet.hidden = true;
        if (tile.dataset.openNotesDrawer) {
          this.openDrawer('notes');
          return;
        }
        const targetId = tile.dataset.proxyBtn;
        if (targetId) document.getElementById(targetId)?.click();
      });
    });
  }

  showZoomHud(label) {
    const pill = this.el.zoomHudPill;
    if (!pill) return;
    pill.textContent = label;
    pill.hidden = false;
    clearTimeout(this._zoomHudTimer);
    this._zoomHudTimer = setTimeout(() => {
      pill.hidden = true;
    }, 750);
  }

  /**
   * Commit a new PDF zoom scale and keep the exact pinched/tapped focal point centered on screen!
   */
  async applyZoomWithFocalPoint(targetScale, clientX, clientY, snapToFit = false) {
    if (this.guardPdfEdits()) return;
    if (!this.book || this.mode !== 'pdf') return;
    const stage = this.el.stage;
    const stageRect = stage.getBoundingClientRect();
    const relX = Number.isFinite(clientX) ? clientX - stageRect.left : stageRect.width / 2;
    const relY = Number.isFinite(clientY) ? clientY - stageRect.top : stageRect.height / 2;

    const prevScale = this.scale || 1;
    const prevScrollLeft = stage.scrollLeft;
    const prevScrollTop = stage.scrollTop;

    const frame = this.scrollMode ? this.el.scrollWrap : this.el.pdfPageFrame;
    const frameRectBefore = frame ? frame.getBoundingClientRect() : stageRect;
    const focalInFrameX = (Number.isFinite(clientX) ? clientX : stageRect.left + stageRect.width / 2) - frameRectBefore.left;
    const focalInFrameY = (Number.isFinite(clientY) ? clientY : stageRect.top + stageRect.height / 2) - frameRectBefore.top;
    const fracX = frameRectBefore.width > 0 ? focalInFrameX / frameRectBefore.width : 0.5;
    const fracY = frameRectBefore.height > 0 ? focalInFrameY / frameRectBefore.height : 0.5;

    if (snapToFit) {
      this.zoomMode = 'fit';
      this.showZoomHud('Përshtatur');
    } else {
      const clamped = Math.max(0.5, Math.min(4.0, Number(targetScale.toFixed(2))));
      this.zoomMode = 'custom';
      this.scale = clamped;
      this.showZoomHud(`${Math.round(clamped * 100)}%`);
    }

    if (this.scrollMode) {
      this.scrollBuiltForKey = null;
      await this.buildContinuousScrollPages();
    } else {
      await this.renderCurrentPage();
    }

    if (snapToFit) {
      stage.scrollLeft = 0;
      return;
    }

    // Restore exact focal point so the paragraph you zoomed into stays right under your fingers!
    const frameAfter = this.scrollMode ? this.el.scrollWrap : this.el.pdfPageFrame;
    if (frameAfter) {
      const ratio = (this.scale || prevScale) / prevScale;
      const newW = frameAfter.offsetWidth || frameRectBefore.width * ratio;
      const newH = frameAfter.offsetHeight || frameRectBefore.height * ratio;
      const wrapPadLeft = frameAfter.offsetLeft || 0;
      const wrapPadTop = frameAfter.offsetTop || 0;
      const targetLeft = wrapPadLeft + fracX * newW - relX;
      const targetTop = wrapPadTop + fracY * newH - relY;
      stage.scrollLeft = Math.max(0, targetLeft);
      stage.scrollTop = Math.max(0, Number.isFinite(targetTop) ? targetTop : prevScrollTop * ratio);
    } else {
      const ratio = (this.scale || prevScale) / prevScale;
      stage.scrollLeft = Math.max(0, (prevScrollLeft + relX) * ratio - relX);
      stage.scrollTop = Math.max(0, (prevScrollTop + relY) * ratio - relY);
    }
  }

  handleDoubleTapZoom(clientX, clientY) {
    if (!this.book || this.mode !== 'pdf') return;
    const fitScale = this._lastFitScale || this.scale || 1;
    const isCurrentlyZoomed = this.zoomMode === 'custom' && this.scale > fitScale * 1.15;
    if (isCurrentlyZoomed) {
      this.applyZoomWithFocalPoint(fitScale, clientX, clientY, true);
    } else {
      const target = Math.min(3.6, Math.max(fitScale * 1.95, 1.8));
      this.applyZoomWithFocalPoint(target, clientX, clientY, false);
    }
  }

  /**
   * Native-Phone 2-Finger Pinch-to-Zoom (60fps GPU preview -> crisp HiDPI PDF.js re-render!)
   * Works on BOTH the main PDF Reader Stage AND the Notes Book-Page Preview Modal!
   */
  bindPinchZoom() {
    const stage = this.el.stage;
    if (stage) {
      let startDist = 0;
      let startScale = 1;
      let liveScale = 1;
      let midClientX = 0;
      let midClientY = 0;
      let activeFrame = null;

      const touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);

      stage.addEventListener(
        'touchstart',
        (e) => {
          if (
            e.touches.length !== 2 ||
            !this.book ||
            this.mode !== 'pdf' ||
            this.pdfDirectEditor?.active ||
            this.highlightPenActive
          ) {
            return;
          }
          clearTimeout(this._singleTapTimer);
          this._pinching = true;
          const [t0, t1] = [e.touches[0], e.touches[1]];
          startDist = Math.max(12, touchDist(t0, t1));
          startScale = this.scale || 1;
          liveScale = startScale;
          midClientX = (t0.clientX + t1.clientX) / 2;
          midClientY = (t0.clientY + t1.clientY) / 2;
          activeFrame = this.scrollMode ? this.el.scrollWrap : this.el.pdfPageFrame;
          if (activeFrame) {
            const r = activeFrame.getBoundingClientRect();
            const ox = Math.max(0, Math.min(r.width, midClientX - r.left));
            const oy = Math.max(0, Math.min(r.height, midClientY - r.top));
            activeFrame.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
            activeFrame.style.willChange = 'transform';
          }
        },
        { passive: true }
      );

      stage.addEventListener(
        'touchmove',
        (e) => {
          if (!this._pinching || e.touches.length !== 2) return;
          e.preventDefault();
          const [t0, t1] = [e.touches[0], e.touches[1]];
          const curDist = Math.max(12, touchDist(t0, t1));
          midClientX = (t0.clientX + t1.clientX) / 2;
          midClientY = (t0.clientY + t1.clientY) / 2;

          const fitScale = this._lastFitScale || 0.7;
          const minAllowed = Math.max(0.5, fitScale * 0.75);
          liveScale = Math.max(minAllowed, Math.min(4.0, startScale * (curDist / startDist)));
          const visualRatio = liveScale / startScale;

          if (activeFrame) {
            activeFrame.style.transform = `scale(${visualRatio.toFixed(4)})`;
          }
          this.showZoomHud(`${Math.round(liveScale * 100)}%`);
        },
        { passive: false }
      );

      const finishPinch = (e) => {
        if (!this._pinching || (e.touches && e.touches.length >= 2)) return;
        this._pinching = false;
        this._lastPinchEnd = Date.now();
        if (activeFrame) {
          activeFrame.style.transform = '';
          activeFrame.style.transformOrigin = '';
          activeFrame.style.willChange = '';
        }
        activeFrame = null;

        if (Math.abs(liveScale - startScale) < 0.03) return;
        const fitScale = this._lastFitScale || 0.85;
        const shouldSnapFit = liveScale <= fitScale * 1.04;
        this.applyZoomWithFocalPoint(liveScale, midClientX, midClientY, shouldSnapFit);
      };

      stage.addEventListener('touchend', finishPinch, { passive: true });
      stage.addEventListener('touchcancel', finishPinch, { passive: true });

      // Desktop Trackpad Pinch / Ctrl+Wheel Zoom
      let wheelTimer = null;
      stage.addEventListener(
        'wheel',
        (e) => {
          if (!e.ctrlKey || !this.book || this.mode !== 'pdf' || this.pdfDirectEditor?.active) return;
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.16 : -0.16;
          const target = Math.max(0.5, Math.min(4.0, Number(((this.scale || 1) + delta).toFixed(2))));
          clearTimeout(wheelTimer);
          wheelTimer = setTimeout(() => {
            this.applyZoomWithFocalPoint(target, e.clientX, e.clientY, false);
          }, 30);
        },
        { passive: false }
      );
    }

    // Also enable native 2-finger Pinch-to-Zoom + Double-Tap inside the Notes Book-Page Preview Modal!
    const previewBody = this.el.notesPreviewBody;
    const previewStage = this.el.notesPreviewPdfStage;
    if (previewBody && previewStage) {
      this._notesPreviewZoom = 1;
      let pPinching = false;
      let pStartDist = 0;
      let pStartZoom = 1;
      let pLiveZoom = 1;
      let pLastTap = null;

      const applyPreviewZoom = (z) => {
        const clamped = Math.max(0.85, Math.min(2.8, Number(z.toFixed(2))));
        this._notesPreviewZoom = clamped;
        const sheets = previewStage.querySelectorAll('.notes-preview-page-sheet');
        sheets.forEach((sheet) => {
          const baseW = Number(sheet.dataset.baseWidth) || sheet.offsetWidth || 350;
          sheet.dataset.baseWidth = String(baseW);
          sheet.style.width = `${Math.round(baseW * clamped)}px`;
        });
        this.showZoomHud(clamped <= 1.02 ? '100%' : `${Math.round(clamped * 100)}%`);
      };

      previewBody.addEventListener(
        'touchstart',
        (e) => {
          if (previewStage.hidden || e.touches.length !== 2) return;
          pPinching = true;
          pStartDist = Math.max(
            12,
            Math.hypot(
              e.touches[1].clientX - e.touches[0].clientX,
              e.touches[1].clientY - e.touches[0].clientY
            )
          );
          pStartZoom = this._notesPreviewZoom || 1;
          pLiveZoom = pStartZoom;
        },
        { passive: true }
      );

      previewBody.addEventListener(
        'touchmove',
        (e) => {
          if (!pPinching || e.touches.length !== 2) return;
          e.preventDefault();
          const curDist = Math.max(
            12,
            Math.hypot(
              e.touches[1].clientX - e.touches[0].clientX,
              e.touches[1].clientY - e.touches[0].clientY
            )
          );
          pLiveZoom = Math.max(0.85, Math.min(2.8, pStartZoom * (curDist / pStartDist)));
          const ratio = pLiveZoom / pStartZoom;
          previewStage.style.transform = `scale(${ratio.toFixed(4)})`;
          this.showZoomHud(`${Math.round(pLiveZoom * 100)}%`);
        },
        { passive: false }
      );

      const finishPreviewPinch = (e) => {
        if (!pPinching || (e.touches && e.touches.length >= 2)) return;
        pPinching = false;
        previewStage.style.transform = '';
        applyPreviewZoom(pLiveZoom <= 1.05 ? 1 : pLiveZoom);
      };

      previewBody.addEventListener('touchend', finishPreviewPinch, { passive: true });
      previewBody.addEventListener('touchcancel', finishPreviewPinch, { passive: true });

      // Double-tap on the book-page notes preview toggles 1x <-> 1.85x zoom!
      previewStage.addEventListener('pointerup', (e) => {
        if (pPinching || e.target.closest('button')) return;
        const now = Date.now();
        if (pLastTap && now - pLastTap.t < 290 && Math.hypot(e.clientX - pLastTap.x, e.clientY - pLastTap.y) < 42) {
          pLastTap = null;
          applyPreviewZoom((this._notesPreviewZoom || 1) > 1.15 ? 1 : 1.85);
          return;
        }
        pLastTap = { x: e.clientX, y: e.clientY, t: now };
      });
    }
  }

  /**
   * Handle Android hardware / system edge-back gesture cleanly one layer at a time
   * instead of unexpectedly closing the entire Libroteka app!
   */
  handleHardwareBack() {
    if (this.el.overlay.hidden) return false;
    if (this.el.notesPreviewModal && !this.el.notesPreviewModal.hidden) {
      this.closeNotesPreviewModal();
      return true;
    }
    if (!this.el.noteModal.hidden) {
      this.el.noteModal.hidden = true;
      return true;
    }
    if (!this.el.ocrModal.hidden) {
      this.el.ocrModal.hidden = true;
      return true;
    }
    if (this.el.moreToolsSheet && !this.el.moreToolsSheet.hidden) {
      this.el.moreToolsSheet.hidden = true;
      return true;
    }
    if (!this.el.selPopover.hidden) {
      this.hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      return true;
    }
    if (this.pdfDirectEditor?.active) {
      if (this.guardPdfEdits()) return true;
      this.pdfDirectEditor.close();
      return true;
    }
    if (this.highlightPenActive) {
      this.toggleHighlightPen(false);
      return true;
    }
    if (this.isEditingPage) {
      this.exitPageEditMode();
      return true;
    }
    if (this.immersive) {
      this.setImmersive(false);
      return true;
    }
    if (!this.el.thumbsOverlay.hidden) {
      this.el.thumbsOverlay.hidden = true;
      return true;
    }
    if (!this.el.drawer.hidden) {
      this.el.drawer.hidden = true;
      return true;
    }
    if (!this.el.searchBar.hidden) {
      this.closeSearchBar();
      return true;
    }
    this.close();
    return true;
  }

  // --- Notes & Colored Highlights ---
  openNoteModal(prefillQuote = '', existingHighlightId = null, group = null) {
    if (!this.book) return;
    document.getElementById('noteFormFeedback').hidden = true;
    this.editingHighlightId = existingHighlightId;
    this.noteDraftRects = prefillQuote ? this.selectedRectsCache?.map((r) => ({ ...r })) : null;
    this.editingHighlightIds = group?.mergedIds || (existingHighlightId ? [existingHighlightId] : []);
    const existing = group || (existingHighlightId
      ? (this.book.highlights || []).find((h) => h.id === existingHighlightId)
      : null);
    if (existing?.rectsFrac) this.noteDraftRects = existing.rectsFrac.map((r) => ({ ...r }));

    this.el.noteModalMeta.textContent = `${this.book.title} • Faqja ${existing?.page || this.currentPage}`;
    this.el.noteQuoteInput.value = (existing?.quote || prefillQuote || '').trim();
    this.el.noteCommentInput.value = existing?.note || '';
    this.activeNoteColor = existing?.color || this.markerColor || 'yellow';
    this.noteDraftKey = JSON.stringify([this.book.id, existing?.page || this.currentPage, existingHighlightId || 'new']);
    this.noteDraftInitial = { quote: this.el.noteQuoteInput.value, note: this.el.noteCommentInput.value, color: this.activeNoteColor };
    this.noteDraftInitialRects = this.noteDraftRects;
    const draft = storage.getNoteDraft(this.noteDraftKey);
    if (draft) {
      this.el.noteQuoteInput.value = draft.quote || '';
      this.el.noteCommentInput.value = draft.note || '';
      this.activeNoteColor = draft.color || this.activeNoteColor;
      this.noteDraftRects = draft.rects || null;
    }
    document.getElementById('noteDraftStatus').textContent = draft ? 'U rikthye drafti yt i papërfunduar.' : 'Drafti ruhet në këtë pajisje ndërsa shkruan.';
    document.getElementById('discardNoteDraftBtn').hidden = !draft;
    this.el.noteModal.querySelectorAll('[data-note-color]').forEach((d) =>
      d.classList.toggle('active', d.dataset.noteColor === this.activeNoteColor)
    );
    if (this.el.noteCustomColorWrap && this.el.noteCustomColor) {
      const isHex = /^#[0-9a-f]{6}$/i.test(this.activeNoteColor || '');
      this.el.noteCustomColorWrap.classList.toggle('active', isHex);
      if (isHex) {
        this.el.noteCustomColor.value = this.activeNoteColor;
        this.el.noteCustomColorWrap.style.background = this.activeNoteColor;
      } else {
        this.el.noteCustomColorWrap.style.background = '';
      }
    }
    this.el.noteModal.hidden = false;
    setTimeout(() => this.el.noteCommentInput.focus(), 50);
  }

  saveCurrentNoteDraft() {
    if (!this.noteDraftKey || this.el.noteModal.hidden || this.savingNote) return;
    const draft = { quote: this.el.noteQuoteInput.value, note: this.el.noteCommentInput.value, color: this.activeNoteColor };
    try {
      const changed = Object.keys(draft).some((key) => draft[key] !== this.noteDraftInitial[key]);
      if (changed) storage.saveNoteDraft(this.noteDraftKey, { ...draft, rects: this.noteDraftRects });
      else storage.clearNoteDraft(this.noteDraftKey);
      document.getElementById('noteDraftStatus').textContent = changed ? 'Drafti u ruajt në këtë pajisje.' : 'Drafti ruhet në këtë pajisje ndërsa shkruan.';
      document.getElementById('discardNoteDraftBtn').hidden = !changed;
    } catch {
      document.getElementById('noteDraftStatus').textContent = 'Drafti nuk u ruajt automatikisht. Përdor “Ruaj shënimin” për ta ruajtur.';
    }
  }

  async handleSaveNoteSubmit(e) {
    e.preventDefault();
    if (this.savingNote) return;
    const quote = this.el.noteQuoteInput.value.trim();
    const note = this.el.noteCommentInput.value.trim();
    if (!quote && !note) return;
    this.savingNote = true;
    const button = this.el.noteForm.querySelector('[type="submit"]');
    if (button) { button.disabled = true; button.textContent = 'Duke ruajtur…'; }
    try {
      if (this.editingHighlightId && this.book) {
        const targetId = this.editingHighlightId;
        const groupIds = new Set(this.editingHighlightIds || [targetId]);
        const next = (this.book.highlights || [])
          .filter((h) => h.id === targetId || !groupIds.has(h.id))
          .map((h) => h.id === targetId
            ? { ...h, quote, note, color: this.activeNoteColor, rectsFrac: this.noteDraftRects || h.rectsFrac }
            : h);
        await this.callbacks.onHighlightsChange(this.book.id, next);
        this.renderNotesDrawer();
        if (this.mode === 'text') this.renderTextMode();
        else this.drawPdfHighlights();
        this.callbacks.notify('Shënimi u përditësua!', 'success');
      } else {
        await this.saveHighlightDirect(quote, note, this.activeNoteColor, this.noteDraftRects);
        this.callbacks.notify('Shënimi u ruajt në këtë pajisje.', 'success');
      }
      this.editingHighlightId = null;
      try { storage.clearNoteDraft(this.noteDraftKey); } catch { /* Saved note remains durable. */ }
      this.el.noteModal.hidden = true;
    } catch (err) {
      const feedback = document.getElementById('noteFormFeedback');
      feedback.textContent = `Shënimi nuk u ruajt. Teksti yt mbeti këtu. ${err.message}`;
      feedback.hidden = false;
      feedback.scrollIntoView({ block: 'nearest' });
      this.callbacks.notify(`Shënimi nuk u ruajt. Teksti yt mbeti këtu: ${err.message}`, 'error');
    } finally {
      this.savingNote = false;
      if (button) { button.disabled = false; button.textContent = 'Ruaj shënimin'; }
    }
  }

  findOverlappingHighlights(page, quote, rectsFrac = null) {
    const existing = (this.book?.highlights || []).filter((h) => h.page === page);
    if (!existing.length) return [];

    const normText = (s) =>
      normalizeWithMap(String(s || ''), true)
        .normalized.replace(/\s+/g, ' ')
        .trim();

    const qNew = normText(quote);
    const wordsNew = qNew ? qNew.split(' ').filter((w) => w.length >= 2) : [];

    const calcRectOverlapRatio = (rectsA, rectsB) => {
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
    };

    const hasNewRects = Array.isArray(rectsFrac) && rectsFrac.length > 0;

    // Also map rendered highlight pixel boxes on the current page so legacy highlights
    // without stored rectsFrac still match accurately by exact visual position!
    const renderedOverlapById = new Map();
    if (hasNewRects && page === this.currentPage && this.lastViewport && this.renderedHighlightHits?.length) {
      const vp = this.lastViewport;
      const offX = this.lastCropTransform?.offsetX || 0;
      const offY = this.lastCropTransform?.offsetY || 0;
      const selPx = rectsFrac.map((rf) => ({
        x: rf.x * vp.width - offX,
        y: rf.y * vp.height - offY,
        w: rf.w * vp.width,
        h: rf.h * vp.height,
      }));
      for (const entry of this.renderedHighlightHits) {
        const entryRects = (entry.rects || []).map((r) => ({
          x: r.left,
          y: r.top,
          w: r.width,
          h: r.height,
        }));
        const ratio = calcRectOverlapRatio(selPx, entryRects);
        if (ratio > (renderedOverlapById.get(entry.id) || 0)) {
          renderedOverlapById.set(entry.id, ratio);
        }
      }
    }

    const matches = [];
    for (const h of existing) {
      const hasOldRects = Array.isArray(h.rectsFrac) && h.rectsFrac.length > 0;

      // When BOTH highlights have exact page coordinates, compare ONLY their geometric position!
      // That way highlighting "për" on line 1 blocks re-highlighting line 1, while allowing "për" on line 8!
      if (hasNewRects && hasOldRects) {
        const geoRatio = calcRectOverlapRatio(rectsFrac, h.rectsFrac);
        if (geoRatio >= 0.28) {
          matches.push({ highlight: h, strongMatch: geoRatio >= 0.7, score: geoRatio });
        }
        continue;
      }

      const renderedRatio = renderedOverlapById.get(h.id) || 0;
      if (renderedRatio >= 0.28) {
        matches.push({ highlight: h, strongMatch: renderedRatio >= 0.7, score: renderedRatio });
        continue;
      }

      const qOld = normText(h.quote);
      let textOverlap = false;
      let strongMatch = false;
      let score = 0;

      if (qNew && qOld) {
        if (qNew === qOld) {
          textOverlap = true;
          strongMatch = true;
          score = 1;
        } else {
          const shorter = qNew.length <= qOld.length ? qNew : qOld;
          const longer = qNew.length <= qOld.length ? qOld : qNew;
          if (shorter.length >= 3 && longer.includes(shorter)) {
            textOverlap = true;
            score = shorter.length / longer.length;
            strongMatch = score >= 0.7;
          } else if (wordsNew.length >= 2) {
            const oldSet = new Set(qOld.split(' ').filter((w) => w.length >= 2));
            if (oldSet.size >= 2) {
              const shared = wordsNew.filter((w) => oldSet.has(w)).length;
              const ratio = shared / Math.min(wordsNew.length, oldSet.size);
              if (ratio >= 0.65) {
                textOverlap = true;
                score = ratio;
                strongMatch = ratio >= 0.85;
              }
            }
          }
        }
      }

      if (textOverlap) {
        matches.push({ highlight: h, strongMatch, score });
      }
    }

    matches.sort((a, b) => b.score - a.score || (b.highlight.quote?.length || 0) - (a.highlight.quote?.length || 0));
    return matches;
  }

  findOverlappingHighlight(page, quote, rectsFrac = null) {
    return this.findOverlappingHighlights(page, quote, rectsFrac)[0] || null;
  }

  setMarkerEraserMode(enabled) {
    this.markerEraserMode = Boolean(enabled);
    this.el.markerEraserBtn?.classList.toggle('active', this.markerEraserMode);
    if (this.el.markerHint) {
      this.el.markerHint.textContent = this.markerEraserMode
        ? 'Prek ose rrëshqit mbi një theksim për ta kthyer siç ishte'
        : 'Rrëshqit gishtin mbi fjalët';
    }
  }

  updateHighlightUndoBtn() {
    if (!this.el.markerUndoBtn) return;
    const hasForBook =
      this.book && this.highlightUndoStack.some((entry) => entry.bookId === this.book.id);
    this.el.markerUndoBtn.disabled = !hasForBook;
  }

  pushHighlightUndoSnapshot() {
    if (!this.book) return;
    const clone = (this.book.highlights || []).map((h) => ({
      ...h,
      rectsFrac: Array.isArray(h.rectsFrac) ? h.rectsFrac.map((r) => ({ ...r })) : undefined,
    }));
    this.highlightUndoStack.push({ bookId: this.book.id, highlights: clone });
    if (this.highlightUndoStack.length > 25) this.highlightUndoStack.shift();
    this.updateHighlightUndoBtn();
  }

  async undoLastHighlightAction() {
    if (!this.book) return;
    let snap = null;
    while (this.highlightUndoStack.length) {
      const top = this.highlightUndoStack.pop();
      if (top.bookId === this.book.id) {
        snap = top;
        break;
      }
    }
    this.updateHighlightUndoBtn();
    if (!snap) {
      this.callbacks.notify('Nuk ka veprim tjetër për t\'u kthyer mbrapa.', 'info');
      return;
    }
    await this.callbacks.onHighlightsChange(this.book.id, snap.highlights);
    this.hideSelectionBar();
    this.renderNotesDrawer();
    if (this.mode === 'text') this.renderTextMode();
    else this.drawPdfHighlights();
    this.callbacks.notify('U kthye siç ishte!', 'success');
  }

  findRenderedHighlightAtPoint(clientX, clientY) {
    if (!this.el.pdfHighlightLayer || !this.renderedHighlightHits?.length) return null;
    const layerRect = this.el.pdfHighlightLayer.getBoundingClientRect();
    const x = clientX - layerRect.left;
    const y = clientY - layerRect.top;
    const pad = 4;
    for (let i = this.renderedHighlightHits.length - 1; i >= 0; i--) {
      const entry = this.renderedHighlightHits[i];
      for (const r of entry.rects) {
        if (x >= r.left - pad && x <= r.left + r.width + pad && y >= r.top - pad && y <= r.top + r.height + pad) {
          return entry;
        }
      }
    }
    return null;
  }

  async eraseHighlightsInRectsFrac(rectsFrac, quote = '') {
    if (!this.book || (!rectsFrac?.length && !quote)) return false;
    const page = this.currentPage;
    const toRemove = new Set();

    // Check against rendered highlight hits on this page (handles both rectsFrac and legacy highlights!)
    if (rectsFrac?.length && this.lastViewport) {
      const vp = this.lastViewport;
      const offX = this.lastCropTransform?.offsetX || 0;
      const offY = this.lastCropTransform?.offsetY || 0;
      const selPx = rectsFrac.map((rf) => ({
        left: rf.x * vp.width - offX,
        top: rf.y * vp.height - offY,
        width: rf.w * vp.width,
        height: rf.h * vp.height,
      }));
      for (const entry of this.renderedHighlightHits || []) {
        let overlaps = false;
        for (const a of selPx) {
          for (const b of entry.rects) {
            const ix = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
            const iy = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
            if (ix > 1 && iy > 1) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) break;
        }
        if (overlaps) toRemove.add(entry.id);
      }
    }

    if (!toRemove.size) {
      const hit = this.findOverlappingHighlight(page, quote, rectsFrac);
      if (hit?.highlight) toRemove.add(hit.highlight.id);
    }

    if (!toRemove.size) {
      this.callbacks.notify('Nuk u gjet asnjë theksim në këtë vend.', 'info');
      return false;
    }

    this.pushHighlightUndoSnapshot();
    const next = (this.book.highlights || []).filter((h) => !toRemove.has(h.id));
    await this.callbacks.onHighlightsChange(this.book.id, next);
    this.hideSelectionBar();
    this.renderNotesDrawer();
    if (this.mode === 'text') this.renderTextMode();
    else this.drawPdfHighlights();
    this.callbacks.notify('Theksimi u hoq — u kthye siç ishte!', 'success');
    return true;
  }

  async saveHighlightDirect(quote, note, color = 'yellow', rectsFrac = null) {
    if (!this.book) return null;
    const cleanQuote = cleanContinuousQuoteText(quote || '');
    const cleanNote = (note || '').trim();
    const normColor = String(color || 'yellow').trim().toLowerCase();

    const normSimple = (s) =>
      normalizeWithMap(String(s || ''), true)
        .normalized.replace(/\s+/g, ' ')
        .trim();

    // Handle overlapping existing highlights:
    //  - DIFFERENT color selected on top -> cleanly switch the highlight(s) to the new color!
    //  - SAME color already covering selection -> update note or skip duplicate; allow extending below!
    if (cleanQuote || (Array.isArray(rectsFrac) && rectsFrac.length)) {
      const hits = this.findOverlappingHighlights(this.currentPage, cleanQuote, rectsFrac);
      const compatibleHits = hits.filter(
        (m) => !(cleanNote && m.highlight.note?.trim() && cleanNote !== m.highlight.note.trim())
      );

      const diffColorHits = compatibleHits.filter(
        (m) => String(m.highlight.color || 'yellow').trim().toLowerCase() !== normColor
      );

      if (diffColorHits.length) {
        this.pushHighlightUndoSnapshot();
        const recolorIds = new Set(compatibleHits.map((m) => m.highlight.id));
        const curPageEntry = (this.pagesText || []).find((p) => Number(p.page) === this.currentPage);
        const pageSlice = curPageEntry ? [curPageEntry] : [];

        // Recolor all overlapping highlights to the new color, and merge cleanly if the new stroke
        // extended or covered multiple fragments of the same sentence!
        const recoloredList = (this.book.highlights || []).map((h) =>
          recolorIds.has(h.id) ? { ...h, color, note: cleanNote || h.note } : h
        );
        const touchedOnPage = recoloredList.filter((h) => recolorIds.has(h.id));
        const primaryExisting =
          touchedOnPage.find((h) => h.id === diffColorHits[0].highlight.id) || touchedOnPage[0];
        const extCandidate = cleanQuote
          ? {
              id: `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              page: this.currentPage,
              quote: cleanQuote,
              note: cleanNote,
              color,
              rectsFrac: Array.isArray(rectsFrac) && rectsFrac.length ? rectsFrac : undefined,
              createdAt: primaryExisting?.createdAt || Date.now(),
            }
          : null;

        const coalesced = cleanQuote
          ? coalesceContinuousHighlights(
              extCandidate ? [...touchedOnPage, extCandidate] : touchedOnPage,
              pageSlice,
              { requireSameColor: true }
            )
          : touchedOnPage;

        let next = recoloredList;
        let returnedItem = primaryExisting;

        if (coalesced.length && coalesced.length < touchedOnPage.length + (extCandidate ? 1 : 0)) {
          const rebuilt = coalesced.map((entry) => {
            const keepId =
              (entry.mergedIds || []).find((id) => id !== extCandidate?.id) ||
              entry.id ||
              primaryExisting.id;
            return {
              id: keepId,
              page: this.currentPage,
              quote: entry.quote,
              note: entry.note || '',
              color,
              rectsFrac: entry.rectsFrac,
              createdAt: entry.createdAt || Date.now(),
            };
          });
          const untouched = recoloredList.filter((h) => !recolorIds.has(h.id));
          next = [...rebuilt, ...untouched];
          returnedItem = rebuilt[0] || primaryExisting;
        }

        await this.callbacks.onHighlightsChange(this.book.id, next);
        this.renderNotesDrawer();
        if (this.mode === 'text') this.renderTextMode();
        else this.drawPdfHighlights();
        return returnedItem;
      }

      const hit = compatibleHits[0];
      if (hit?.highlight) {
        const existing = hit.highlight;
        const qNewN = normSimple(cleanQuote);
        const qOldN = normSimple(existing.quote);
        const isAlreadyContained = Boolean(qNewN && qOldN && (qNewN === qOldN || qOldN.includes(qNewN)));

        if (isAlreadyContained) {
          if (cleanNote && cleanNote !== (existing.note || '').trim()) {
            this.pushHighlightUndoSnapshot();
            const next = (this.book.highlights || []).map((h) =>
              h.id === existing.id ? { ...h, note: cleanNote } : h
            );
            await this.callbacks.onHighlightsChange(this.book.id, next);
            this.renderNotesDrawer();
            return { ...existing, note: cleanNote };
          }
          return null;
        }
        // Otherwise the user extended an existing highlight -> let continuous-sentence coalescing merge them below!
      }
    }

    const candidate = {
      id: `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      page: this.currentPage,
      quote: cleanQuote,
      note: cleanNote,
      color,
      rectsFrac: Array.isArray(rectsFrac) && rectsFrac.length ? rectsFrac : undefined,
      createdAt: Date.now(),
    };

    // Check if this highlight continues, extends, or bridges existing same-color highlights on this page
    // into ONE continuous book sentence/passage instead of choppy fragments!
    if (cleanQuote) {
      const samePageSameColor = (this.book.highlights || []).filter(
        (h) =>
          h.page === this.currentPage &&
          String(h.color || 'yellow').trim().toLowerCase() === normColor &&
          Boolean((h.quote || '').trim())
      );
      if (samePageSameColor.length) {
        const curPageEntry = (this.pagesText || []).find((p) => Number(p.page) === this.currentPage);
        const pageSlice = curPageEntry ? [curPageEntry] : [];
        const coalesced = coalesceContinuousHighlights([...samePageSameColor, candidate], pageSlice, {
          requireSameColor: true,
        });
        const mergedTarget = coalesced.find(
          (entry) => Array.isArray(entry.mergedIds) && entry.mergedIds.includes(candidate.id)
        );
        if (mergedTarget && mergedTarget.mergedIds.length > 1) {
          const absorbedIds = new Set(mergedTarget.mergedIds);
          const keptPrimaryId =
            mergedTarget.mergedIds.find((id) => id !== candidate.id) || candidate.id;
          const unifiedItem = {
            id: keptPrimaryId,
            page: this.currentPage,
            quote: mergedTarget.quote,
            note: mergedTarget.note || '',
            color,
            rectsFrac: mergedTarget.rectsFrac,
            createdAt: mergedTarget.createdAt || Date.now(),
          };
          this.pushHighlightUndoSnapshot();
          const remaining = (this.book.highlights || []).filter((h) => !absorbedIds.has(h.id));
          const next = [unifiedItem, ...remaining];
          await this.callbacks.onHighlightsChange(this.book.id, next);
          this.renderNotesDrawer();
          if (this.mode === 'text') this.renderTextMode();
          else this.drawPdfHighlights();
          return unifiedItem;
        }
      }
    }

    this.pushHighlightUndoSnapshot();
    const next = [candidate, ...(this.book.highlights || [])];
    await this.callbacks.onHighlightsChange(this.book.id, next);
    this.renderNotesDrawer();
    if (this.mode === 'text') this.renderTextMode();
    else this.drawPdfHighlights();
    return candidate;
  }

  async updateHighlightColor(id, color) {
    if (!this.book) return;
    const coalesced = coalesceContinuousHighlights(this.book.highlights || [], this.pagesText);
    const group = coalesced.find((h) => h.id === id || (h.mergedIds || []).includes(id));
    const targetIds = new Set(group?.mergedIds?.length ? group.mergedIds : [id]);
    this.pushHighlightUndoSnapshot();
    const next = (this.book.highlights || []).map((h) => (targetIds.has(h.id) ? { ...h, color } : h));
    await this.callbacks.onHighlightsChange(this.book.id, next);
    this.renderNotesDrawer();
    if (this.mode === 'text') this.renderTextMode();
    else this.drawPdfHighlights();
  }

  async deleteHighlight(id) {
    return this.deleteHighlightsByIds([id]);
  }

  async deleteHighlightsByIds(ids) {
    if (!this.book) return;
    const idSet = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean));
    if (!idSet.size) return;
    this.pushHighlightUndoSnapshot();
    try {
      await this.callbacks.onDeleteHighlights(this.book.id, [...idSet]);
    } catch (err) {
      this.callbacks.notify(`Shënimi nuk u fshi: ${err.message}`, 'error');
      return;
    }
    this.renderNotesDrawer();
    if (this.mode === 'text') this.renderTextMode();
    else this.drawPdfHighlights();
  }

  // --- OCR for Scanned PDFs ---
  openOcrModal() {
    if (!this.pdfDoc) {
      this.callbacks.notify('OCR kërkon skedarin PDF.', 'info');
      return;
    }
    this.el.ocrSetupBox.hidden = false;
    this.el.ocrProgressBox.hidden = true;
    this.el.ocrModal.hidden = false;
  }

  async executeOcr() {
    if (!this.pdfDoc || !this.book) return;
    const lang = this.el.ocrLangSelect.value || 'sqi+eng';
    const scope = this.el.ocrScopeSelect.value;
    const pageNums =
      scope === 'all'
        ? Array.from({ length: this.totalPages }, (_, i) => i + 1)
        : [this.currentPage];

    this.el.ocrSetupBox.hidden = true;
    this.el.ocrProgressBox.hidden = false;
    this.el.ocrProgressFill.style.width = '5%';

    try {
      const extracted = await runPdfOcr(this.pdfDoc, pageNums, lang, ({ stage, percent }) => {
        this.el.ocrProgressStage.textContent = stage;
        this.el.ocrProgressPct.textContent = `${percent}%`;
        this.el.ocrProgressFill.style.width = `${percent}%`;
      });

      const pageMap = new Map(this.pagesText.map((p) => [p.page, p.text]));
      for (const item of extracted) {
        if (item.text) pageMap.set(item.page, item.text);
      }
      const updatedPages = Array.from({ length: this.totalPages }, (_, i) => ({
        page: i + 1,
        text: pageMap.get(i + 1) || '',
      }));

      this.pagesText = updatedPages;
      await this.callbacks.onSaveBookTextOcr(this.book.id, updatedPages);
      this.el.ocrModal.hidden = true;
      this.callbacks.notify(
        `OCR përfundoi (${pageNums.length} ${pageNums.length === 1 ? 'faqe' : 'faqe'})! Tani teksti është i kërkueshëm.`,
        'success'
      );
      if (this.mode === 'text') this.renderTextMode();
    } catch (err) {
      console.error('OCR failed:', err);
      this.callbacks.notify(`OCR dështoi: ${err.message}`, 'error');
      this.el.ocrSetupBox.hidden = false;
      this.el.ocrProgressBox.hidden = true;
    }
  }

  // --- Multi-Book Tabs ---
  renderOpenTabs() {
    if (this.openTabs.length <= 1) {
      this.el.tabsBar.hidden = true;
      return;
    }
    const allBooks = this.callbacks.getBooks();
    this.el.tabsBar.hidden = false;

    const frag = document.createDocumentFragment();
    for (const tab of this.openTabs) {
      const chip = document.createElement('div');
      chip.className = `reader-tab-chip${this.book && tab.id === this.book.id ? ' active' : ''}`;
      chip.innerHTML = `
        <span class="reader-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
        ${this.openTabs.length > 1 ? '<button type="button" class="reader-tab-close" aria-label="Mbyll tab-in">&times;</button>' : ''}
      `;
      chip.addEventListener('click', (e) => {
        if (e.target.classList.contains('reader-tab-close')) {
          this.closeOpenTab(tab.id);
          return;
        }
        if (this.book && tab.id === this.book.id) return;
        const target = allBooks.find((b) => b.id === tab.id);
        if (target) this.open(target, { page: tab.page });
      });
      frag.appendChild(chip);
    }

    this.el.tabsList.innerHTML = '';
    this.el.tabsList.appendChild(frag);

    this.el.quickSwitchSelect.innerHTML = '<option value="">+ Hap libër...</option>';
    for (const b of allBooks) {
      if (this.book && b.id === this.book.id) continue;
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.title;
      this.el.quickSwitchSelect.appendChild(opt);
    }
  }

  closeOpenTab(bookId) {
    this.openTabs = this.openTabs.filter((t) => t.id !== bookId);
    if (this.book && this.book.id === bookId) {
      const nextTab = this.openTabs[this.openTabs.length - 1];
      if (nextTab) {
        const nextBook = this.callbacks.getBooks().find((b) => b.id === nextTab.id);
        if (nextBook) {
          this.open(nextBook, { page: nextTab.page });
          return;
        }
      }
      this.close();
    } else {
      this.renderOpenTabs();
    }
  }

  // --- Auto-Crop, Spread, Thumbnails ---
  toggleAutoCrop() {
    if (this.guardPdfEdits()) return;
    if (this.mode !== 'pdf') this.setMode('pdf');
    if (this.scrollMode) this.toggleScrollMode();
    this.autoCrop = !this.autoCrop;
    const settings = this.callbacks.getSettings();
    settings.pdfAutoCrop = this.autoCrop;
    this.callbacks.saveSettings(settings);
    this.el.autoCropBtn.classList.toggle('active', this.autoCrop);
    this.zoomMode = 'fit';
    this.callbacks.notify(this.autoCrop ? 'Heqja e margjinave u aktivizua.' : 'Margjinat normale.');
    this.renderCurrentPage();
  }

  toggleSpreadMode() {
    if (this.guardPdfEdits()) return;
    if (this.mode !== 'pdf') this.setMode('pdf');
    if (this.scrollMode) this.toggleScrollMode();
    this.spreadMode = !this.spreadMode;
    this.spreadHalf = 'left';
    this.el.spreadBtn.classList.toggle('active', this.spreadMode);
    this.zoomMode = 'fit';
    this.callbacks.notify(this.spreadMode ? 'Ndarja 2-Faqe u aktivizua.' : 'Pamja normale 1-Faqe.');
    this.renderCurrentPage();
  }

  toggleThumbnailsOverlay() {
    if (!this.pdfDoc) {
      this.callbacks.notify('Miniaturat kërkojnë skedarin PDF.', 'info');
      return;
    }
    const willShow = this.el.thumbsOverlay.hidden;
    this.el.thumbsOverlay.hidden = !willShow;
    if (willShow) this.buildLazyThumbnails();
  }

  buildLazyThumbnails() {
    if (!this.pdfDoc || !this.book) return;
    if (this.thumbsBuiltForBookId !== this.book.id) {
      if (this.thumbObserver) this.thumbObserver.disconnect();
      this.el.thumbsGrid.innerHTML = '';
      this.thumbsBuiltForBookId = this.book.id;

      this.thumbObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const tile = entry.target;
            if (tile.dataset.rendered === '1') continue;
            tile.dataset.rendered = '1';
            const pageNum = parseInt(tile.dataset.page, 10);
            const canvas = tile.querySelector('canvas');
            if (this.pdfDoc && canvas) renderPageThumbnail(this.pdfDoc, pageNum, canvas).catch(() => {});
          }
        },
        { root: this.el.thumbsGrid, rootMargin: '220px' }
      );

      const frag = document.createDocumentFragment();
      for (let p = 1; p <= this.totalPages; p++) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'thumb-tile';
        tile.dataset.page = String(p);
        tile.innerHTML = `<canvas></canvas><span>Faqja ${p}</span>`;
        tile.addEventListener('click', () => {
          this.el.thumbsOverlay.hidden = true;
          this.goToPage(p);
        });
        this.thumbObserver.observe(tile);
        frag.appendChild(tile);
      }
      this.el.thumbsGrid.appendChild(frag);
    }

    this.el.thumbsGrid.querySelectorAll('.thumb-tile').forEach((t) => {
      const isCurr = parseInt(t.dataset.page, 10) === this.currentPage;
      t.classList.toggle('current', isCurr);
      if (isCurr) t.scrollIntoView({ block: 'center' });
    });
  }

  // --- Page Stepping & Navigation ---
  stepPage(delta) {
    if (this.guardPdfEdits()) return;
    if (!this.book) return;
    if (this.mode === 'pdf' && this.spreadMode && !this.scrollMode) {
      if (delta > 0) {
        if (this.spreadHalf === 'left') {
          this.spreadHalf = 'right';
          this.el.stage.scrollTop = 0;
          this.renderCurrentPage();
          return;
        }
        if (this.currentPage < this.totalPages) {
          this.spreadHalf = 'left';
          this.goToPage(this.currentPage + 1);
        }
        return;
      } else {
        if (this.spreadHalf === 'right') {
          this.spreadHalf = 'left';
          this.el.stage.scrollTop = 0;
          this.renderCurrentPage();
          return;
        }
        if (this.currentPage > 1) {
          this.spreadHalf = 'right';
          this.goToPage(this.currentPage - 1);
        }
        return;
      }
    }
    this.goToPage(this.currentPage + delta);
  }

  showLoading(text) {
    this.el.loadingText.textContent = text;
    this.el.loading.hidden = false;
  }

  hideLoading() {
    this.el.loading.hidden = true;
  }

  setMode(mode) {
    if (this.guardPdfEdits()) return;
    if (this.mode === mode) return;
    if (mode === 'pdf' && !this.pdfDoc) {
      this.callbacks.notify('Skedari PDF nuk është i disponueshëm lokalisht.', 'error');
      return;
    }
    this.mode = mode;
    if (mode === 'text' && this.scrollMode) {
      this.scrollMode = false;
      this.el.scrollModeBtn.classList.remove('active');
    }
    this.el.selPopover.hidden = true;
    const settings = this.callbacks.getSettings();
    settings.readerMode = mode;
    this.callbacks.saveSettings(settings);
    this.updateModeButtons();
    this.syncStageImmersiveTheme();
    this.renderCurrentPage();
  }

  updateModeButtons() {
    const isPdf = this.mode === 'pdf';
    this.el.modePdfBtn.classList.toggle('active', isPdf);
    this.el.modeTextBtn.classList.toggle('active', !isPdf);
    this.el.pdfWrap.hidden = !isPdf || this.scrollMode;
    this.el.scrollWrap.hidden = !isPdf || !this.scrollMode;
    this.el.textWrap.hidden = isPdf;
    this.el.zoomGroup.hidden = !isPdf;
    this.el.autoCropBtn.classList.toggle('active', this.autoCrop && isPdf);
    this.el.spreadBtn.classList.toggle('active', this.spreadMode && isPdf);
    if (this.el.editTextBtn) {
      this.el.editTextBtn.querySelector('span').textContent = isPdf ? '✎ Edito' : '✎ Teksti';
    }
    if (!isPdf && this.pdfDirectEditor?.active) {
      this.pdfDirectEditor.close();
    }
  }

  applyTextReaderPrefs(settings) {
    const fontSize = settings.readerFontSize || 18;
    const rTheme = settings.readerTheme || 'light';
    const fontFamily = settings.readerFontFamily || 'serif';
    this.el.textContent.style.fontSize = `${fontSize}px`;
    this.el.textContent.classList.remove('font-serif', 'font-sans', 'font-mono');
    this.el.textContent.classList.add(`font-${fontFamily}`);
    if (this.el.editorInput) {
      this.el.editorInput.style.fontSize = `${Math.max(15, fontSize - 1)}px`;
    }
    if (this.el.textFontFamilySelect) {
      this.el.textFontFamilySelect.value = fontFamily;
    }
    this.el.textFontSizeLabel.textContent = `${fontSize}px`;
    this.el.textWrap.dataset.readerTheme = rTheme;
    this.el.textBionicBtn.classList.toggle('active', Boolean(settings.bionicReading));
    this.el.textWrap.querySelectorAll('[data-rtheme]').forEach((dot) => {
      dot.classList.toggle('active', dot.dataset.rtheme === rTheme);
    });
  }

  // --- Inline Page Text Editor OR Direct-on-PDF Editor (user chooses mode on click!) ---
  togglePageEditMode() {
    if (this.guardPdfEdits()) return;
    if (!this.book) return;
    if (this.mode === 'pdf' && this.pdfDoc) {
      if (this.pdfDirectEditor.active) {
        this.pdfDirectEditor.close();
      } else if (this.pdfDirectEditor.isChooserOpen()) {
        this.pdfDirectEditor.hideStartChooser();
        this.el.editTextBtn?.classList.remove('active');
      } else {
        if (this.highlightPenActive) this.toggleHighlightPen(false);
        if (this.immersive) this.setImmersive(false);
        if (this.scrollMode) this.toggleScrollMode();
        const opened = this.pdfDirectEditor.toggleStartChooser();
        this.el.editTextBtn?.classList.toggle('active', opened);
      }
      return;
    }
    if (this.isEditingPage) {
      this.exitPageEditMode();
    } else {
      this.enterPageEditMode();
    }
  }

  enterPageEditMode() {
    if (!this.book) return;
    if (this.mode !== 'text') {
      this.setMode('text');
    }
    if (this.immersive) this.setImmersive(false);

    this.isEditingPage = true;
    const pageObj = this.pagesText.find((p) => p.page === this.currentPage);
    const currentText = pageObj ? pageObj.text : '';

    this.el.editTextBtn?.classList.add('active');
    this.el.textEditPageBtn?.classList.add('active');
    this.el.textContent.hidden = true;
    this.el.editorWrap.hidden = false;
    this.el.findReplaceBar.hidden = true;
    this.el.editorHeading.textContent = `Edito Faqen ${this.currentPage}`;
    this.el.editorInput.value = currentText;
    this.el.restoreOriginalTextBtn.hidden = !(pageObj && typeof pageObj.originalText === 'string');
    this.updateEditorWordCount();
    setTimeout(() => this.el.editorInput.focus(), 30);
  }

  exitPageEditMode() {
    this.isEditingPage = false;
    this.el.editTextBtn?.classList.remove('active');
    this.el.textEditPageBtn?.classList.remove('active');
    if (this.el.editorWrap) this.el.editorWrap.hidden = true;
    if (this.el.textContent) this.el.textContent.hidden = false;
  }

  updateEditorWordCount() {
    const text = this.el.editorInput?.value || '';
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    this.el.editorWordCount.textContent = `${words} fjalë • ${text.length} karaktere`;
  }

  async savePageTextEdit() {
    if (!this.book) return;
    const newText = this.el.editorInput.value;
    let pageObj = this.pagesText.find((p) => p.page === this.currentPage);

    if (!pageObj) {
      pageObj = { page: this.currentPage, text: newText, edited: true, originalText: '' };
      this.pagesText.push(pageObj);
      this.pagesText.sort((a, b) => a.page - b.page);
    } else {
      if (typeof pageObj.originalText !== 'string') {
        pageObj.originalText = pageObj.text || '';
      }
      pageObj.text = newText;
      pageObj.edited = pageObj.text !== pageObj.originalText;
    }

    this.exitPageEditMode();
    this.renderTextMode();

    // Refresh active in-book search if open
    if (this.searchQuery) {
      this.runInBookSearch(this.searchQuery, { autoJump: false, targetPage: this.currentPage });
    }

    await this.callbacks.onSaveEditedBookText?.(this.book.id, this.pagesText, this.currentPage);
    this.callbacks.notify(`Teksti i faqes ${this.currentPage} u ruajt me sukses!`, 'success');
  }

  async restoreOriginalPageText() {
    if (!this.book) return;
    const pageObj = this.pagesText.find((p) => p.page === this.currentPage);
    if (!pageObj || typeof pageObj.originalText !== 'string') return;

    this.el.editorInput.value = pageObj.originalText;
    this.updateEditorWordCount();
    pageObj.text = pageObj.originalText;
    pageObj.edited = false;
    delete pageObj.originalText;

    this.exitPageEditMode();
    this.renderTextMode();
    await this.callbacks.onSaveEditedBookText?.(this.book.id, this.pagesText, this.currentPage);
    this.callbacks.notify(`U rikthye teksti origjinal i faqes ${this.currentPage}.`, 'info');
  }

  async runFindAndReplace(entireBook = false) {
    const findStr = this.el.editorFindInput.value;
    const replaceStr = this.el.editorReplaceInput.value;
    if (!findStr) {
      this.callbacks.notify('Shkruaj fjalën që dëshiron ta gjesh.', 'info');
      return;
    }

    if (!entireBook) {
      const currentVal = this.el.editorInput.value;
      const parts = currentVal.split(findStr);
      const count = parts.length - 1;
      if (count === 0) {
        this.callbacks.notify(`"${findStr}" nuk u gjet në këtë faqe.`, 'info');
        return;
      }
      this.el.editorInput.value = parts.join(replaceStr);
      this.updateEditorWordCount();
      this.callbacks.notify(`U zëvendësuan ${count} raste në këtë faqe (kliko "Ruaj tekstin").`, 'success');
      return;
    }

    // Replace across ENTIRE book
    let totalCount = 0;
    let touchedPages = 0;
    for (const p of this.pagesText) {
      const sourceText = p.page === this.currentPage ? this.el.editorInput.value : p.text || '';
      const parts = sourceText.split(findStr);
      const count = parts.length - 1;
      if (count > 0) {
        if (typeof p.originalText !== 'string') p.originalText = p.text || '';
        p.text = parts.join(replaceStr);
        p.edited = true;
        if (p.page === this.currentPage) {
          this.el.editorInput.value = p.text;
        }
        totalCount += count;
        touchedPages++;
      }
    }

    if (totalCount === 0) {
      this.callbacks.notify(`"${findStr}" nuk u gjet në asnjë faqe të librit.`, 'info');
      return;
    }

    this.updateEditorWordCount();
    await this.callbacks.onSaveEditedBookText?.(this.book.id, this.pagesText, this.currentPage);
    this.callbacks.notify(
      `U zëvendësuan ${totalCount} raste në ${touchedPages} faqe dhe u ruajtën!`,
      'success'
    );
  }

  adjustTextFont(delta) {
    const settings = this.callbacks.getSettings();
    const next = Math.max(14, Math.min(28, (settings.readerFontSize || 18) + delta));
    settings.readerFontSize = next;
    this.callbacks.saveSettings(settings);
    this.applyTextReaderPrefs(settings);
    this.syncStageImmersiveTheme();
  }

  setReaderTheme(theme) {
    const settings = this.callbacks.getSettings();
    settings.readerTheme = theme;
    this.callbacks.saveSettings(settings);
    this.applyTextReaderPrefs(settings);
    this.syncStageImmersiveTheme();
  }

  adjustZoom(delta) {
    if (this.guardPdfEdits()) return;
    this.zoomMode = 'custom';
    this.scale = Math.max(0.5, Math.min(3.2, Number((this.scale + delta).toFixed(2))));
    if (this.scrollMode) {
      this.scrollBuiltForKey = null;
      this.buildContinuousScrollPages();
    } else {
      this.renderCurrentPage();
    }
  }

  async goToPage(pageNum, { preserveScroll = false, recordJump = true } = {}) {
    if (this.guardPdfEdits()) { this.updatePageUi(); return false; }
    if (!this.book) return;
    if (this.isEditingPage) this.exitPageEditMode();
    if (this.pdfDirectEditor?.isChooserOpen?.()) {
      this.pdfDirectEditor.hideStartChooser();
      this.el.editTextBtn?.classList.remove('active');
    }
    if (this.pdfDirectEditor?.active) this.pdfDirectEditor.closeInlineInput(false);
    const clamped = Math.max(1, Math.min(pageNum, this.totalPages));
    const prevPage = this.currentPage;

    if (recordJump && Math.abs(clamped - prevPage) >= 2) {
      this.jumpHistory.push(prevPage);
      if (this.jumpHistory.length > 15) this.jumpHistory.shift();
      this.updateBackJumpPill();
    }

    this.currentPage = clamped;
    const tab = this.openTabs.find((t) => t.id === this.book.id);
    if (tab) tab.page = clamped;

    if (this.mode === 'pdf' && this.scrollMode) {
      this.updatePageUi();
      const slot = this.el.scrollWrap.querySelector(`[data-page="${clamped}"]`);
      if (slot) slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      if (!preserveScroll) this.el.stage.scrollTop = 0;
      await this.renderCurrentPage();
    }

    if (clamped !== prevPage) {
      this.callbacks.onProgressChange(this.book.id, clamped);
    }
  }

  updatePageUi() {
    const halfSuffix =
      this.mode === 'pdf' && this.spreadMode && !this.scrollMode
        ? this.spreadHalf === 'left'
          ? ' (Majtas)'
          : ' (Djathtas)'
        : '';
    this.el.pageMeta.textContent = `Faqja ${this.currentPage}${halfSuffix} / ${this.totalPages}`;
    this.el.pageInput.value = String(this.currentPage);
    this.el.pageSlider.value = String(this.currentPage);

    const atStart = this.currentPage <= 1 && (!this.spreadMode || this.spreadHalf === 'left');
    const atEnd =
      this.currentPage >= this.totalPages && (!this.spreadMode || this.spreadHalf === 'right');
    this.el.prevPageBtn.disabled = atStart;
    this.el.nextPageBtn.disabled = atEnd;
    this.updateBookmarkIcon();
  }

  async renderCurrentPage() {
    if (this.guardPdfEdits()) return;
    if (!this.book) return;
    const token = ++this.renderToken;
    this.updatePageUi();

    if (this.mode === 'pdf' && this.pdfDoc) {
      if (this.scrollMode) {
        await this.buildContinuousScrollPages();
      } else {
        await this.renderPdfMode(token);
      }
    } else {
      this.renderTextMode();
    }
  }

  async renderPdfMode(token) {
    try {
      const page = await this.pdfDoc.getPage(this.currentPage);
      if (token !== this.renderToken) return;

      const baseVp = page.getViewport({ scale: 1 });
      const isPhone = window.innerWidth <= 820;
      const stageW = this.el.stage.clientWidth;
      const stageH = this.el.stage.clientHeight;

      let targetFitW;
      if (this.immersive) {
        // Full phone width edge-to-edge on Android/mobile; fit full viewport height/width cleanly on desktop
        targetFitW = isPhone ? stageW : Math.min(stageW, 1080);
      } else {
        const availWidth = Math.max(280, stageW - 28);
        targetFitW = Math.min(availWidth, 920);
      }

      if (this.zoomMode === 'fit') {
        const widthScale = targetFitW / baseVp.width;
        // On desktop immersive, fit cleanly inside height too if page is taller than screen; on phone fill 100% phone width!
        const heightScale = !isPhone && this.immersive && stageH > 200 ? stageH / baseVp.height : Infinity;
        this.scale = Math.max(0.5, Math.min(3.0, widthScale, heightScale));
      }

      const spreadHalf = this.spreadMode ? this.spreadHalf : 'full';
      const renderRes = await renderPdfPage(this.pdfDoc, this.currentPage, this.el.pdfCanvas, {
        scale: this.scale,
        targetWidth: this.zoomMode === 'fit' && (this.autoCrop || this.spreadMode) ? targetFitW : null,
        autoCrop: this.autoCrop,
        spreadHalf,
      });
      if (token !== this.renderToken) return;

      if (renderRes.effectiveScale && this.zoomMode === 'fit') {
        this.scale = renderRes.effectiveScale;
      }
      if (this.zoomMode === 'fit') {
        this._lastFitScale = this.scale;
      }
      this.el.zoomFitBtn.textContent = `${Math.round(this.scale * 100)}%`;

      this.lastPdfPage = renderRes.page;
      this.lastViewport = renderRes.viewport;
      this.lastTextContent = renderRes.textContent;
      this.lastCropTransform = renderRes.cropTransform;
      renderPdfTextLayer(
        this.lastTextContent,
        this.lastViewport,
        this.el.pdfTextLayer,
        this.lastCropTransform
      );
      this.drawPdfHighlights();
      this.markerWordBoxes = [];
      if (this.highlightPenActive) {
        this.buildMarkerWordBoxes();
      }
      if (this.pdfDirectEditor?.active) {
        this.pdfDirectEditor.renderOverlay();
      }
    } catch (err) {
      if (token === this.renderToken) console.error('PDF render error:', err);
    }
  }

  flashTapEdge(side) {
    const node = side === 'left' ? this.el.tapFlashLeft : this.el.tapFlashRight;
    if (!node) return;
    node.classList.add('show');
    clearTimeout(node._t);
    node._t = setTimeout(() => node.classList.remove('show'), 220);
  }

  drawPdfHighlights() {
    this.renderHighlightsIntoLayer(
      this.el.pdfHighlightLayer,
      this.currentPage,
      this.lastTextContent,
      this.lastViewport,
      this.lastCropTransform,
      true
    );
  }

  renderHighlightsIntoLayer(layer, pageNum, textContent, viewport, cropTransform, scrollToActive = false) {
    if (!layer) return;
    layer.innerHTML = '';
    if (!textContent || !viewport) return;

    const settings = this.callbacks.getSettings();
    const diacritic = settings.diacriticInsensitive !== false;
    const fuzzy = settings.fuzzySearch !== false;

    const applyRectStyle = (box, r) => {
      box.style.left = `${r.left.toFixed(2)}px`;
      box.style.top = `${r.top.toFixed(2)}px`;
      box.style.width = `${r.width.toFixed(2)}px`;
      box.style.height = `${r.height.toFixed(2)}px`;
      if (r.angle) {
        box.style.transformOrigin = '0% 0%';
        box.style.transform = `rotate(${r.angle.toFixed(4)}rad)`;
      }
    };

    // 1. Render Saved Colored User Highlights (space/kerning-resilient + guaranteed rectsFrac fallback!)
    const pageHighlights = (this.book?.highlights || []).filter(
      (h) => h.page === pageNum && ((h.quote && h.quote.length >= 1) || (h.rectsFrac && h.rectsFrac.length))
    );
    const offX = cropTransform?.offsetX || 0;
    const offY = cropTransform?.offsetY || 0;
    const maxW = cropTransform?.displayWidth || viewport.width;
    const maxH = cropTransform?.displayHeight || viewport.height;

    // Group highlight rectangles by color & merge overlapping same-color rects so the same color NEVER double-stacks!
    const rectsByColor = new Map();
    const seenLegacyQuoteColor = new Set();
    const isMainLayer = layer === this.el.pdfHighlightLayer;
    if (isMainLayer) this.renderedHighlightHits = [];

    const calcPxOverlapArea = (groupA, groupB) => {
      let inter = 0;
      for (const a of groupA) {
        for (const b of groupB) {
          const ix = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
          const iy = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
          inter += ix * iy;
        }
      }
      return inter;
    };

    for (const hl of pageHighlights) {
      const colKey = String(hl.color || 'yellow').trim().toLowerCase();
      const hasSavedRects = Array.isArray(hl.rectsFrac) && hl.rectsFrac.length > 0;

      const savedPxRects = hasSavedRects
        ? hl.rectsFrac
            .map((rf) => ({
              left: rf.x * viewport.width - offX,
              top: rf.y * viewport.height - offY,
              width: rf.w * viewport.width,
              height: rf.h * viewport.height,
            }))
            .filter((r) => r.left + r.width >= 0 && r.left <= maxW && r.top + r.height >= 0 && r.top <= maxH)
        : [];

      if (!hasSavedRects && hl.quote) {
        const normQ = normalizeWithMap(hl.quote, true).normalized.replace(/\s+/g, ' ').trim();
        if (normQ) {
          const dedupKey = `${colKey}::${normQ}`;
          if (seenLegacyQuoteColor.has(dedupKey)) continue;
          seenLegacyQuoteColor.add(dedupKey);
        }
      }

      // Fold superscripts (¹²³ -> 123) and paragraph breaks (\n\n -> space) so saved original-format
      // quotes ALWAYS snap pixel-perfect onto the live PDF glyphs!
      const matchQuery = (hl.quote || '')
        .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch)))
        .replace(/\s+/g, ' ')
        .trim();

      const candidateRects = matchQuery
        ? computePdfHighlightRects(
            textContent,
            viewport,
            matchQuery,
            (str) => normalizeWithMap(str, true),
            { diacriticInsensitive: true, fuzzy: false, exactLiteral: true, cropTransform }
          )
        : [];

      // Pick ONLY the SINGLE occurrence the user actually selected (NEVER highlight all identical words on the page!)
      let hlRects = [];
      if (candidateRects.length) {
        const groups = new Map();
        for (const r of candidateRects) {
          const mIdx = r.matchIndex ?? 0;
          if (!groups.has(mIdx)) groups.set(mIdx, []);
          groups.get(mIdx).push(r);
        }

        if (savedPxRects.length) {
          const savedArea = savedPxRects.reduce((s, r) => s + Math.max(1, r.width * r.height), 0);
          let bestGroup = null;
          let bestScore = 0;
          for (const grp of groups.values()) {
            const ov = calcPxOverlapArea(grp, savedPxRects);
            if (ov > bestScore) {
              bestScore = ov;
              bestGroup = grp;
            }
          }
          // Use the exact glyph-calibrated match ONLY when it overlaps the exact spot the user selected!
          if (bestGroup && bestScore / savedArea >= 0.2) {
            hlRects = bestGroup;
          } else {
            hlRects = savedPxRects;
          }
        } else {
          // Legacy highlight without saved rects: render ONLY the first occurrence (never every duplicate word!)
          hlRects = groups.values().next().value || [];
        }
      } else if (savedPxRects.length) {
        hlRects = savedPxRects;
      }

      if (isMainLayer && hlRects.length) {
        this.renderedHighlightHits.push({
          id: hl.id,
          quote: hl.quote || '',
          color: hl.color || 'yellow',
          rects: hlRects,
        });
      }

      if (!rectsByColor.has(colKey)) rectsByColor.set(colKey, []);
      rectsByColor.get(colKey).push(...hlRects);
    }

      // Prevent two DIFFERENT highlight colors from muddying each other on the exact same text box!
      const paintedRects = [];
      for (const [col, list] of rectsByColor.entries()) {
        // Merge overlapping rectangles of the same color on the same line
        const sorted = [...list].sort((a, b) => {
          const tol = Math.min(a.height, b.height) * 0.42;
          if (Math.abs(a.top - b.top) > tol) return a.top - b.top;
          return a.left - b.left;
        });
        const flat = [];
        for (const r of sorted) {
          const prev = flat[flat.length - 1];
          const overlapsSameLine =
            prev &&
            !prev.angle &&
            !r.angle &&
            Math.abs(prev.top - r.top) <= Math.min(prev.height, r.height) * 0.42 &&
            r.left <= prev.left + prev.width + 1;
          if (overlapsSameLine) {
            const right = Math.max(prev.left + prev.width, r.left + r.width);
            const bot = Math.max(prev.top + prev.height, r.top + r.height);
            prev.top = Math.min(prev.top, r.top);
            prev.width = right - prev.left;
            prev.height = bot - prev.top;
          } else {
            flat.push({ ...r });
          }
        }

        for (const r of flat) {
          const rArea = Math.max(1, r.width * r.height);
          const heavilyCovered = paintedRects.some((p) => {
            const ix = Math.max(0, Math.min(r.left + r.width, p.left + p.width) - Math.max(r.left, p.left));
            const iy = Math.max(0, Math.min(r.top + r.height, p.top + p.height) - Math.max(r.top, p.top));
            return (ix * iy) / rArea >= 0.65;
          });
          if (heavilyCovered) continue;
          paintedRects.push(r);

          const box = document.createElement('div');
          if (/^#[0-9a-f]{6}$/i.test(col)) {
            const cr = parseInt(col.slice(1, 3), 16);
            const cg = parseInt(col.slice(3, 5), 16);
            const cb = parseInt(col.slice(5, 7), 16);
            box.className = 'pdf-user-hl-box';
            box.style.background = `rgba(${cr}, ${cg}, ${cb}, 0.45)`;
          } else {
            box.className = `pdf-user-hl-box hl-${col}`;
          }
          applyRectStyle(box, r);
          layer.appendChild(box);
        }
      }

    // 2. Render In-Book Smart Search Highlights ("phrases", AND words, -exclude, diacritics, fuzzy)
    if (!this.searchQuery) return;

    const rects = computePdfHighlightRects(
      textContent,
      viewport,
      this.searchQuery,
      (str) => normalizeWithMap(str, diacritic),
      { diacriticInsensitive: diacritic, fuzzy, exactLiteral: false, cropTransform }
    );

    const activeMatch = this.searchMatches[this.activeMatchIdx];
    const activePageMatchIdx =
      activeMatch && activeMatch.page === pageNum ? activeMatch.pageMatchIdx : -1;

    let activeBoxEl = null;
    for (const r of rects) {
      const box = document.createElement('div');
      const isActive = r.matchIndex === activePageMatchIdx;
      box.className = isActive ? 'pdf-hl-box active' : 'pdf-hl-box';
      applyRectStyle(box, r);
      layer.appendChild(box);
      if (isActive && !activeBoxEl) activeBoxEl = box;
    }

    if (scrollToActive && activeBoxEl) {
      activeBoxEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  renderTextMode() {
    const pageObj = this.pagesText.find((p) => p.page === this.currentPage);
    const pageText = pageObj ? pageObj.text : '';
    const settings = this.callbacks.getSettings();

    const activeMatch = this.searchMatches[this.activeMatchIdx];
    const activePageMatchIdx =
      activeMatch && activeMatch.page === this.currentPage ? activeMatch.pageMatchIdx : -1;

    const pageHighlights = (this.book?.highlights || []).filter((h) => h.page === this.currentPage);
    const editedBadge = pageObj?.edited ? '<span class="edited-page-pill">E edituar</span>' : '';

    this.el.textPageBadge.innerHTML = `Faqja ${this.currentPage} nga ${this.totalPages}${editedBadge}`;
    this.el.textContent.innerHTML = highlightPageTextHtml(
      pageText,
      this.searchQuery,
      activePageMatchIdx,
      {
        diacriticInsensitive: settings.diacriticInsensitive !== false,
        fuzzy: settings.fuzzySearch !== false,
        bionic: Boolean(settings.bionicReading),
        savedHighlights: pageHighlights,
      }
    );

    const activeMark = this.el.textContent.querySelector('[data-active-match="true"]');
    if (activeMark) activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // --- In-Book Search, Voice Search & Heatmap ---
  openSearchBar() {
    this.el.searchBar.hidden = false;
    this.el.searchToggleBtn.classList.add('active');
    this.el.searchInput.focus();
    this.el.searchInput.select();
  }

  toggleSearchBar() {
    if (this.el.searchBar.hidden) this.openSearchBar();
    else this.closeSearchBar();
  }

  closeSearchBar() {
    this.el.searchBar.hidden = true;
    this.el.searchToggleBtn.classList.remove('active');
    this.searchQuery = '';
    this.searchMatches = [];
    this.searchCountsByPage = new Map();
    this.activeMatchIdx = -1;
    this.el.searchInput.value = '';
    this.el.matchCounter.textContent = '';
    this.el.drawerMatchCount.textContent = '0';
    this.renderSearchHeatmap();
    this.renderMatchesDrawer();
    if (this.mode === 'pdf') this.drawPdfHighlights();
    else this.renderTextMode();
  }

  toggleInBookVoiceSearch() {
    if (this.voiceRec) {
      this.voiceRec.stop();
      this.voiceRec = null;
      return;
    }
    this.voiceRec = startVoiceSearch({
      lang: 'sq-AL',
      onStart: () => this.el.voiceSearchBtn.classList.add('listening'),
      onEnd: () => {
        this.el.voiceSearchBtn.classList.remove('listening');
        this.voiceRec = null;
      },
      onError: (msg) => this.callbacks.notify(msg, 'error'),
      onResult: (transcript, isFinal) => {
        this.el.searchInput.value = transcript;
        if (isFinal) this.runInBookSearch(transcript, { autoJump: true });
      },
    });
  }

  runInBookSearch(rawQuery, options = {}) {
    const { autoJump = true, targetPage = null, targetPageMatchIdx = 0 } = options;
    const query = (rawQuery || '').trim();
    this.searchQuery = query;

    if (!query) {
      this.searchMatches = [];
      this.searchCountsByPage = new Map();
      this.activeMatchIdx = -1;
      this.el.matchCounter.textContent = '';
      this.el.drawerMatchCount.textContent = '0';
      this.renderSearchHeatmap();
      this.renderMatchesDrawer();
      if (this.mode === 'pdf') this.drawPdfHighlights();
      else this.renderTextMode();
      return;
    }

    const settings = this.callbacks.getSettings();
    const result = searchInBook(this.pagesText, query, {
      diacriticInsensitive: settings.diacriticInsensitive !== false,
      fuzzy: settings.fuzzySearch !== false,
    });

    this.searchMatches = result.matches;
    this.searchCountsByPage = result.countsByPage;
    this.el.drawerMatchCount.textContent = String(result.totalMatches);
    this.renderSearchHeatmap();

    if (!result.totalMatches) {
      this.activeMatchIdx = -1;
      this.el.matchCounter.textContent = '0 / 0';
      this.renderMatchesDrawer();
      if (this.mode === 'pdf') this.drawPdfHighlights();
      else this.renderTextMode();
      return;
    }

    if (targetPage !== null) {
      const exactIdx = this.searchMatches.findIndex(
        (m) => m.page === targetPage && m.pageMatchIdx === targetPageMatchIdx
      );
      const pageIdx =
        exactIdx !== -1 ? exactIdx : this.searchMatches.findIndex((m) => m.page === targetPage);
      this.activeMatchIdx = pageIdx !== -1 ? pageIdx : 0;
    } else {
      const fromHere = this.searchMatches.findIndex((m) => m.page >= this.currentPage);
      this.activeMatchIdx = fromHere !== -1 ? fromHere : 0;
    }

    this.updateMatchCounter();
    this.renderMatchesDrawer();

    if (autoJump) {
      const hit = this.searchMatches[this.activeMatchIdx];
      if (hit && hit.page !== this.currentPage) this.goToPage(hit.page);
      else if (this.mode === 'pdf') this.drawPdfHighlights();
      else this.renderTextMode();
    }
  }

  renderSearchHeatmap() {
    const track = this.el.heatmapTrack;
    if (!track) return;
    track.innerHTML = '';
    if (!this.searchCountsByPage || !this.searchCountsByPage.size || this.totalPages < 1) return;

    const denom = Math.max(1, this.totalPages - 1);
    const frag = document.createDocumentFragment();
    for (const [pageNum, count] of this.searchCountsByPage.entries()) {
      const pct = this.totalPages === 1 ? 50 : ((pageNum - 1) / denom) * 100;
      const dot = document.createElement('span');
      dot.className = `heatmap-dot${count >= 3 ? ' dense' : ''}`;
      dot.style.left = `${pct}%`;
      dot.title = `Faqja ${pageNum} (${count} ${count === 1 ? 'rezultat' : 'rezultate'})`;
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        const firstIdx = this.searchMatches.findIndex((m) => m.page === pageNum);
        if (firstIdx !== -1) this.jumpToMatch(firstIdx);
        else this.goToPage(pageNum);
      });
      frag.appendChild(dot);
    }
    track.appendChild(frag);
  }

  stepMatch(delta) {
    if (!this.searchMatches.length) return;
    this.activeMatchIdx =
      (this.activeMatchIdx + delta + this.searchMatches.length) % this.searchMatches.length;
    this.jumpToMatch(this.activeMatchIdx);
  }

  jumpToMatch(index) {
    const match = this.searchMatches[index];
    if (!match) return;
    this.activeMatchIdx = index;
    this.updateMatchCounter();
    this.renderMatchesDrawer();

    if (match.page !== this.currentPage) this.goToPage(match.page);
    else if (this.mode === 'pdf') this.drawPdfHighlights();
    else this.renderTextMode();
  }

  updateMatchCounter() {
    if (!this.searchMatches.length) {
      this.el.matchCounter.textContent = this.searchQuery ? '0 / 0' : '';
      return;
    }
    this.el.matchCounter.textContent = `${this.activeMatchIdx + 1} / ${this.searchMatches.length}`;
  }

  // --- Drawer Tabs (TOC, Matches, Notes/Highlights, Bookmarks, Flashcards) ---
  openDrawer(tab = 'matches') {
    this.el.drawer.hidden = false;
    this.switchDrawerTab(tab);
  }

  switchDrawerTab(tab) {
    this.activeDrawerTab = tab;
    this.el.drawer.querySelectorAll('.drawer-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.drawerTab === tab);
    });
    this.el.drawerTocTab.hidden = tab !== 'toc';
    this.el.drawerMatchesTab.hidden = tab !== 'matches';
    this.el.drawerNotesTab.hidden = tab !== 'notes';
    this.el.drawerBookmarksTab.hidden = tab !== 'bookmarks';
    this.el.drawerFlashcardsTab.hidden = tab !== 'flashcards';

    if (tab === 'toc') this.renderTocDrawer();
    else if (tab === 'matches') this.renderMatchesDrawer();
    else if (tab === 'notes') this.renderNotesDrawer();
    else if (tab === 'bookmarks') this.renderBookmarksDrawer();
    else this.renderFlashcardsDrawer();
  }

  renderTocDrawer() {
    const container = this.el.drawerTocTab;
    if (!container) return;
    if (!this.outlineItems.length) {
      container.innerHTML =
        '<div class="drawer-empty">Ky PDF nuk ka tabelë të integruar të kapitujve. Mund të përdorësh <strong>Miniaturat</strong> ose <strong>Faqerojtësit</strong>.</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of this.outlineItems) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `drawer-item toc-item-depth-${item.depth}`;
      btn.innerHTML = `
        <div class="drawer-item-top">
          <span>${escapeHtml(item.title)}</span>
          <span>Fq. ${item.page}</span>
        </div>
      `;
      btn.addEventListener('click', () => {
        this.goToPage(item.page);
        if (window.innerWidth <= 820) this.el.drawer.hidden = true;
      });
      frag.appendChild(btn);
    }
    container.innerHTML = '';
    container.appendChild(frag);
  }

  async openNotesPreviewModal(defaultTab = 'list') {
    if (!this.book || !this.el.notesPreviewModal) return;
    const notes = coalesceContinuousHighlights(this.book.highlights || [], this.pagesText);
    if (this.el.notesPreviewTitle) {
      this.el.notesPreviewTitle.textContent = `Shënimet — ${this.book.title || 'Libër'}`;
    }
    if (this.el.notesPreviewMeta) {
      this.el.notesPreviewMeta.textContent = `${notes.length} ${notes.length === 1 ? 'shënim / theksim' : 'shënime / theksime'}`;
    }
    if (this.el.notesPreviewTabList) {
      this.el.notesPreviewTabList.textContent = `📝 Lista (${notes.length})`;
    }
    const hasNotes = notes.length > 0;
    if (this.el.notesPreviewDownloadPdfBtn) this.el.notesPreviewDownloadPdfBtn.disabled = !hasNotes;
    if (this.el.notesPreviewAppendPdfBtn) this.el.notesPreviewAppendPdfBtn.disabled = !hasNotes;

    this._notesPreviewDirtyPdf = true;
    this.el.notesPreviewModal.hidden = false;
    await this.setNotesPreviewTab(defaultTab);
  }

  closeNotesPreviewModal() {
    this._notesPreviewRenderToken = (this._notesPreviewRenderToken || 0) + 1;
    if (this.el.notesPreviewModal) this.el.notesPreviewModal.hidden = true;
    if (this._notesPreviewPdfDoc) {
      try {
        this._notesPreviewPdfDoc.destroy();
      } catch {
        // ignore
      }
      this._notesPreviewPdfDoc = null;
    }
  }

  async setNotesPreviewTab(tab) {
    const isPdf = tab !== 'list';
    this.el.notesPreviewTabPdf?.classList.toggle('active', isPdf);
    this.el.notesPreviewTabPdf?.setAttribute('aria-selected', String(isPdf));
    this.el.notesPreviewTabList?.classList.toggle('active', !isPdf);
    this.el.notesPreviewTabList?.setAttribute('aria-selected', String(!isPdf));
    if (this.el.notesPreviewPdfStage) this.el.notesPreviewPdfStage.hidden = !isPdf;
    if (this.el.notesPreviewListStage) this.el.notesPreviewListStage.hidden = isPdf;

    if (isPdf) {
      if (this._notesPreviewDirtyPdf) {
        await this.renderNotesPreviewPdf();
      }
    } else {
      this.renderNotesPreviewList();
    }
  }

  async renderNotesPreviewPdf() {
    const stage = this.el.notesPreviewPdfStage;
    if (!stage || !this.book) return;
    const renderToken = (this._notesPreviewRenderToken = (this._notesPreviewRenderToken || 0) + 1);

    const notes = this.book.highlights || [];
    if (!notes.length) {
      stage.innerHTML =
        '<div class="notes-preview-empty">Nuk ke ende asnjë theksim ose shënim për këtë libër.<br><br>Shtyp <strong>🖍 Thekso</strong> mbi tekstin e librit ose <strong>+ Shënim</strong> dhe këtu do të shohësh menjëherë se si duket faqja e librit me shënimet e tua.</div>';
      this._notesPreviewDirtyPdf = false;
      return;
    }

    stage.innerHTML = '<div class="notes-preview-empty">Duke përgatitur pamjen e faqes së librit...</div>';

    try {
      const { bytes, pageCount } = await buildBookSummaryPdfBytes(
        this.book,
        [595.28, 841.89],
        this.pagesText
      );
      if (renderToken !== this._notesPreviewRenderToken || this.el.notesPreviewModal?.hidden) return;

      if (this._notesPreviewPdfDoc) {
        try {
          await this._notesPreviewPdfDoc.destroy();
        } catch {
          // ignore
        }
      }
      const previewDoc = await loadPdfDocument(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      );
      if (renderToken !== this._notesPreviewRenderToken || this.el.notesPreviewModal?.hidden) {
        try {
          await previewDoc.destroy();
        } catch {
          // ignore
        }
        return;
      }
      this._notesPreviewPdfDoc = previewDoc;

      const bodyW = Math.max(280, (this.el.notesPreviewPdfStage.parentElement?.clientWidth || 720) - 36);
      const targetCssW = Math.min(680, bodyW);
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5) * 1.4, 3);
      this._notesPreviewZoom = 1;

      const frag = document.createDocumentFragment();
      for (let p = 1; p <= previewDoc.numPages; p++) {
        const pdfPage = await previewDoc.getPage(p);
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

      if (renderToken !== this._notesPreviewRenderToken || this.el.notesPreviewModal?.hidden) return;
      stage.innerHTML = '';
      stage.appendChild(frag);
      this._notesPreviewDirtyPdf = false;
    } catch (err) {
      if (renderToken !== this._notesPreviewRenderToken || this.el.notesPreviewModal?.hidden) return;
      console.error('Notes PDF preview render failed:', err);
      stage.innerHTML = `<div class="notes-preview-empty">Nuk u hap pamja e shënimeve: ${escapeHtml(err.message)}</div>`;
    }
  }

  renderNotesPreviewList() {
    const stage = this.el.notesPreviewListStage;
    if (!stage || !this.book) return;
    const notes = coalesceContinuousHighlights(this.book.highlights || [], this.pagesText);

    if (this.el.notesPreviewMeta) {
      this.el.notesPreviewMeta.textContent = `${notes.length} ${notes.length === 1 ? 'shënim / theksim' : 'shënime / theksime'}`;
    }
    if (this.el.notesPreviewTabList) {
      this.el.notesPreviewTabList.textContent = `📝 Lista (${notes.length})`;
    }
    const hasNotes = notes.length > 0;
    if (this.el.notesPreviewDownloadPdfBtn) this.el.notesPreviewDownloadPdfBtn.disabled = !hasNotes;
    if (this.el.notesPreviewAppendPdfBtn) this.el.notesPreviewAppendPdfBtn.disabled = !hasNotes;

    if (!notes.length) {
      stage.innerHTML =
        '<div class="notes-preview-empty">Ky libër nuk ka ende asnjë theksim ose shënim.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const h of notes) {
      const card = document.createElement('div');
      card.className = 'notes-preview-list-item';
      card.innerHTML = `
        <div class="notes-preview-list-top">
          <span>— fq. ${h.page || 1}</span>
          <div class="notes-preview-list-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-act="jump">Shko te faqja</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="edit">Ndrysho</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="del" aria-label="Fshi shënimin">Fshi</button>
          </div>
        </div>
        ${h.quote ? `<div class="notes-preview-list-quote">${escapeHtml(h.quote)}</div>` : ''}
        ${h.note ? `<div class="notes-preview-list-note">Shënim: ${escapeHtml(h.note)}</div>` : ''}
      `;
      card.querySelector('[data-act="jump"]').addEventListener('click', () => {
        this.closeNotesPreviewModal();
        this.goToPage(h.page || 1);
      });
      card.querySelector('[data-act="edit"]').addEventListener('click', () => {
        this.closeNotesPreviewModal();
        this.openNoteModal('', h.id, h);
      });
      card.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await this.deleteHighlightsByIds(h.mergedIds?.length ? h.mergedIds : [h.id]);
        this._notesPreviewDirtyPdf = true;
        this.renderNotesPreviewList();
      });
      frag.appendChild(card);
    }

    stage.innerHTML = '';
    stage.appendChild(frag);
  }

  async handleExportNotesPdf() {
    if (!this.book) return;
    if (!(this.book.highlights || []).length) {
      this.callbacks.notify('Ky libër nuk ka ende asnjë theksim ose shënim.', 'info');
      return;
    }
    try {
      this.callbacks.notify('Duke gjeneruar përmbledhjen PDF të shënimeve...', 'info');
      await exportBookNotesToPdf(this.book, this.pagesText);
      this.callbacks.notify('Përmbledhja PDF e shënimeve të këtij libri u shkarkua!', 'success');
    } catch (err) {
      console.error('PDF notes export failed:', err);
      this.callbacks.notify(`Gabim gjatë eksportimit PDF: ${err.message}`, 'error');
    }
  }

  async handleAppendNotesToBookPdf() {
    if (!this.book) return;
    if (!(this.book.highlights || []).length) {
      this.callbacks.notify('Shto së pari të paktën një theksim ose shënim në këtë libër.', 'info');
      return;
    }
    try {
      this.callbacks.notify('Duke shtuar përmbledhjen e shënimeve në fund të PDF-së...', 'info');
      const rawBuf = await this.callbacks.getPdfBuffer(this.book, () => {});
      if (!rawBuf) throw new Error('Skedari PDF i këtij libri nuk u gjet.');

      const result = await appendNotesSummaryToBookPdf(rawBuf, this.book, this.pagesText);
      this.book.pageCount = result.totalPages;
      this.book.notesSummaryPagesCount = result.addedPagesCount;

      // Keep pagesText in sync with the new summary pages
      const cleanPages = (this.pagesText || []).filter((p) => p.page < result.firstSummaryPageNum);
      const summaryText = (this.book.highlights || [])
        .map((h) => `Faqja ${h.page || 1}: ${h.quote || ''} ${h.note || ''}`.trim())
        .join('\n');
      for (let i = 0; i < result.addedPagesCount; i++) {
        cleanPages.push({
          page: result.firstSummaryPageNum + i,
          text: i === 0 ? `Përmbledhja e Shënimeve — ${this.book.title}\n${summaryText}` : '',
        });
      }
      this.pagesText = cleanPages;

      await this.callbacks.onSaveModifiedPdf?.(
        this.book.id,
        result.buffer,
        this.pagesText,
        result.firstSummaryPageNum,
        {
          totalPages: result.totalPages,
          notesSummaryPagesCount: result.addedPagesCount,
        }
      );

      // Reload live PDF.js document and jump straight to the newly appended summary page at the end!
      if (this.pdfDoc) {
        try {
          await this.pdfDoc.destroy();
        } catch {
          // ignore
        }
      }
      this.pdfDoc = await loadPdfDocument(result.buffer);
      this.totalPages = this.pdfDoc.numPages;
      this.el.totalPagesSpan.textContent = String(this.totalPages);
      this.el.pageSlider.max = String(this.totalPages);
      this.thumbsBuiltForBookId = null;
      this.scrollBuiltForKey = null;

      if (window.innerWidth <= 820) this.el.drawer.hidden = true;
      await this.goToPage(result.firstSummaryPageNum);
      this.callbacks.notify(
        `U shtuan ${result.addedPagesCount} faqe shënimesh në fund të PDF-së së këtij libri!`,
        'success'
      );
    } catch (err) {
      console.error('Append notes to PDF failed:', err);
      this.callbacks.notify(`Nuk u shtuan shënimet në PDF: ${err.message}`, 'error');
    }
  }

  renderNotesDrawer() {
    const notes = coalesceContinuousHighlights(this.book?.highlights || [], this.pagesText);
    if (this.el.drawerNotesCount) this.el.drawerNotesCount.textContent = String(notes.length);
    const container = this.el.drawerNotesTab;
    if (!container) return;

    const frag = document.createDocumentFragment();
    const undoSlot = document.createElement('div');
    undoSlot.className = 'note-undo-slot';
    undoSlot.setAttribute('aria-live', 'polite');
    frag.appendChild(undoSlot);

    const status = document.createElement('p');
    status.className = 'muted-sm';
    status.setAttribute('data-notes-sync-status', '');
    status.setAttribute('role', 'status');
    status.textContent = this.callbacks.getNotesSyncStatus?.() || '';
    frag.appendChild(status);

    const topBar = document.createElement('div');
    topBar.className = 'notes-drawer-actions';
    topBar.innerHTML = `
      <div class="notes-drawer-row">
        <button type="button" class="btn btn-primary btn-sm" style="flex:1;justify-content:center;" data-act="add-note">+ Shënim</button>
        <details class="notes-actions-menu">
          <summary class="btn btn-secondary btn-sm">⋯ Më shumë</summary>
          <div class="notes-actions-panel">
            <button type="button" data-act="preview-pdf">Shiko pamjen PDF</button>
            <button type="button" data-act="export-pdf">Shkarko shënimet si PDF</button>
            <button type="button" data-act="append-pdf">Shto shënimet në fund të librit</button>
          </div>
        </details>
      </div>
    `;
    topBar.querySelector('[data-act="preview-pdf"]').addEventListener('click', () => this.openNotesPreviewModal('pdf'));
    topBar.querySelector('[data-act="add-note"]').addEventListener('click', () => this.openNoteModal(''));
    topBar.querySelector('[data-act="append-pdf"]').addEventListener('click', () => this.handleAppendNotesToBookPdf());
    topBar.querySelector('[data-act="export-pdf"]').addEventListener('click', () => this.handleExportNotesPdf());
    topBar.addEventListener('click', (event) => {
      if (event.target.closest('button')) topBar.querySelector('details').open = false;
    });
    frag.appendChild(topBar);

    if (!notes.length) {
      const empty = document.createElement('div');
      empty.className = 'drawer-empty';
      empty.innerHTML = 'Nuk ke ende theksime ose shënime për këtë libër. Shtyp <strong>🖍 Thekso</strong> dhe rrëshqit gishtin mbi fjalët, ose kliko <strong>+ Shënim</strong>.';
      frag.appendChild(empty);
    } else {
      for (const h of notes) {
        const card = document.createElement('div');
        card.className = 'drawer-item';
        card.style.cursor = 'pointer';
        const isCustomHex = /^#[0-9a-f]{6}$/i.test(h.color || '');
        const swatchHtml = isCustomHex
          ? `<span class="note-swatch" style="background:${escapeHtml(h.color)};"></span>`
          : `<span class="note-swatch ${escapeHtml(h.color || 'yellow')}"></span>`;
        card.innerHTML = `
          <div class="drawer-item-top">
            <span>${swatchHtml}Faqja ${h.page || 1}</span>
            <div>
              <button type="button" class="btn-reader-sm" data-act="edit-note">Ndrysho</button>
              <button type="button" class="reader-tab-close" aria-label="Fshi shënimin">Fshi</button>
            </div>
          </div>
          ${h.quote ? `<div class="drawer-item-snippet"><em>"${escapeHtml(h.quote)}"</em></div>` : ''}
          ${h.note ? `<div class="drawer-item-snippet" style="color:var(--text);">${escapeHtml(h.note)}</div>` : ''}
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('[data-act="edit-note"]')) {
            this.openNoteModal('', h.id, h);
            return;
          }
          if (e.target.classList.contains('reader-tab-close')) {
            this.deleteHighlightsByIds(h.mergedIds?.length ? h.mergedIds : [h.id]);
            return;
          }
          this.goToPage(h.page || 1);
          if (window.innerWidth <= 820) this.el.drawer.hidden = true;
        });
        frag.appendChild(card);
      }
    }

    container.innerHTML = '';
    container.appendChild(frag);
    this.callbacks.onNotesViewRendered?.();
  }

  renderMatchesDrawer() {
    const container = this.el.drawerMatchesTab;
    if (!this.searchQuery) {
      container.innerHTML =
        '<div class="drawer-empty">Shtyp ikonën e kërkimit lart për të kërkuar fjalë brenda këtij libri.</div>';
      return;
    }
    if (!this.searchMatches.length) {
      container.innerHTML = '<div class="drawer-empty">Nuk u gjet asnjë rezultat në këtë libër.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    this.searchMatches.forEach((m, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `drawer-item${idx === this.activeMatchIdx ? ' active' : ''}`;
      btn.innerHTML = `
        <div class="drawer-item-top">
          <span>Faqja ${m.page}${m.fuzzy ? ' • afërsi' : ''}</span>
          <span>#${idx + 1}</span>
        </div>
        <div class="drawer-item-snippet">${m.snippetHtml}</div>
      `;
      btn.addEventListener('click', () => {
        this.jumpToMatch(idx);
        if (window.innerWidth <= 820) this.el.drawer.hidden = true;
      });
      frag.appendChild(btn);
    });

    container.innerHTML = '';
    container.appendChild(frag);
  }

  toggleCurrentPageBookmark() {
    if (!this.book) return;
    const bookmarks = Array.isArray(this.book.bookmarks) ? [...this.book.bookmarks] : [];
    const existingIdx = bookmarks.findIndex((b) => b.page === this.currentPage);

    if (existingIdx !== -1) {
      bookmarks.splice(existingIdx, 1);
      this.callbacks.notify(`U hoq faqerojtësi nga faqja ${this.currentPage}.`);
    } else {
      const pageObj = this.pagesText.find((p) => p.page === this.currentPage);
      const preview = (pageObj?.text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
      bookmarks.push({
        page: this.currentPage,
        preview: preview || `Faqja ${this.currentPage}`,
        createdAt: Date.now(),
      });
      bookmarks.sort((a, b) => a.page - b.page);
      this.callbacks.notify(`U ruajt faqja ${this.currentPage} te faqerojtësit!`, 'success');
    }

    this.book.bookmarks = bookmarks;
    this.updateBookmarkIcon();
    this.renderBookmarksDrawer();
    this.callbacks.onBookmarksChange(this.book.id, bookmarks);
  }

  updateBookmarkIcon() {
    if (!this.book) return;
    const isMarked = (this.book.bookmarks || []).some((b) => b.page === this.currentPage);
    this.el.bookmarkToggleBtn.classList.toggle('bookmarked', isMarked);
  }

  renderBookmarksDrawer() {
    const bookmarks = this.book?.bookmarks || [];
    this.el.drawerBookmarkCount.textContent = String(bookmarks.length);
    const container = this.el.drawerBookmarksTab;

    if (!bookmarks.length) {
      container.innerHTML =
        '<div class="drawer-empty">Nuk ke ende faqerojtës në këtë libër. Kliko ikonën e faqerojtësit lart.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    bookmarks.forEach((bm) => {
      const row = document.createElement('div');
      row.className = `drawer-item${bm.page === this.currentPage ? ' active' : ''}`;
      row.innerHTML = `
        <div class="drawer-item-top">
          <span>Faqja ${bm.page}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-act="del-bm" aria-label="Fshi faqerojtësin">Fshi</button>
        </div>
        <div class="drawer-item-snippet"></div>
      `;
      row.querySelector('.drawer-item-snippet').textContent = bm.preview || `Faqja ${bm.page}`;
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-act="del-bm"]')) return;
        this.goToPage(bm.page);
        if (window.innerWidth <= 820) this.el.drawer.hidden = true;
      });
      row.querySelector('[data-act="del-bm"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!this.book) return;
        this.book.bookmarks = (this.book.bookmarks || []).filter((b) => b.page !== bm.page);
        this.updateBookmarkIcon();
        this.renderBookmarksDrawer();
        await this.callbacks.onBookmarksChange?.(this.book.id, this.book.bookmarks);
      });
      frag.appendChild(row);
    });

    container.innerHTML = '';
    container.appendChild(frag);
  }

  renderFlashcardsDrawer() {
    const cards = this.book?.flashcards || [];
    this.el.drawerFlashcardCount.textContent = String(cards.length);
    const container = this.el.drawerFlashcardsTab;
    if (!container) return;

    if (!cards.length) {
      container.innerHTML =
        '<div class="drawer-empty">Nuk ke kartela studimi për këtë libër. Kliko <strong>+ Kartelë</strong> në shiritin lart.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    const practiceBtn = document.createElement('button');
    practiceBtn.type = 'button';
    practiceBtn.className = 'btn btn-primary btn-sm';
    practiceBtn.style.width = '100%';
    practiceBtn.style.justifyContent = 'center';
    practiceBtn.style.marginBottom = '10px';
    practiceBtn.textContent = `Përsërit ${cards.length} kartelat e këtij libri`;
    practiceBtn.addEventListener('click', () => {
      if (this.book) this.callbacks.onOpenFlashcardStudy(this.book.id);
    });
    frag.appendChild(practiceBtn);

    cards.forEach((fc) => {
      const row = document.createElement('div');
      row.className = 'drawer-item';
      row.innerHTML = `
        <div class="drawer-item-top">
          <span>Faqja ${fc.page || 1}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-act="del-fc" aria-label="Fshi kartelën">Fshi</button>
        </div>
        <div class="drawer-item-snippet"><strong>${escapeHtml(fc.front)}</strong><br>${escapeHtml(fc.back)}</div>
      `;
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-act="del-fc"]')) return;
        this.goToPage(fc.page || 1);
        if (window.innerWidth <= 820) this.el.drawer.hidden = true;
      });
      row.querySelector('[data-act="del-fc"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!this.book) return;
        await this.callbacks.onDeleteFlashcard?.(this.book.id, fc.id);
      });
      frag.appendChild(row);
    });

    container.innerHTML = '';
    container.appendChild(frag);
  }
}
