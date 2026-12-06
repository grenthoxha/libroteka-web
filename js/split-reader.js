/**
 * Secondary Split-Screen Reader Pane for Desktop Book Comparison
 * Allows viewing and navigating a second PDF book right next to the primary Reader.
 */

import { loadPdfDocument, renderPdfPage } from './pdf-engine.js';

export class SplitComparisonReader {
  constructor(callbacks) {
    this.callbacks = callbacks; // { getBooks, getPdfBuffer, getBookPages, notify }
    this.active = false;
    this.book = null;
    this.pdfDoc = null;
    this.currentPage = 1;
    this.totalPages = 1;
    this.renderToken = 0;

    this.cacheDom();
    this.bindEvents();
  }

  cacheDom() {
    this.el = {
      pane: document.getElementById('splitReaderPane'),
      bookSelect: document.getElementById('splitBookSelect'),
      closeBtn: document.getElementById('closeSplitReaderBtn'),
      prevBtn: document.getElementById('splitPrevPageBtn'),
      nextBtn: document.getElementById('splitNextPageBtn'),
      pageLabel: document.getElementById('splitPageLabel'),
      stage: document.getElementById('splitReaderStage'),
      canvas: document.getElementById('splitPdfCanvas'),
      loading: document.getElementById('splitReaderLoading'),
    };
  }

  bindEvents() {
    this.el.closeBtn?.addEventListener('click', () => this.close());
    this.el.bookSelect?.addEventListener('change', () => {
      const id = this.el.bookSelect.value;
      const target = this.callbacks.getBooks().find((b) => b.id === id);
      if (target) this.loadBook(target);
    });
    this.el.prevBtn?.addEventListener('click', () => this.goToPage(this.currentPage - 1));
    this.el.nextBtn?.addEventListener('click', () => this.goToPage(this.currentPage + 1));

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!this.active || !this.pdfDoc) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => this.renderCurrentPage(), 180);
    });
  }

  open(primaryBookId) {
    const books = this.callbacks.getBooks();
    if (!books.length) return;

    this.active = true;
    this.el.pane.hidden = false;
    this.populateBookSelect(primaryBookId);

    // Pick a different book than primary by default if available
    const candidate = books.find((b) => b.id !== primaryBookId) || books[0];
    this.el.bookSelect.value = candidate.id;
    this.loadBook(candidate);
  }

  async close() {
    this.active = false;
    this.el.pane.hidden = true;
    if (this.pdfDoc) {
      try {
        await this.pdfDoc.destroy();
      } catch {
        // ignore
      }
      this.pdfDoc = null;
    }
    this.book = null;
    document.getElementById('readerSplitToggleBtn')?.classList.remove('active');
  }

  populateBookSelect(primaryBookId) {
    const books = this.callbacks.getBooks();
    this.el.bookSelect.innerHTML = '';
    for (const b of books) {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.id === primaryBookId ? `${b.title} (aktual)` : b.title;
      this.el.bookSelect.appendChild(opt);
    }
  }

  async loadBook(book) {
    this.book = book;
    this.currentPage = Math.max(1, book.lastReadPage || 1);
    this.totalPages = book.pageCount || 1;
    this.el.loading.hidden = false;

    try {
      if (this.pdfDoc) {
        await this.pdfDoc.destroy();
        this.pdfDoc = null;
      }
      const buf = await this.callbacks.getPdfBuffer(book, () => {});
      if (!buf) {
        this.callbacks.notify('Skedari PDF i librit të dytë nuk u gjet.', 'error');
        return;
      }
      this.pdfDoc = await loadPdfDocument(buf);
      this.totalPages = this.pdfDoc.numPages;
      if (this.currentPage > this.totalPages) this.currentPage = 1;
      await this.renderCurrentPage();
    } catch (err) {
      console.error('Split reader load error:', err);
      this.callbacks.notify(`Gabim në librin e dytë: ${err.message}`, 'error');
    } finally {
      this.el.loading.hidden = true;
    }
  }

  async goToPage(pageNum) {
    if (!this.pdfDoc) return;
    this.currentPage = Math.max(1, Math.min(pageNum, this.totalPages));
    this.el.stage.scrollTop = 0;
    await this.renderCurrentPage();
  }

  async renderCurrentPage() {
    if (!this.pdfDoc) return;
    const token = ++this.renderToken;
    this.el.pageLabel.textContent = `Fq ${this.currentPage}/${this.totalPages}`;
    this.el.prevBtn.disabled = this.currentPage <= 1;
    this.el.nextBtn.disabled = this.currentPage >= this.totalPages;

    const page = await this.pdfDoc.getPage(this.currentPage);
    if (token !== this.renderToken) return;
    const baseVp = page.getViewport({ scale: 1 });
    const availW = Math.max(260, this.el.stage.clientWidth - 24);
    const scale = Math.max(0.45, Math.min(1.8, availW / baseVp.width));

    await renderPdfPage(this.pdfDoc, this.currentPage, this.el.canvas, { scale });
  }
}
