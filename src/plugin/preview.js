// 쓰기 미리보기 · 승인 모달. 볼트에 뭔가 만들기 전에 무엇을 만들고 무엇을 고치는지 보여 주고 허락을 받는다.
// 고치는 노트는 바뀌는 줄만 보여 준다 (초록 = 더해짐, 빨강 = 빠짐)
const { Modal } = require('obsidian');
const { diffLines, changedOnly } = require('../core/diff');

const OPEN_MAX = 3; // 이만큼까지는 펼쳐 두고, 많으면 접어서 목록이 한눈에 들어오게

class PreviewModal extends Modal {
  // items = [{ op, path, label, content, status: 'folder' | 'new' | 'change' | 'append', prev? }]
  constructor(app, T, items, resolve) {
    super(app);
    this.T = T;
    this.items = items;
    this.resolve = resolve;
    this.answered = false;
  }

  onOpen() {
    const { contentEl, T, items } = this;
    contentEl.addClass('lwt-preview');
    const count = (s) => items.filter((it) => it.status === s).length;
    // 전부 wiki 안에 쓰는 거면(요리 · 청소 · 규칙 반영) 재료로 위키 노트를 만든다고 말한다
    const wikiOnly = items.length > 0 && !items.some((it) => /(^|\/)wiki\/answers\//.test(it.path)) && items.every((it) => /(^|\/)wiki(\/|$)/.test(it.path) && it.op !== 'folder');
    contentEl.createEl('h3', { text: T.t(!count('new') && !count('folder') ? 'preview.titleChange' : wikiOnly ? 'preview.titleWiki' : 'preview.title') });
    const sum = contentEl.createDiv({ cls: 'lwt-preview-sum' });
    for (const s of ['folder', 'new', 'change', 'append']) if (count(s)) sum.createSpan({ cls: `lwt-badge is-${s}`, text: `${T.t('preview.' + s)} ${count(s)}` });
    const list = contentEl.createDiv({ cls: 'lwt-preview-list' });
    const shown = items.filter((it) => it.status !== 'folder').length <= OPEN_MAX;
    for (const it of items) this.row(list, it, shown);
    const btns = contentEl.createDiv({ cls: 'lwt-preview-buttons' });
    const ok = btns.createEl('button', { cls: 'mod-cta', text: T.t('preview.apply') });
    const no = btns.createEl('button', { text: T.t('preview.cancel') });
    ok.addEventListener('click', () => this.answer(true));
    no.addEventListener('click', () => this.answer(false));
    setTimeout(() => ok.focus(), 0);
  }

  row(list, it, open) {
    const { T } = this;
    const row = list.createEl(it.content ? 'details' : 'div', { cls: 'lwt-preview-item' });
    if (it.content && open) row.setAttr('open', '');
    const head = row.createEl(it.content ? 'summary' : 'div', { cls: 'lwt-preview-path' });
    head.createSpan({ cls: `lwt-badge is-${it.status}`, text: T.t('preview.' + it.status) });
    head.createSpan({ text: it.label || it.path });
    if (!it.content) return;
    const body = row.createDiv({ cls: 'lwt-preview-body' });
    if (it.status === 'change') {
      for (const r of changedOnly(diffLines(it.prev, it.content))) {
        body.createDiv({ cls: `lwt-diff is-${r.type}`, text: (r.type === 'add' ? '+ ' : r.type === 'del' ? '- ' : '  ') + r.text });
      }
    } else body.setText(it.content.trim());
  }

  answer(v) {
    if (this.answered) return;
    this.answered = true;
    this.resolve(v);
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    if (!this.answered) this.answer(false);
  }
}

// 쓰기마다 지금 볼트와 견주어 새 노트인지 고침인지 정한다. 달라질 게 없는 것은 뺀다
async function confirmWrites(app, T, items) {
  const rows = [];
  for (const it of items) {
    const f = app.vault.getAbstractFileByPath(it.path);
    if (it.op === 'folder') {
      if (!f) rows.push({ ...it, status: 'folder' });
    } else if (it.op === 'append') rows.push({ ...it, status: 'append' });
    else if (!f) rows.push({ ...it, status: 'new' });
    else if (!Array.isArray(f.children)) {
      const prev = await app.vault.read(f);
      if (it.op !== 'note' && prev !== it.content) rows.push({ ...it, status: 'change', prev });
    }
  }
  if (!rows.length) return true;
  return new Promise((resolve) => new PreviewModal(app, T, rows, resolve).open());
}

module.exports = { confirmWrites };
