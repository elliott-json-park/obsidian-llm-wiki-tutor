// 진행 지도. 오른쪽 사이드바. 위에서부터
//  도넛(한 칸 = 레슨 하나)과 지금 레슨 · 지금 할 일 · 복습 퀴즈 · 내 위키 · 두 코스 목록 · 필기 노트.
// 지금 할 일(taskEl)과 내 위키(hubEl)는 자주 바뀌어서 따로 그린다. 위쪽(mainEl)은 단계가 넘어갈 때마다 다시 그린다. 필기 노트 칸(notesEl)은 따로 두고 한 줄씩 덧붙인다 (쓰는 중인 글이 끊기지 않게).
const { ItemView, setIcon } = require('obsidian');

const { wikiStats } = require('../core/raws');
const realmode = require('../core/realmode');

const VIEW_TYPE = 'llm-wiki-tutor-map';
const WRITE_MS = 24; // 한 글자 쓰는 시간. 말풍선 타자 속도(kit/pet.js)와 같다

// **굵게** · `코드` 만 받는 작은 마크다운을 DOM 으로
function fillInline(el, text) {
  el.empty();
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let at = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > at) el.appendText(text.slice(at, m.index));
    if (m[1] != null) el.createEl('strong', { text: m[1] });
    else el.createEl('code', { text: m[2] });
    at = m.index + m[0].length;
  }
  if (at < text.length) el.appendText(text.slice(at));
}
const plain = (t) => String(t).replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

