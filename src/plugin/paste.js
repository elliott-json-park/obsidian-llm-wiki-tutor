// 글을 붙여넣거나 적는 창. AI 의 답을 여기에 붙여넣으면 엔진이 노트로 쪼갠다. 클립보드를 몰래 읽지 않는다.
// opts: { title, help, placeholder, apply, rows, value }. value 가 있으면 그 글을 골라 둔 채로 보여 준다 (복사가 안 될 때 직접 복사하게)
const { Modal } = require('obsidian');

class PasteModal extends Modal {
  constructor(app, T, resolve, opts = {}) {
    super(app);
    this.T = T;
    this.resolve = resolve;
    this.opts = opts;
    this.answered = false;
  }

  onOpen() {
    const { contentEl, T, opts } = this;
    contentEl.addClass('lwt-paste');
    contentEl.createEl('h3', { text: opts.title || T.t('paste.title') });
    contentEl.createEl('p', { cls: 'lwt-paste-help', text: opts.help || T.t('paste.help') });
    const ta = contentEl.createEl('textarea', { cls: 'lwt-paste-area', attr: { rows: String(opts.rows || 14), placeholder: opts.placeholder || T.t('paste.placeholder'), 'aria-label': opts.title || T.t('paste.title') } });
    const btns = contentEl.createDiv({ cls: 'lwt-preview-buttons' });
    const ok = btns.createEl('button', { cls: 'mod-cta', text: opts.apply || T.t('paste.apply') });
    if (opts.value != null) ta.value = opts.value;
    else btns.createEl('button', { text: T.t('paste.later') }).addEventListener('click', () => this.answer(null));
    const sync = () => (ok.disabled = !ta.value.trim());
    sync();
    ta.addEventListener('input', sync);
    const go = () => ta.value.trim() && this.answer(ta.value);
    ok.addEventListener('click', go);
    // 한 줄 묻기는 Enter 로, 긴 글은 Ctrl/Cmd + Enter 로
    ta.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || !(e.ctrlKey || e.metaKey || (opts.rows && !e.shiftKey))) return;
      e.preventDefault();
      go();
    });
    setTimeout(() => {
      ta.focus();
      if (opts.value != null) ta.select();
    }, 0);
  }

  answer(v) {
    if (this.answered) return;
    this.answered = true;
    this.resolve(v);
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    if (!this.answered) this.answer(null);
  }
}

function askPaste(app, T, opts) {
  return new Promise((resolve) => new PasteModal(app, T, resolve, opts).open());
}

module.exports = { askPaste };
