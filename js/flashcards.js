/**
 * Flashcards (Kartela Studimi) Manager for Libroteka
 * - Create / delete flashcards tied to a specific book & page
 * - Interactive Flip-Card Study Modal (front/back flip, progress, "E dija" vs "Përsërit")
 * - One-click UTF-8 BOM CSV export formatted cleanly for Anki import
 */

import { escapeHtml } from './search-engine.js';

export class FlashcardsManager {
  constructor(callbacks) {
    this.callbacks = callbacks; // { getBooks, onSaveBookFlashcards, onJumpToBookPage, notify }

    this.createBookId = null;
    this.createPage = 1;

    // Study session state
    this.studyDeck = [];
    this.studyIdx = 0;
    this.studyFlipped = false;
    this.studyKnownCount = 0;

    this.cacheDom();
    this.bindEvents();
  }

  cacheDom() {
    this.el = {
      // Create Modal
      createModal: document.getElementById('flashcardCreateModal'),
      createForm: document.getElementById('flashcardCreateForm'),
      createMeta: document.getElementById('flashcardCreateMeta'),
      frontInput: document.getElementById('flashcardFrontInput'),
      backInput: document.getElementById('flashcardBackInput'),
      closeCreateBtn: document.getElementById('closeFlashcardCreateBtn'),
      cancelCreateBtn: document.getElementById('cancelFlashcardCreateBtn'),

      // Study Modal
      studyModal: document.getElementById('flashcardStudyModal'),
      studyTitle: document.getElementById('flashcardStudyTitle'),
      studyProgress: document.getElementById('flashcardStudyProgress'),
      closeStudyBtn: document.getElementById('closeFlashcardStudyBtn'),
      studyCard: document.getElementById('studyFlipCard'),
      studyFrontText: document.getElementById('studyCardFrontText'),
      studyBackText: document.getElementById('studyCardBackText'),
      studySourceMeta: document.getElementById('studyCardSourceMeta'),
      flipBtn: document.getElementById('studyFlipBtn'),
      repeatBtn: document.getElementById('studyRepeatBtn'),
      knownBtn: document.getElementById('studyKnownBtn'),
      studyDoneBox: document.getElementById('studyDoneBox'),
      studyDoneStats: document.getElementById('studyDoneStats'),
      studyRestartBtn: document.getElementById('studyRestartBtn'),
      studyStage: document.getElementById('studyCardStage'),

      // Global Flashcards View
      viewBookFilter: document.getElementById('flashcardsBookFilter'),
      viewList: document.getElementById('flashcardsList'),
      viewStats: document.getElementById('flashcardsStats'),
      practiceAllBtn: document.getElementById('practiceFlashcardsBtn'),
      exportCsvBtn: document.getElementById('exportFlashcardsCsvBtn'),
    };
  }

  bindEvents() {
    this.el.createForm?.addEventListener('submit', (e) => this.handleCreateSubmit(e));
    this.el.closeCreateBtn?.addEventListener('click', () => (this.el.createModal.hidden = true));
    this.el.cancelCreateBtn?.addEventListener('click', () => (this.el.createModal.hidden = true));
    this.el.createModal?.addEventListener('click', (e) => {
      if (e.target === this.el.createModal) this.el.createModal.hidden = true;
    });

    this.el.closeStudyBtn?.addEventListener('click', () => (this.el.studyModal.hidden = true));
    this.el.studyModal?.addEventListener('click', (e) => {
      if (e.target === this.el.studyModal) this.el.studyModal.hidden = true;
    });

    this.el.studyCard?.addEventListener('click', () => this.toggleFlip());
    this.el.flipBtn?.addEventListener('click', () => this.toggleFlip());
    this.el.repeatBtn?.addEventListener('click', () => this.answerCard(false));
    this.el.knownBtn?.addEventListener('click', () => this.answerCard(true));
    this.el.studyRestartBtn?.addEventListener('click', () => {
      this.studyIdx = 0;
      this.studyKnownCount = 0;
      this.renderStudyCard();
    });

    this.el.viewBookFilter?.addEventListener('change', () => this.renderGlobalView());
    this.el.practiceAllBtn?.addEventListener('click', () => {
      const bookId = this.el.viewBookFilter?.value || 'all';
      this.startStudy(bookId);
    });
    this.el.exportCsvBtn?.addEventListener('click', () => {
      const bookId = this.el.viewBookFilter?.value || 'all';
      this.exportAnkiCsv(bookId);
    });
  }