// 필기 한 줄의 모양 (core/lessons/notes.js 머리말): '## 소제목' · '1. 번호 줄' · '말 — 설명' · 그 밖은 점 목록
const NUM_RE = /^(\d+[.)]) (.*)$/;
function noteKind(text) {
  if (text.startsWith('## ')) return 'head';
  return NUM_RE.test(text) ? 'num' : 'item';
}
function setNoteKind(li, text) {
  const kind = noteKind(text);
  li.toggleClass('is-head', kind === 'head');
  li.toggleClass('is-num', kind === 'num');
}
// 쓰는 동안 보일 글자 (꾸밈 기호 없이)
const notePlain = (text) => plain(text.replace(/^## /, ''));
function fillNote(li, text) {
  setNoteKind(li, text);
  li.empty();
  let body = text.replace(/^## /, '');
  const m = noteKind(text) === 'num' && body.match(NUM_RE);
  if (m) {
    li.createSpan({ cls: 'lwt-note-num', text: m[1] });
    body = m[2];
  }
  const at = body.indexOf(' — ');
  if (at > 0) {
    fillInline(li.createSpan({ cls: 'lwt-note-key' }), body.slice(0, at));
    fillInline(li.createSpan({ cls: 'lwt-note-desc' }), body.slice(at + 3));
  } else fillInline(li.createSpan(), body);
}

// 눌러서 쓰는 줄을 글쇠로도 쓸 수 있게
function pressable(el, fn) {
  el.setAttr('role', 'button');
  el.setAttr('tabindex', '0');
  el.addEventListener('click', fn);
  el.addEventListener('keydown', (e) => {
    if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    fn(e);
  });
}

class MapView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return this.plugin.T.t('map.title');
  }

  getIcon() {
    return 'map';
  }

  async onOpen() {
    this.contentEl.addClass('lwt-map');
    this.headEl = this.contentEl.createDiv();
    this.taskEl = this.contentEl.createDiv({ cls: 'lwt-map-task' });
    this.hubEl = this.contentEl.createDiv({ cls: 'lwt-hub' });
    this.mainEl = this.contentEl.createDiv();
    this.viewLesson = null; // 필기 칸에서 고른 지난 레슨 (null 이면 지금 레슨)
    this.notesEl = this.contentEl.createDiv({ cls: 'lwt-notes' });
    this.writing = []; // 써야 할 줄 { li, text }
    this.writeTimer = null;
    this.render();
    this.renderHub();
  }

  async onClose() {
    this.stopWriting();
    this.contentEl.empty();
  }

  // 도넛: 레슨 수만큼 칸. 끝난 칸은 진하게, 지금 칸은 강조, 나머지는 옅게
  donut(el, lessons, finished, cur) {
    const n = lessons.length;
    const R = 44;
    const r = 30;
    const C = 56;
    const gap = 0.045; // 칸 사이 틈 (라디안)
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 112 112');
    svg.setAttribute('class', 'lwt-donut');
    const arc = (a0, a1, cls) => {
      const p = (a, rad) => [C + Math.cos(a) * rad, C + Math.sin(a) * rad];
      const [x0, y0] = p(a0, R);
      const [x1, y1] = p(a1, R);
      const [x2, y2] = p(a1, r);
      const [x3, y3] = p(a0, r);
      const big = a1 - a0 > Math.PI ? 1 : 0;
      const d = `M${x0},${y0} A${R},${R} 0 ${big} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${big} 0 ${x3},${y3} Z`;
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', 'lwt-donut-seg ' + cls);
      svg.appendChild(path);
    };
    lessons.forEach((l, i) => {
      const a0 = -Math.PI / 2 + (i / n) * Math.PI * 2 + gap / 2;
      const a1 = -Math.PI / 2 + ((i + 1) / n) * Math.PI * 2 - gap / 2;
      arc(a0, a1, finished.has(l.id) ? 'is-done' : l.id === cur ? 'is-cur' : 'is-todo');
    });
    const done = lessons.filter((l) => finished.has(l.id)).length;
    const pct = Math.round((done / n) * 100);
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', '56');
    text.setAttribute('y', '60');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('class', 'lwt-donut-pct');
    text.textContent = `${pct}%`;
    svg.appendChild(text);
    const sub = document.createElementNS(ns, 'text');
    sub.setAttribute('x', '56');
    sub.setAttribute('y', '74');
    sub.setAttribute('text-anchor', 'middle');
    sub.setAttribute('class', 'lwt-donut-sub');
    sub.textContent = `${done} / ${n}`;
    svg.appendChild(sub);
    el.appendChild(svg);
  }

  render() {
    const { mainEl: el, headEl, plugin } = this;
    if (!el) return;
    const T = plugin.T;
    const E = plugin.engine;
    const p = E.progress;
    const lessons = E.lessons();
    const finished = new Set(p.finished || []);
    const cur = p.lessonId;
    // 다시 그려도 글쇠로 옮겨 온 자리를 잃지 않게
    const focused = el.ownerDocument.activeElement;
    const focusKey = focused && el.contains(focused) ? focused.getAttribute('data-key') : null;
    el.empty();
    headEl.empty();

    // 머리: 도넛 + 지금 레슨 + 버튼
    const head = headEl.createDiv({ cls: 'lwt-map-head' });
    this.donut(head.createDiv({ cls: 'lwt-map-donut' }), lessons, finished, cur);
    const now = head.createDiv({ cls: 'lwt-map-now' });
    const curL = E.lesson(cur);
    const again = E.reviewing();
    const allDone = E.allDone() && !again;
    const busy = E.running && E.job;
    const eyebrow = busy ? T.t('map.job') : allDone ? T.t('map.allDone') : again ? T.t('map.againLabel') : curL ? T.t('map.nowLabel') : T.t('map.notStarted');
    now.createDiv({ cls: 'lwt-map-eyebrow', text: eyebrow });
    now.createDiv({ cls: 'lwt-map-now-title', text: busy ? T.t('job.' + E.job) : allDone ? T.t('map.allDoneSub') : curL ? E.text(curL.title) : T.t('map.notStartedSub') });
    if (curL && !allDone && !busy) {
      // 안쪽 단계 수는 연출까지 세서 사용자에겐 뜻이 없다. 얼마나 왔는지는 막대로, 남은 건 시간으로
      const r = Math.min(1, p.stepIndex / curL.steps.length);
      const bar = now.createDiv({ cls: 'lwt-map-bar', attr: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(r * 100)), 'aria-label': E.text(curL.title) } });
      bar.createDiv({ cls: 'lwt-map-bar-fill' }).style.width = `${Math.round(r * 100)}%`;
      now.createDiv({ cls: 'lwt-map-now-sub', text: T.t(p.stepIndex ? 'map.minLeft' : 'map.min', { min: Math.max(1, Math.ceil(curL.minutes * (1 - r))) }) });
    }
    if (p.back) now.createDiv({ cls: 'lwt-map-now-sub', text: T.t('map.bookmark', { title: E.text(E.lesson(p.back.lessonId).title) }) });
    const btns = now.createDiv({ cls: 'lwt-map-btns' });
    if (E.running) btns.createEl('button', { cls: 'lwt-map-go', text: T.t(busy ? 'map.stopJob' : 'map.pause') }).addEventListener('click', () => E.pause());
    else if (!allDone) btns.createEl('button', { cls: 'mod-cta lwt-map-go', text: curL && (p.stepIndex || finished.size) ? T.t('cmd.resume') : T.t('map.start') }).addEventListener('click', () => plugin.withStage(() => E.resume()));
    if (p.back && !E.running) btns.createEl('button', { text: T.t('map.toBookmark') }).addEventListener('click', () => plugin.withStage(() => E.open(p.back.lessonId)));

    // 복습 퀴즈: 배운 지 며칠 지난 문제가 있을 때만
    const due = E.dueQuizzes().length;
    if (due && !E.running) {
      const q = headEl.createDiv({ cls: 'lwt-map-review' });
      const txt = q.createDiv();
      txt.createDiv({ cls: 'lwt-map-review-title', text: T.t('quiz.title') });
      txt.createDiv({ cls: 'lwt-map-now-sub', text: T.t('quiz.due', { n: Math.min(5, due) }) });
      q.createEl('button', { cls: allDone ? 'mod-cta' : '', text: T.t('quiz.go') }).addEventListener('click', () => plugin.withStage(() => E.reviewQuiz()));
    }
    this.renderTask();
    if (this.hubBusy !== E.running || this.hubGrad !== plugin.habit.graduated()) this.renderHub();

    // 목록
    const courses = [
      { id: 'A', name: T.t('map.courseA'), list: lessons.filter((l) => l.course === 'A') },
      { id: 'B', name: T.t('map.courseB'), list: lessons.filter((l) => l.course === 'B') },
    ];
    // 코스마다 접었다 펴기. 정한 적 없으면 다 마친 코스만 접어 둔다
    const fold = (plugin.state.mapFold = plugin.state.mapFold || {});
    for (const c of courses) {
      const done = c.list.filter((l) => finished.has(l.id)).length;
      const folded = fold[c.id] ?? done === c.list.length;
      const sec = el.createDiv({ cls: 'lwt-map-course' + (folded ? ' is-folded' : '') });
      const h = sec.createDiv({ cls: 'lwt-map-course-head' });
      h.setAttr('data-key', 'course-' + c.id);
      h.setAttr('aria-expanded', String(!folded));
      h.createSpan({ cls: 'lwt-map-fold', text: '▾' });
      h.createSpan({ cls: 'lwt-map-course-name', text: c.name });
      h.createSpan({ cls: 'lwt-map-count', text: `${done}/${c.list.length}` });
      pressable(h, () => {
        fold[c.id] = !folded;
        plugin.saveSoon();
        this.render();
      });
      // 기초 코스 건너뛰기: 들은 걸로 치고, 그 코스에서 만들었을 노트를 만들어 둔다
      if (c.id === 'A' && done < c.list.length) {
        const skip = h.createEl('button', { cls: 'lwt-map-skip', text: T.t('map.skipA') });
        skip.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          if (await E.skipCourse('A')) plugin.notice(T.t('map.skippedA'));
        });
      }
      const rows = sec.createDiv({ cls: 'lwt-map-rows' });
      for (const l of c.list) {
        const locked = !finished.has(l.id) && l.id !== cur && !!E.blocker(l.id);
        const state = finished.has(l.id) ? 'done' : l.id === cur ? 'cur' : locked ? 'locked' : 'todo';
        const row = rows.createDiv({ cls: `lwt-map-lesson is-${state}` });
        row.createSpan({ cls: 'lwt-map-mark' });
        row.createSpan({ cls: 'lwt-map-id', text: l.id });
        row.createSpan({ cls: 'lwt-map-name', text: E.text(l.title) });
        row.createSpan({ cls: 'lwt-map-min', text: locked ? '🔒' : `${l.minutes}′` });
        row.setAttr('data-key', l.id);
        row.setAttr('aria-label', locked ? E.lockedText(l.id) : T.t('map.row.' + state, { title: E.text(l.title) }));
        if (locked) row.setAttr('aria-disabled', 'true');
        pressable(row, () => (locked ? plugin.notice(E.lockedText(l.id)) : plugin.withStage(() => E.open(l.id))));
        // 하던 레슨은 누르면 이어진다. 처음부터 듣고 싶으면 이 버튼
        if (l.id === cur && p.stepIndex > 0 && state === 'cur') {
          const re = row.createEl('button', { cls: 'lwt-map-again clickable-icon', attr: { 'aria-label': T.t('map.fromStart') } });
          setIcon(re, 'rotate-ccw');
          re.addEventListener('click', (ev) => {
            ev.stopPropagation();
            plugin.withStage(() => E.start(l.id));
          });
        }
      }
    }

    const foot = el.createDiv({ cls: 'lwt-map-foot' });
    const reset = foot.createEl('button', { cls: 'lwt-map-reset', text: T.t('cmd.restart') });
    reset.addEventListener('click', () => plugin.restartPrompt());

    if (focusKey) {
      const back = el.querySelector(`[data-key="${focusKey}"]`);
      if (back) back.focus({ preventScroll: true });
    }

    // 레슨이 바뀌었으면 필기 칸도 그 레슨으로
    if (this.curLesson !== cur) {
      this.curLesson = cur;
      this.viewLesson = null;
      this.renderNotes();
    }
  }

  // 지금 할 일 (고양이 머리 위 칸과 같은 것)
  renderTask() {
    const { taskEl: el, plugin } = this;
    if (!el) return;
    const T = plugin.T;
    const t = plugin.engine.task;
    el.empty();
    el.toggleClass('is-hidden', !t);
    if (!t) return;
    el.createDiv({ cls: 'lwt-map-task-label', text: T.t('task.title') });
    const line = el.createDiv({ cls: 'lwt-map-task-text', text: t.text });
    if (t.need > 1) line.createSpan({ cls: 'lwt-map-task-count', text: `${t.have || 0}/${t.need}` });
    const btns = el.createDiv({ cls: 'lwt-map-btns' });
    const add = (label, key) => btns.createEl('button', { text: label }).addEventListener('click', () => plugin.host.onTask && plugin.host.onTask(key));
    if (t.hint) add(T.t('task.hint'), 'hint');
    if (t.help) add(t.help, 'help');
  }

  // 내 위키: 연습 폴더의 위키가 지금 어떤지. 수료하면 요리 · 물어보기 · 청소를 여기서 바로 한다
  async renderHub() {
    const { hubEl: el, plugin } = this;
    if (!el) return;
    const E = plugin.engine;
    const T = plugin.T;
    const turn = (this.hubTurn = (this.hubTurn || 0) + 1);
    this.hubBusy = E.running;
    this.hubGrad = plugin.habit.graduated();
    const s = await wikiStats(plugin).catch((e) => void console.error('[LLM Wiki Tutor] stats', e));
    if (turn !== this.hubTurn) return; // 세는 사이에 또 바뀌었다
    el.empty();
    el.toggleClass('is-hidden', !s);
    if (!s) return;
    el.createDiv({ cls: 'lwt-map-course-name', text: T.t('hub.title') });
    const nums = el.createDiv({ cls: 'lwt-hub-nums' });
    for (const [k, v] of [['raws', s.raws], ['notes', s.notes], ['links', s.links]]) {
      const c = nums.createDiv({ cls: 'lwt-hub-num' });
      c.createDiv({ cls: 'lwt-hub-n', text: String(v) });
      c.createDiv({ cls: 'lwt-hub-k', text: T.t('hub.' + k) });
    }
    const tips = el.createDiv({ cls: 'lwt-hub-tips' });
    const tip = (text, fn) => {
      const d = tips.createDiv({ cls: 'lwt-hub-tip', text });
      if (fn) {
        d.addClass('is-link');
        pressable(d, fn);
      }
    };
    if (s.fresh) tip(T.t('hub.fresh', { n: s.fresh }));
    const name = (path) => path.split('/').pop().replace(/\.md$/, '');
    if (s.orphans.length) tip(T.t('hub.orphans', { n: s.orphans.length, name: name(s.orphans[0]) }), () => E.openNote(s.orphans[0]));
    if (s.missing.length) tip(T.t('hub.missing', { n: s.missing.length, name: s.missing[0] }));
    if (!this.hubGrad) {
      if (s.notes) tip(T.t('hub.later'));
      return;
    }
    if (!s.fresh && !s.orphans.length && !s.missing.length) tip(T.t('hub.tidy'));
    if (!plugin.habit.wroteToday()) tip(T.t('hub.noLines'));
    const btns = el.createDiv({ cls: 'lwt-hub-btns' });
    const add = (key, icon, fn, cta) => {
      const b = btns.createEl('button', { cls: cta ? 'mod-cta' : '' });
      setIcon(b.createSpan({ cls: 'lwt-hub-icon' }), icon);
      b.createSpan({ text: T.t('hub.' + key) });
      b.disabled = E.running;
      b.addEventListener('click', fn);
      return b;
    };
    add('today', 'pencil', () => plugin.habit.openToday(), !s.fresh && !plugin.habit.wroteToday());
    const cook = add('cook', 'chef-hat', () => plugin.cook(), s.fresh > 0);
    if (!s.fresh) {
      cook.disabled = true;
      cook.setAttr('aria-label', T.t('real.noFresh'));
    }
    add('ask', 'message-circle-question', () => plugin.ask());
    add('clean', 'search-check', () => plugin.clean());
    const mode = realmode.modeOf(E);
    const foot = el.createDiv({ cls: 'lwt-hub-foot' });
    foot.createSpan({ text: mode ? T.t('hub.mode', { mode: T.t(mode === 'folder' ? 'real.modeClaude' : 'real.modeOther') }) : T.t('hub.noMode') });
    const snap = (plugin.state.snapshots || {}).hub;
    if (snap && !E.running && (snap.created.length || (snap.replaced || []).length)) {
      foot.createEl('button', { cls: 'lwt-map-reset', text: T.t('hub.undo') }).addEventListener('click', () => plugin.undoHub());
    }
  }

  /* ── 필기 노트 ── */

  stopWriting() {
    clearInterval(this.writeTimer);
    this.writeTimer = null;
    this.writing = [];
  }

  // 필기 칸 전체를 지금 적힌 줄로 다시 그린다 (쓰는 연출 없이)
  renderNotes() {
    const { notesEl: el, plugin } = this;
    if (!el) return;
    const T = plugin.T;
    const E = plugin.engine;
    const N = plugin.notes;
    this.stopWriting();
    el.empty();
    const cur = E.progress.lessonId;
    const id = this.viewLesson || cur;
    this.notesLesson = id;
    const old = id !== cur; // 지난 레슨은 필기 전부를 보여 준다
    const L = E.lesson(id);
    const all = N.all(id);
    const lines = old ? all : N.lines();

    const head = el.createDiv({ cls: 'lwt-notes-head' });
    head.createSpan({ cls: 'lwt-notes-title', text: T.t('notes.title') });
    const btns = head.createDiv({ cls: 'lwt-map-btns' });
    this.allBtn = null;
    if (all.length && !old) {
      const btn = btns.createEl('button', { cls: 'lwt-notes-all', text: T.t('notes.showAll') });
      btn.disabled = all.every((t) => lines.includes(t));
      btn.addEventListener('click', () => N.showAll());
      this.allBtn = btn;
    }
    if (all.length) btns.createEl('button', { cls: 'lwt-notes-all', text: T.t('notes.save') }).addEventListener('click', () => N.saveToVault(id));
    // 지난 레슨의 필기 골라 보기
    const list = E.lessons().filter((l) => (l.id === cur || E.progress.finished.includes(l.id)) && N.all(l.id).length);
    if (list.length > 1 || (list.length && list[0].id !== id)) {
      const sel = el.createEl('select', { cls: 'dropdown lwt-notes-pick', attr: { 'aria-label': T.t('notes.pick') } });
      if (!list.some((l) => l.id === id) && L) list.unshift(L);
      for (const l of list) sel.createEl('option', { text: `${l.id} · ${E.text(l.title)}`, value: l.id });
      sel.value = id;
      sel.addEventListener('change', () => {
        this.viewLesson = sel.value === cur ? null : sel.value;
        this.renderNotes();
      });
    }

    const page = el.createDiv({ cls: 'lwt-notes-page' });
    if (L && list.length < 2) page.createDiv({ cls: 'lwt-notes-lesson', text: `${L.id} · ${E.text(L.title)}` });
    this.emptyEl = page.createDiv({ cls: 'lwt-notes-empty', text: all.length ? T.t('notes.empty') : T.t('notes.none') });
    this.emptyEl.toggleClass('is-hidden', lines.length > 0);
    this.listEl = page.createEl('ul', { cls: 'lwt-notes-list' });
    for (const t of lines) fillNote(this.listEl.createEl('li', { cls: 'lwt-note' }), t);
  }

  // plugin/notes.js 가 알려 준다: reset · all 은 다시 그리고, add 는 한 줄을 말풍선 속도로 써 넣는다
  onNotes(ev) {
    if (!this.notesEl) return;
    this.viewLesson = null;
    if (ev.type !== 'add' || this.notesLesson !== this.plugin.engine.progress.lessonId || !this.listEl) return this.renderNotes();
    this.emptyEl.addClass('is-hidden');
    const li = this.listEl.createEl('li', { cls: 'lwt-note is-writing' });
    setNoteKind(li, ev.text);
    this.writing.push({ li, text: ev.text });
    if (this.allBtn) this.allBtn.disabled = this.plugin.notes.all().every((t) => this.plugin.notes.lines().includes(t));
    this.pumpWriting();
  }

  pumpWriting() {
    if (this.writeTimer || !this.writing.length) return;
    const { li, text } = this.writing.shift();
    const chars = [...notePlain(text)];
    let i = 0;
    li.scrollIntoView({ block: 'nearest' });
    this.writeTimer = setInterval(() => {
      li.setText(chars.slice(0, ++i).join(''));
      if (i < chars.length) return;
      clearInterval(this.writeTimer);
      this.writeTimer = null;
      fillNote(li, text);
      li.removeClass('is-writing');
      this.pumpWriting();
    }, WRITE_MS);
  }
}

module.exports = { MapView, VIEW_TYPE };
