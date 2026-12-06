/**
 * Editorial Quote Image Card Generator & Android Share Utility
 * Renders a crisp 1080x1350 PNG card from a selected book quote,
 * supports 4 themes, Web Share API (Android WhatsApp/Instagram/etc.), and direct PNG download.
 */

const QUOTE_THEMES = {
  cream: {
    bgTop: '#FAF6EE',
    bgBottom: '#EFE6D5',
    accent: '#C85A32',
    text: '#1D1A16',
    muted: '#6E6458',
    border: 'rgba(200, 90, 50, 0.22)',
  },
  night: {
    bgTop: '#1A1B22',
    bgBottom: '#101116',
    accent: '#E58A5B',
    text: '#F4F0E8',
    muted: '#A19A8F',
    border: 'rgba(229, 138, 91, 0.28)',
  },
  terracotta: {
    bgTop: '#C95A33',
    bgBottom: '#8F3618',
    accent: '#FDE8D7',
    text: '#FFFFFF',
    muted: 'rgba(255, 245, 238, 0.8)',
    border: 'rgba(255, 255, 255, 0.26)',
  },
  sage: {
    bgTop: '#EEF3EC',
    bgBottom: '#DCE6D8',
    accent: '#2F6B4E',
    text: '#19261F',
    muted: '#4E6356',
    border: 'rgba(47, 107, 78, 0.24)',
  },
};

export class QuoteCardStudio {
  constructor(notify) {
    this.notify = notify;
    this.book = null;
    this.page = 1;
    this.themeKey = 'cream';

    this.cacheDom();
    this.bindEvents();
  }

  cacheDom() {
    this.el = {
      modal: document.getElementById('quoteCardModal'),
      closeBtn: document.getElementById('closeQuoteCardBtn'),
      textInput: document.getElementById('quoteCardTextInput'),
      canvas: document.getElementById('quoteCardCanvas'),
      themeBtns: document.querySelectorAll('[data-quote-theme]'),
      shareBtn: document.getElementById('quoteCardShareBtn'),
      downloadBtn: document.getElementById('quoteCardDownloadBtn'),
    };
  }

  bindEvents() {
    this.el.closeBtn?.addEventListener('click', () => (this.el.modal.hidden = true));
    this.el.modal?.addEventListener('click', (e) => {
      if (e.target === this.el.modal) this.el.modal.hidden = true;
    });

    this.el.textInput?.addEventListener('input', () => this.renderCanvas());
    this.el.themeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.themeKey = btn.dataset.quoteTheme;
        this.el.themeBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.renderCanvas();
      });
    });

    this.el.downloadBtn?.addEventListener('click', () => this.downloadPng());
    this.el.shareBtn?.addEventListener('click', () => this.shareNative());
  }

  open(book, pageNum, initialQuote = '') {
    this.book = book;
    this.page = pageNum || 1;
    this.el.textInput.value = (initialQuote || '').trim().slice(0, 480);
    this.el.modal.hidden = false;

    // Show Share button if browser supports sharing files (Android Chrome!)
    const canShareFiles = typeof navigator.canShare === 'function';
    if (this.el.shareBtn) {
      this.el.shareBtn.hidden = !canShareFiles;
    }

    this.renderCanvas();
    setTimeout(() => this.el.textInput.focus(), 50);
  }

  wrapTextLines(ctx, text, maxWidth) {
    const paragraphs = text.split(/\n+/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (!words.length) {
        lines.push('');
        continue;
      }
      let current = words[0];
      for (let i = 1; i < words.length; i++) {
        const test = `${current} ${words[i]}`;
        if (ctx.measureText(test).width <= maxWidth) {
          current = test;
        } else {
          lines.push(current);
          current = words[i];
        }
      }
      lines.push(current);
    }
    return lines;
  }

  renderCanvas() {
    const canvas = this.el.canvas;
    if (!canvas || !this.book) return;

    const W = 1080;
    const H = 1350;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const theme = QUOTE_THEMES[this.themeKey] || QUOTE_THEMES.cream;

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, theme.bgTop);
    grad.addColorStop(1, theme.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Subtle editorial frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, W - 112, H - 112);

    // Giant decorative opening quote mark
    ctx.fillStyle = theme.accent;
    ctx.font = '700 180px Georgia, serif';
    ctx.fillText('“', 102, 245);

    // Quote body (auto-scale font size based on length)
    const rawQuote = this.el.textInput.value.trim() || 'Shkruaj ose selekto një citat nga libri...';
    const maxTextWidth = W - 220;
    let fontSize = 54;
    if (rawQuote.length > 160) fontSize = 46;
    if (rawQuote.length > 260) fontSize = 38;
    if (rawQuote.length > 360) fontSize = 33;

    ctx.fillStyle = theme.text;
    ctx.font = `500 ${fontSize}px Georgia, "Times New Roman", serif`;
    const lines = this.wrapTextLines(ctx, rawQuote, maxTextWidth).slice(0, 14);
    const lineHeight = Math.round(fontSize * 1.48);

    const totalTextH = lines.length * lineHeight;
    let startY = Math.max(300, Math.round((H - 280 - totalTextH) / 2) + 120);

    for (const line of lines) {
      ctx.fillText(line, 110, startY);
      startY += lineHeight;
    }

    // Accent divider line
    const footerY = H - 225;
    ctx.fillStyle = theme.accent;
    ctx.fillRect(110, footerY, 84, 5);

    // Book title & author & page
    ctx.fillStyle = theme.text;
    ctx.font = '700 34px Inter, -apple-system, sans-serif';
    const titleStr =
      this.book.title.length > 42 ? `${this.book.title.slice(0, 41)}…` : this.book.title;
    ctx.fillText(titleStr, 110, footerY + 56);

    ctx.fillStyle = theme.muted;
    ctx.font = '500 26px Inter, -apple-system, sans-serif';
    const subParts = [];
    if (this.book.author) subParts.push(this.book.author);
    subParts.push(`Faqja ${this.page}`);
    ctx.fillText(subParts.join('  •  '), 110, footerY + 100);

    // Brand watermark bottom-right
    ctx.textAlign = 'right';
    ctx.font = '600 24px Georgia, serif';
    ctx.fillStyle = theme.muted;
    ctx.fillText('Libroteka', W - 110, H - 102);
    ctx.textAlign = 'left';
  }

  getCanvasBlob() {
    return new Promise((resolve) => {
      this.el.canvas.toBlob((blob) => resolve(blob), 'image/png', 0.95);
    });
  }

  async downloadPng() {
    const blob = await this.getCanvasBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `citat-${this.book?.id || 'liber'}-fq${this.page}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.notify('Karta e citatit u shkarkua si PNG!', 'success');
  }

  async shareNative() {
    try {
      const blob = await this.getCanvasBlob();
      if (!blob) return;
      const file = new File([blob], `citat-fq${this.page}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: this.book?.title || 'Citat nga Libroteka',
          text: `"${this.el.textInput.value.trim()}" — ${this.book?.title || ''}`,
          files: [file],
        });
      } else {
        await this.downloadPng();
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        await this.downloadPng();
      }
    }
  }
}
