// 고르는 창 둘: "수업 처음부터"(수업만 / 노트까지 / 취소) 와 예 · 아니요 한 번
const { Modal } = require('obsidian');

class ChoiceModal extends Modal {
  // choices = [{ value, label, desc?, cls? }]. 닫으면 null
  constructor(app, title, body, choices, resolve) {
    super(app);
    Object.assign(this, { title, body, choices, resolve, answered: false });
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('lwt-restart');
    contentEl.createEl('h3', { text: this.title });
    if (this.body) contentEl.createEl('p', { text: this.body });
    const rich = this.choices.some((c) => c.desc);
    const box = contentEl.createDiv({ cls: rich ? 'lwt-choices' : 'lwt-preview-buttons' });
    for (const c of this.choices) {
      const b = box.createEl('button', { cls: c.cls || '' });
      b.createDiv({ cls: 'lwt-choice-label', text: c.label });
      if (c.desc) b.createDiv({ cls: 'lwt-choice-desc', text: c.desc });
      b.addEventListener('click', () => this.answer(c.value));
    }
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

const choose = (app, title, body, choices) => new Promise((resolve) => new ChoiceModal(app, title, body, choices, resolve).open());

const askRestart = (app, T, root) =>
  choose(app, T.t('restart.title'), '', [
    { value: 'lessons', label: T.t('restart.lessonsOnly'), desc: T.t('restart.lessonsOnlyDesc') },
    { value: 'wipe', label: T.t('restart.wipeNotes'), desc: T.t('restart.wipeNotesDesc', { root }), cls: 'is-danger' },
    { value: null, label: T.t('preview.cancel') },
  ]);

const askYes = async (app, T, title, body, yes) => (await choose(app, title, body, [{ value: true, label: yes, cls: 'mod-cta' }, { value: null, label: T.t('preview.cancel') }])) === true;

module.exports = { askRestart, askYes };