  getAllCards(bookIdFilter = 'all') {
    const books = this.callbacks.getBooks();
    const out = [];
    for (const book of books) {
      if (bookIdFilter !== 'all' && book.id !== bookIdFilter) continue;
      for (const card of book.flashcards || []) {
        out.push({
          ...card,
          bookId: book.id,
          bookTitle: book.title,
        });
      }
    }
    return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  openCreateModal(book, pageNum, prefillBack = '') {
    this.createBookId = book.id;
    this.createPage = pageNum || 1;
    this.el.createMeta.textContent = `${book.title} • Faqja ${this.createPage}`;
    this.el.frontInput.value = '';
    this.el.backInput.value = (prefillBack || '').trim();
    this.el.createModal.hidden = false;
    setTimeout(() => this.el.frontInput.focus(), 50);
  }

  async handleCreateSubmit(e) {
    e.preventDefault();
    const front = this.el.frontInput.value.trim();
    const back = this.el.backInput.value.trim();
    if (!front || !back) return;

    const books = this.callbacks.getBooks();
    const book = books.find((b) => b.id === this.createBookId);
    if (!book) return;

    const nextCards = [
      {
        id: `fc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        front,
        back,
        page: this.createPage,
        createdAt: Date.now(),
      },
      ...(book.flashcards || []),
    ];

    this.el.createModal.hidden = true;
    await this.callbacks.onSaveBookFlashcards(book.id, nextCards);
    this.callbacks.notify('Kartela e studimit u ruajt!', 'success');
    this.renderGlobalView();
  }

  async deleteCard(bookId, cardId) {
    const books = this.callbacks.getBooks();
    const book = books.find((b) => b.id === bookId);
    if (!book) return;
    const nextCards = (book.flashcards || []).filter((c) => c.id !== cardId);
    await this.callbacks.onSaveBookFlashcards(book.id, nextCards);
    this.callbacks.notify('Kartela u fshi.');
    this.renderGlobalView();
  }

  renderGlobalView() {
    if (!this.el.viewList) return;
    const books = this.callbacks.getBooks();
    const prevVal = this.el.viewBookFilter.value || 'all';

    // Populate filter dropdown
    this.el.viewBookFilter.innerHTML = `<option value="all">Të gjithë librat</option>`;
    for (const b of books) {
      const cnt = (b.flashcards || []).length;
      if (cnt > 0) {
        const opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = `${b.title} (${cnt})`;
        this.el.viewBookFilter.appendChild(opt);
      }
    }
    const stillValid =
      prevVal === 'all' || Array.from(this.el.viewBookFilter.options).some((o) => o.value === prevVal);
    this.el.viewBookFilter.value = stillValid ? prevVal : 'all';

    const cards = this.getAllCards(this.el.viewBookFilter.value);
    const totalAll = this.getAllCards('all').length;

    this.el.viewStats.textContent =
      totalAll === 0
        ? 'Krijo kartela studimi direkt nga çdo libër dhe eksportoji për Anki.'
        : `${cards.length} ${cards.length === 1 ? 'kartelë' : 'kartela'} studimi`;

    this.el.practiceAllBtn.disabled = cards.length === 0;
    this.el.exportCsvBtn.disabled = cards.length === 0;

    if (!cards.length) {
      this.el.viewList.innerHTML = `
        <div class="search-placeholder">
          <h3>Nuk ke ende kartela studimi</h3>
          <p>Hap cilindo libër dhe kliko butonin <strong>+ Kartelë</strong> (ose selekto një fjali në Pamjen Tekst) për të krijuar kartela Pyetje → Përgjigje.</p>
        </div>
      `;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const card of cards) {
      const item = document.createElement('article');
      item.className = 'flashcard-item card';
      item.innerHTML = `
        <div class="flashcard-item-head">
          <button type="button" class="flashcard-source-link">${escapeHtml(card.bookTitle)} • Faqja ${card.page || 1}</button>
          <button type="button" class="btn-card-icon delete" title="Fshi kartelën" aria-label="Fshi kartelën">&times;</button>
        </div>
        <div class="flashcard-q"><strong>Pyetje:</strong> ${escapeHtml(card.front)}</div>
        <div class="flashcard-a"><strong>Përgjigje:</strong> ${escapeHtml(card.back)}</div>
      `;

      item.querySelector('.flashcard-source-link').addEventListener('click', () => {
        this.callbacks.onJumpToBookPage(card.bookId, card.page || 1);
      });
      item.querySelector('.delete').addEventListener('click', () => {
        this.deleteCard(card.bookId, card.id);
      });

      frag.appendChild(item);
    }

    this.el.viewList.innerHTML = '';
    this.el.viewList.appendChild(frag);
  }

  // --- Interactive Flip-Card Practice ---
  startStudy(bookIdFilter = 'all') {
    const cards = this.getAllCards(bookIdFilter);
    if (!cards.length) {
      this.callbacks.notify('Nuk ka kartela për përsëritje.', 'info');
      return;
    }
    this.studyDeck = [...cards];
    this.studyIdx = 0;
    this.studyKnownCount = 0;
    this.studyFlipped = false;

    const books = this.callbacks.getBooks();
    const targetBook = bookIdFilter !== 'all' ? books.find((b) => b.id === bookIdFilter) : null;
    this.el.studyTitle.textContent = targetBook ? `Përsëritje: ${targetBook.title}` : 'Përsëritje e Kartelave';
    this.el.studyModal.hidden = false;
    this.renderStudyCard();
  }

  renderStudyCard() {
    if (this.studyIdx >= this.studyDeck.length) {
      this.el.studyStage.hidden = true;
      this.el.studyDoneBox.hidden = false;
      this.el.studyProgress.textContent = 'Përfundoi!';
      this.el.studyDoneStats.textContent = `Dije ${this.studyKnownCount} nga ${this.studyDeck.length} kartela.`;
      return;
    }

    this.el.studyStage.hidden = false;
    this.el.studyDoneBox.hidden = true;
    this.studyFlipped = false;
    this.el.studyCard.classList.remove('flipped');

    const card = this.studyDeck[this.studyIdx];
    this.el.studyProgress.textContent = `${this.studyIdx + 1} / ${this.studyDeck.length}`;
    this.el.studyFrontText.textContent = card.front;
    this.el.studyBackText.textContent = card.back;
    this.el.studySourceMeta.textContent = `${card.bookTitle} • Faqja ${card.page || 1}`;
  }

  toggleFlip() {
    this.studyFlipped = !this.studyFlipped;
    this.el.studyCard.classList.toggle('flipped', this.studyFlipped);
  }

  answerCard(known) {
    if (known) {
      this.studyKnownCount++;
    } else {
      // Push to end of deck for another pass
      const current = this.studyDeck[this.studyIdx];
      if (current && this.studyDeck.length < 200) {
        this.studyDeck.push(current);
      }
    }
    this.studyIdx++;
    this.renderStudyCard();
  }

  // --- Anki UTF-8 BOM CSV Export ---
  exportAnkiCsv(bookIdFilter = 'all') {
    const cards = this.getAllCards(bookIdFilter);
    if (!cards.length) {
      this.callbacks.notify('Nuk ka kartela për të eksportuar.', 'info');
      return;
    }

    const csvEscape = (val) => `"${String(val || '').replace(/"/g, '""').replace(/\r?\n/g, '<br>')}"`;
    const rows = cards.map((c) => {
      const tag = (c.bookTitle || 'libroteka')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      return `${csvEscape(c.front)},${csvEscape(c.back)},${csvEscape(`libroteka ${tag} faqja_${c.page || 1}`)}`;
    });

    // UTF-8 BOM ensures Anki & Excel read Albanian ë / ç flawlessly
    const csvContent = '\uFEFF' + rows.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `libroteka-anki-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.callbacks.notify(`U eksportuan ${cards.length} kartela (.csv gati për Anki)!`, 'success');
  }
}
