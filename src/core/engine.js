// 레슨 진행기. 레슨 데이터(core/lessons)의 단계를 한 번에 하나씩 돌린다.
// 진행(어느 레슨 몇 번째 단계, 고른 답)은 플러그인 state.progress 에 저장되어 옵시디언을 닫았다 열어도 이어진다.
'use strict';
const { ALL } = require('./lessons');
const replay = require('./replay');
const realmode = require('./realmode');
const { samples } = require('./samples');
const review = require('./review');
const { localDay } = require('./day');

const HINT_MS = 30_000; // 손을 놓은 지 이만큼 되면 힌트 (쓰는 중에는 세지 않는다)
const ASK_MS = 30_000; // 힌트 뒤 또 이만큼이면 "대신 해 줄까?" (한 번만 묻는다. 그 뒤로는 "지금 할 일" 칸의 버튼으로)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Engine {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.token = 0;
    this.running = false;
    this.job = null; // 레슨이 아닌 일(복습 퀴즈 · 내 위키 요리)을 하는 중이면 그 이름
    this.task = null; // 지금 할 일 { text, have, need, help }
  }

  get host() {
    return this.plugin.host;
  }
  get T() {
    return this.plugin.T;
  }
  get checks() {
    return this.plugin.checks;
  }
  get practice() {
    return this.plugin.practice;
  }

  get progress() {
    const st = this.plugin.state;
    if (!st.progress) st.progress = { lessonId: null, stepIndex: 0, vars: {}, finished: [] };
    // back: 마친 레슨을 다시 보는 동안 원래 하던 자리. quiz: 복습 상자 (core/review.js)
    if (!st.progress.quiz) st.progress.quiz = {};
    return st.progress;
  }

  lessons() {
    return ALL;
  }
  lesson(id) {
    return ALL.find((l) => l.id === id) || null;
  }
  // 다음에 들을 레슨: 아직 안 마친 첫 레슨
  nextUp() {
    return ALL.find((l) => !this.progress.finished.includes(l.id)) || null;
  }
  allDone() {
    return !this.nextUp();
  }
  // 마친 레슨을 다시 보는 중
  reviewing() {
    const p = this.progress;
    return !!p.lessonId && p.finished.includes(p.lessonId) && p.stepIndex < (this.lesson(p.lessonId) || { steps: [] }).steps.length;
  }

  // 노트 이름 · 내용의 언어 (연습 폴더를 만들 때 굳힌 것)
  get lang() {
    return this.practice.lang();
  }

  vars() {
    return { root: this.practice.root(), folderWindow: this.T.t(process.platform === 'darwin' ? 'os.mac' : 'os.win'), ...this.progress.vars };
  }

  // { ko, en } 글을 지금 언어로. {root} 같은 자리표시도 채운다
  text(o) {
    return this.T.pick(o, this.vars());
  }

  // 볼트에 쓸 글. 고양이 말과 달리 노트 언어를 따른다
  content(o) {
    const one = o && typeof o === 'object' ? (o[this.lang] != null ? o[this.lang] : o.ko) : o;
    return this.T.pick(one, this.vars());
  }

  // 경로. { ko, en } 꼴이면 지금 언어 것을 고른 뒤 practice: 를 푼다
  path(p) {
    if (p && typeof p === 'object') p = p[this.lang] != null ? p[this.lang] : p.ko;
    return this.practice.resolve(p);
  }

  // 인포그래픽: { kind, labels: { ko: [...], en: [...] } } → { kind, labels: [...] }
  figure(f) {
    if (!f) return undefined;
    if (typeof f === 'string') return { kind: f, labels: [] };
    const labels = f.labels ? (Array.isArray(f.labels) ? f.labels : f.labels[this.T.lang] || f.labels.ko || []) : [];
    return { kind: f.kind, labels };
  }

  // 'folder:practice:raw' → 'folder:<루트>/raw'. { ko, en } 꼴도 받는다
  anchor(a) {
    if (a && typeof a === 'object') a = a[this.lang] != null ? a[this.lang] : a.ko;
    if (typeof a !== 'string') return a;
    const m = a.match(/^(folder|file):(practice:.*)$/);
    return m ? `${m[1]}:${this.path(m[2])}` : a;
  }

  /* ── 시작 · 이어 하기 · 멈춤 ── */

  // 진행 지도에서 레슨을 눌렀다. 하던 레슨이면 이어 하고, 마친 레슨이면 하던 자리에 책갈피를 꽂고 다시 본다
  async open(lessonId) {
    const p = this.progress;
    const L = this.lesson(lessonId);
    if (!L) return;
    if (p.back && p.back.lessonId === lessonId) {
      this.stop();
      this.goBack();
      return this.resume();
    }
    if (lessonId === p.lessonId && p.stepIndex < L.steps.length) return this.resume();
    return this.start(lessonId);
  }

  // 레슨을 첫 단계부터
  async start(lessonId) {
    const why = this.lockedText(lessonId);
    if (why) return this.plugin.notice(why);
    this.stop();
    const p = this.progress;
    const cur = this.lesson(p.lessonId);
    if (!p.finished.includes(lessonId)) p.back = null;
    else if (cur && p.lessonId !== lessonId && !p.finished.includes(p.lessonId)) p.back = { lessonId: p.lessonId, stepIndex: p.stepIndex, vars: p.vars };
    p.lessonId = lessonId;
    p.stepIndex = 0;
    p.vars = {};
    await this.plugin.save();
    return this.run();
  }

  // 책갈피 자리로 돌아간다 (돌리지는 않는다)
  goBack() {
    const p = this.progress;
    if (!p.back) return false;
    Object.assign(p, { lessonId: p.back.lessonId, stepIndex: p.back.stepIndex, vars: p.back.vars || {}, back: null });
    return true;
  }

  async resume() {
    if (this.running) return;
    const p = this.progress;
    const L = this.lesson(p.lessonId);
    if (!L) return this.start(ALL[0].id);
    if (p.stepIndex > 0 && p.stepIndex < L.steps.length) {
      p.stepIndex = this.rewind(L, p.stepIndex);
      return this.run(L);
    }
    return this.run();
  }

  // 이어 할 자리. 기다리기 · 연출 단계에서 끊겼으면 무엇을 하라고 했는지 말한 곳까지 되감는다.
  // 볼트에 쓰는 단계는 넘어가지 않는다 (같은 걸 두 번 만들지 않게)
  rewind(L, at) {
    const talks = (s) => !!(s.say || s.card || s.faq || s.quiz);
    const wall = (s) => !!(s.replay || s.real || s.write || s.writes || s.if !== undefined || s.command || s.showInFolder);
    if (talks(L.steps[at])) return at;
    for (let i = at - 1; i >= 0; i--) {
      if (talks(L.steps[i])) return i;
      if (wall(L.steps[i])) return at;
    }
    return at;
  }

  // 이어 하기 전에 그 자리의 화면을 되살린다: 열려 있던 노트 · 그래프 뷰, 가리키던 곳, 고양이 자세
  async restore(L, at, live) {
    let view = null;
    let point = null;
    let mood = 'idle';
    let prop = null;
    for (const s of L.steps.slice(0, at)) {
      if (s.open) view = s.open;
      for (const w of s.writes || (s.write ? [s.write] : [])) if (w.open) view = w.path;
      if (s.command === 'graph:open') view = 'graph';
      if (s.do === 'point') point = s;
      if (s.do === 'unpoint') point = null;
      if (s.do === 'mood') mood = s.mood;
      if (s.do === 'prop') prop = s.on === false ? null : s.key;
    }
    if (view === 'graph') await this.openGraph();
    else if (view) await this.openNote(this.path(view));
    if (!live()) return;
    this.host.mood(mood);
    if (prop) this.host.prop(prop, true);
    await this.host.say(this.T.t('engine.welcomeBack', { title: this.text(L.title) }));
    if (live() && point) await this.runDo(point);
  }

  async openNote(path) {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!f || Array.isArray(f.children)) return false;
    // 이미 열려 있으면 그 탭으로 간다 (같은 노트를 두 탭에 띄우지 않게)
    const open = this.app.workspace.getLeavesOfType('markdown').find((l) => l.view && l.view.file && l.view.file.path === path);
    if (open) this.app.workspace.setActiveLeaf(open, { focus: true });
    else await this.app.workspace.getLeaf(false).openFile(f, { active: true });
    return true;
  }

  // 그래프 뷰. 이미 열려 있으면 그걸 앞으로 (명령을 또 부르면 탭이 하나 더 생긴다)
  async openGraph() {
    const leaf = this.app.workspace.getLeavesOfType('graph')[0];
    if (leaf) {
      await this.app.workspace.revealLeaf(leaf);
      this.app.workspace.setActiveLeaf(leaf, { focus: false });
    } else this.app.commands.executeCommandById('graph:open');
  }

  async restart() {
    this.stop();
    const st = this.plugin.state;
    const p = this.progress;
    // 한 번 졸업했으면 다시 듣는 동안에도 "내 위키"와 습관 코치는 그대로 쓴다
    if (this.plugin.habit.graduated()) st.graduated = true;
    // 노트를 남기고 수업만 처음부터: 그 노트들을 옛 내용으로 덮지 않는다 (core/replay.js)
    p.keepNotes = !!this.app.vault.getAbstractFileByPath(this.practice.resolve('practice:wiki'));
    Object.assign(p, { finished: [], back: null, quiz: {} });
    st.snapshots = {};
    return this.start(ALL[0].id);
  }

  /* ── 순서 잠금 · 건너뛰기 ── */

  // 앞 레슨을 다 마쳐야(또는 건너뛰어야) 열린다. 뒤 레슨이 앞 레슨에서 만든 파일을 쓰기 때문. 막고 있는 첫 레슨
  blocker(id) {
    const i = ALL.findIndex((l) => l.id === id);
    const done = this.progress.finished || [];
    return i > 0 ? ALL.slice(0, i).find((l) => !done.includes(l.id)) || null : null;
  }
  lockedText(id) {
    const b = this.blocker(id);
    const L = this.lesson(id);
    if (!b || !L) return '';
    if (L.course !== b.course) return this.T.t('map.lockedCourse');
    return this.T.t('map.locked', { id: b.id, title: this.text(b.title) });
  }

  // 레슨을 건너뛸 때 그 레슨이 만들었어야 할 쓰기 (연출 · 기다리기 · 질문 없이)
  // fallback 은 사용자가 직접 쓰는 부분을 대신 채우는 쓰기라, 이번에 새로 만드는 노트에만 붙인다
  skipWrites(L) {
    const S = samples(this.lang);
    const out = [];
    const add = (list, fallback) => {
      for (const w of [].concat(list)) out.push({ w, fallback, lid: L.id });
    };
    for (const s of L.steps) {
      if (s.write || s.writes) add(s.writes || s.write, false);
      else if (s.waitFor && s.fallback && (s.fallback.write || s.fallback.writes)) add(s.fallback.writes || s.fallback.write, true);
      else if (s.replay === 'raw') add({ op: 'put', path: 'practice:raw/' + S.RAW[s.n - 1].name, content: S.RAW[s.n - 1].content }, false);
      else if (s.replay === 'ingest') add(S.STAGES[s.stage], false);
      else if (s.replay === 'lint') add(S.LINT.fix, false);
      else if (s.replay === 'schema') add([{ op: 'append', path: 'practice:AGENTS.md', content: S.SCHEMA.rule }, ...S.SCHEMA.after.map((w) => (w.op === 'append' ? { ...w, content: w.content.replace('{changed}', S.SCHEMA.after.length - 1) } : w))], false);
    }
    return out;
  }

  // 레슨들을 들은 걸로 친다: 만들었어야 할 파일을 한 번에 보여 주고(승인) 만든 뒤 마친 레슨에 넣는다. 거절하면 false
  async skipLessons(list) {
    const { vault } = this.app;
    const ops = [];
    const made = new Map(); // 이번에 만들거나 새로 쓰는 노트 (경로 → 쓰기). 뒤따르는 덧붙이기는 그 내용에 합친다
    const S = samples(this.lang);
    for (const { w, fallback, lid } of list.flatMap((L) => this.skipWrites(L))) {
      const path = this.path(w.path);
      const content = w.content ? this.content(w.content) : '';
      if (w.op === 'append') {
        const host = made.get(path);
        // 빈 목록 한 줄('- ')만 있는 노트는 덧붙일 글로 바꾼다
        if (host) host.content = /^\s*-?\s*$/.test(host.content) ? content : host.content + content;
        else if (!fallback) ops.push({ op: 'append', path, content, lid });
        continue;
      }
      const old = vault.getAbstractFileByPath(path);
      if ((w.op === 'folder' || w.op === 'note') && (old || made.has(path))) continue;
      // 이미 더 뒤 단계의 노트가 있으면 옛 내용으로 되돌리지 않는다 (판정은 체험 모드와 같다). 재료는 있으면 그대로 둔다
      let body = content;
      if (w.op === 'put' && old) {
        if (w.path.startsWith('practice:raw/')) continue;
        body = replay.settle(this, S, { ...w, content }, await vault.read(old), this.lesson(lid));
        if (body == null) continue;
      }
      const o = { op: w.op, path, content: body, lid };
      ops.push(o);
      if (w.op !== 'folder') made.set(path, o);
    }
    const same = (x) => x;
    // 여러 단계가 고쳐 쓰는 노트는 마지막 것만 보여 준다
    const shown = [];
    for (const o of ops.filter((o, i) => o.op !== 'put' || !ops.slice(i + 1).some((x) => x.path === o.path && x.op === 'put'))) if (o.op !== 'append' || !(await this.contains(o.path, o.content))) shown.push(this.practice.describe(o, same));
    if (shown.length && !(await this.plugin.confirmWrites(shown))) return false;
    for (const o of ops) {
      // 이미 들어 있는 글은 다시 붙이지 않는다 (레슨을 반쯤 하다가 건너뛴 경우)
      if (o.op === 'append' && (!vault.getAbstractFileByPath(o.path) || (await this.contains(o.path, o.content)))) continue;
      await this.practice.apply(o, o.lid, same);
    }
    // 체험 모드로 요리한 재료는 실전 모드가 다시 묶지 않게
    const cooked = list.flatMap((L) => L.steps.filter((s) => s.replay === 'ingest').map((s) => 'raw/' + S.RAW[s.stage - 1].name));
    const st = this.plugin.state;
    if (cooked.length) st.ingested = [...new Set([...(st.ingested || []), ...cooked])];
    const p = this.progress;
    for (const L of list) if (!p.finished.includes(L.id)) p.finished.push(L.id);
    this.checks.feed();
    await this.plugin.save();
    return true;
  }

  async contains(path, text) {
    const f = this.app.vault.getAbstractFileByPath(path);
    return !!f && !Array.isArray(f.children) && (await this.app.vault.read(f)).includes(String(text).trim());
  }

  // 지금 레슨을 들은 걸로 치고(만들었어야 할 파일은 만들어 두고) 다음 레슨 첫 단계부터
  async skip() {
    this.stop();
    const p = this.progress;
    const L = this.lesson(p.lessonId) || ALL[0];
    // 다시 보던 중이면 건너뛸 게 없다. 하던 자리로 돌아간다
    if (p.finished.includes(L.id)) {
      if (this.goBack()) return this.resume();
      const up = this.nextUp();
      return up ? this.start(up.id) : this.plugin.progressChanged();
    }
    if (!(await this.skipLessons([L]))) return this.plugin.notice(this.T.t('engine.skipCanceled'));
    const next = this.nextUp();
    if (!next) {
      p.stepIndex = L.steps.length;
      await this.plugin.save();
      return this.plugin.progressChanged();
    }
    return this.start(next.id);
  }

  // 코스 하나를 통째로 들은 걸로 친다 (진행 지도의 "건너뛰기"). 다음 코스 첫 레슨에서 멈춘다
  async skipCourse(course) {
    this.stop();
    const p = this.progress;
    const list = ALL.filter((l) => l.course === course && !p.finished.includes(l.id));
    if (!(await this.skipLessons(list))) return false;
    const next = ALL.find((l) => !p.finished.includes(l.id));
    if (next) p.lessonId = next.id;
    p.back = null;
    p.stepIndex = 0;
    p.vars = {};
    await this.plugin.save();
    this.plugin.progressChanged();
    return true;
  }

  stop() {
    this.token++;
    this.running = false;
    this.job = null;
    this.checks.cancelAll();
    this.setTask(null);
    // 말풍선뿐 아니라 떠 있던 카드도 치운다. 남겨 두면 다음 레슨 말풍선과 겹치고, 눌러도 아무 일이 없다
    this.host.clearScreen();
    this.host.unpoint();
    // 기다리는 중에 멈추면(건너뛰기 · 다른 레슨 열기) 모래시계 같은 자세가 남지 않게
    this.host.clearProps();
    this.host.mood('idle');
    this.plugin.yieldVaultPet(false);
    this.plugin.progressChanged();
  }

  // 사용자가 멈췄다
  async pause() {
    const job = this.job; // 수업이 아닌 일(복습 퀴즈 · 요리)은 이어 할 자리가 없다
    this.stop();
    await this.plugin.save();
    if (!job) this.plugin.notice(this.T.t('engine.paused'));
  }

  // 지금 할 일 (고양이 머리 위 칸 + 진행 지도)
  setTask(t) {
    this.task = t;
    this.host.task(t);
    this.plugin.taskChanged();
  }

  // 레슨이 아닌 일 하나 (복습 퀴즈 · 내 위키 요리). 수업 중이었으면 자리를 두고 멈춘다
  async runJob(name, fn) {
    this.stop();
    const tok = this.token;
    const live = () => tok === this.token;
    this.running = true;
    this.job = name;
    this.plugin.yieldVaultPet(true);
    this.plugin.progressChanged();
    try {
      return await fn(live);
    } catch (e) {
      this.failed(name, e);
    } finally {
      if (live()) this.stop();
      this.plugin.saveSoon();
    }
  }

  failed(where, e) {
    console.error('[LLM Wiki Tutor]', where, e);
    this.plugin.notice(this.T.t('engine.error', { why: (e && e.message) || String(e) }), 8000);
  }

  // back: 이어 하기로 들어왔을 때의 레슨 (화면을 되살리고 인사부터)
  async run(back) {
    if (this.running) return;
    const tok = ++this.token;
    this.running = true;
    const live = () => tok === this.token;
    this.plugin.yieldVaultPet(true);
    this.plugin.progressChanged();
    let broke = false;
    try {
      if (back) await this.restore(back, this.progress.stepIndex, live);
      while (live()) {
        const p = this.progress;
        const L = this.lesson(p.lessonId);
        if (!L) break;
        if (p.stepIndex >= L.steps.length) {
          const r = await this.finish(L, live);
          if (!live() || r === 'stop') break;
          continue;
        }
        // 레슨 머리말: 이번 레슨에서 뭘 배우는지 (한 번만)
        if (p.stepIndex === 0 && L.intro && !p.vars.introShown) {
          p.vars.introShown = true;
          p.vars.bigVault = this.app.vault.getMarkdownFiles().filter((f) => !this.practice.inside(f.path)).length > 30;
          // 레슨을 처음부터 열면 필기 노트도 빈 장부터
          if (this.plugin.notes) this.plugin.notes.open(L.id);
          this.host.clearProps();
          this.host.clearBubbles();
          await this.host.say(this.text(L.intro), { title: `${L.id} · ${this.text(L.title)}` });
          if (!live()) break;
        }
        const step = L.steps[p.stepIndex];
        const r = await this.runStep(step, L, live);
        if (!live()) break;
        if (r === 'stop') break;
        if (r === 'done') {
          p.stepIndex = L.steps.length;
        } else p.stepIndex++;
        this.plugin.saveSoon();
        this.plugin.progressChanged();
      }
    } catch (e) {
      broke = true;
      this.failed('lesson', e);
    } finally {
      if (live()) {
        if (broke) this.stop();
        this.running = false;
        this.plugin.yieldVaultPet(false);
        this.plugin.progressChanged();
      }
    }
  }

  // 레슨이 끝났다. 배운 것을 한 장으로 되짚고 다음으로 갈지 묻는다. 다시 보던 레슨이면 하던 자리로 돌아간다
  async finish(L, live) {
    const p = this.progress;
    const T = this.T;
    const again = p.finished.includes(L.id) && (!!p.back || this.allDone());
    if (!p.finished.includes(L.id)) p.finished.push(L.id);
    await this.plugin.save();
    this.plugin.progressChanged();
    const next = p.back ? this.lesson(p.back.lessonId) : this.nextUp();
    const recap = this.recap(L);
    const go = again && next ? T.t('engine.backTo', { title: this.text(next.title) }) : next ? T.t('engine.nextBtn', { title: this.text(next.title), min: next.minutes }) : T.t('engine.finishOk');
    let i = 0;
    if (recap.length) {
      for (;;) {
        this.host.clearBubbles();
        const body = recap.map((l) => `• ${l}`).join('\n');
        i = await this.host.card(T.t('engine.recapTitle', { title: this.text(L.title) }), body, next ? [go, T.t('notes.save'), T.t('engine.later')] : [go, T.t('notes.save')]);
        if (!live()) return 'stop';
        if (i !== 1) break;
        await this.plugin.notes.saveToVault(L.id);
      }
    } else if (next) {
      i = await this.host.ask(T.t('engine.next', { title: this.text(next.title), min: next.minutes }), [T.t('engine.goOn'), T.t('engine.later')]);
      if (!live()) return 'stop';
    }
    if (!next) {
      if (!again) await this.host.say(T.t('engine.allDone'), { kind: 'cheer' });
      return 'stop';
    }
    const resumeAt = p.back;
    if (!this.goBack()) Object.assign(p, { lessonId: next.id, stepIndex: 0, vars: {} });
    await this.plugin.save();
    if (i !== 0) {
      await this.host.say(T.t('engine.laterOk'));
      return 'stop';
    }
    if (resumeAt) {
      p.stepIndex = p.stepIndex < next.steps.length ? this.rewind(next, p.stepIndex) : p.stepIndex;
      if (p.stepIndex > 0) await this.restore(next, p.stepIndex, live);
    }
    return 'go';
  }

  // 레슨 필기에서 되짚을 줄 (소제목 빼고 여섯 줄까지)
  recap(L) {
    return this.plugin.notes
      .all(L.id)
      .filter((t) => !t.startsWith('## '))
      .map((t) => t.replace(/^\d+[.)] /, '').replace(' — ', ': '))
      .slice(0, 6);
  }

  /* ── 복습 퀴즈 ── */

  dueQuizzes() {
    return review.due(this.progress.quiz, ALL);
  }

  // 배운 지 하루 · 사흘 · 일주일… 지난 문제를 다시 묻는다. 틀리면 곧 다시 나온다
  async reviewQuiz() {
    const due = this.dueQuizzes().slice(0, 5);
    if (!due.length) return this.plugin.notice(this.T.t('quiz.none'));
    return this.runJob('quiz', async (live) => {
      const missed = [];
      for (const { L, quiz } of due) {
        const ok = await this.runQuiz(quiz, L, live);
        if (!live()) return;
        if (!ok) missed.push(L);
        this.plugin.progressChanged();
      }
      const T = this.T;
      const text = T.t('quiz.result', { n: due.length, ok: due.length - missed.length }) + (missed.length ? '||' + T.t('quiz.again', { list: missed.map((l) => `${l.id} ${this.text(l.title)}`).join(', ') }) : '');
      await this.host.say(text, { kind: missed.length ? 'lesson' : 'cheer' });
    });
  }

  /* ── 단계 하나 ── */

  async runStep(step, L, live) {
    const h = this.host;
    if (step.skipIf && this.progress.vars[step.skipIf]) return;
    // 필기 노트: 이 단계를 설명하기 시작할 때 핵심 한 줄을 적는다 (말풍선과 같은 속도로 써진다)
    if (step.note && this.plugin.notes) for (const n of [].concat(step.note)) this.plugin.notes.write(L.id, this.text(n));
    if (step.say !== undefined) {
      const choices = step.choices ? step.choices.map((c) => this.text(c)) : undefined;
      const r = await h.say(this.text(step.say), { choices, ms: step.ms, kind: step.kind, title: step.title ? this.text(step.title) : undefined, figure: this.figure(step.figure) });
      if (step.as && live()) this.progress.vars[step.as] = r;
      return;
    }
    if (step.card) {
      const c = step.card;
      h.clearBubbles(); // 카드 위에 직전 말풍선이 남지 않게
      const r = await h.card(this.text(c.title), this.text(c.body), (c.buttons || []).map((b) => this.text(b)), this.figure(c.figure));
      if (step.as && live()) this.progress.vars[step.as] = r;
      return;
    }
    // 궁금한 점 코너: 질문 버튼 n개 + 넘어가기. 하나 보고 나면 다시 목록으로
    if (step.faq) {
      const f = step.faq;
      const seen = new Set();
      for (;;) {
        const labels = f.items.map((it, i) => (seen.has(i) ? '✓ ' : '') + this.text(it.q));
        h.clearBubbles();
        const i = await h.card(this.text(f.title), f.intro ? this.text(f.intro) : '', [...labels, this.T.t('engine.skip')]);
        if (!live()) return 'stop';
        if (i < 0 || i >= f.items.length) return;
        seen.add(i);
        const it = f.items[i];
        await h.card(this.text(it.q), this.text(it.a), [this.T.t('engine.back')], this.figure(it.figure));
        if (!live()) return 'stop';
      }
    }
    if (step.if !== undefined) {
      const branch = this.progress.vars[step.if] === step.eq ? step.then : step.else;
      for (const s of branch || []) {
        const r = await this.runStep(s, L, live);
        if (!live()) return 'stop';
        if (r === 'stop' || r === 'done') return r;
      }
      return;
    }
    if (step.do) return this.runDo(step);
    if (step.write || step.writes) {
      const ok = await this.runWrite(step, L, live);
      return ok ? undefined : 'stop';
    }
    if (step.open) {
      await this.openNote(this.path(step.open));
      this.checks.feed();
      return;
    }
    if (step.waitFor) return this.runWait(step, L, live);
    if (step.replay) return replay.run(this, step, L, live);
    if (step.real) return realmode.run(this, step, L, live);
    if (step.command) {
      // 어디를 눌러서 가는지 먼저 보여 준다 (혼자 쓸 때 알 수 있게): via 자리를 가리키고 한마디 한 뒤 실행
      if (step.via) {
        const ok = await h.point(this.anchor(step.via), step.viaLabel ? this.text(step.viaLabel) : '');
        if (step.viaSay) await h.say(this.text(step.viaSay));
        else if (ok) await sleep(2500);
        h.unpoint();
        if (!live()) return 'stop';
      }
      if (step.command === 'graph:open') await this.openGraph();
      else this.app.commands.executeCommandById(step.command);
      await sleep(step.ms || 600);
      this.checks.feed();
      return;
    }
    if (step.quiz) {
      await this.runQuiz(step.quiz, L, live);
      return;
    }
    // 써 본 사람: 이 코스를 들은 걸로 치고 다음 코스로. skipCourse 가 이 수업을 멈추므로 밖에서 이어 돌린다
    if (step.skipCourse) {
      setTimeout(async () => {
        await this.skipCourse(step.skipCourse);
        this.resume();
      }, 0);
      return 'stop';
    }
    if (step.showInFolder) {
      const f = this.app.vault.getAbstractFileByPath(this.path(step.showInFolder));
      if (f) {
        try {
          this.app.showInFolder(f.path);
        } catch (e) {
          console.error('[LLM Wiki Tutor] showInFolder', e);
        }
      }
      return;
    }
    if (step.stop) return 'stop';
    if (step.done) {
      h.fx({ type: 'confetti' });
      await sleep(900);
      return 'done';
    }
    console.warn('[LLM Wiki Tutor] unknown step', step);
  }

  async runDo(step) {
    const h = this.host;
    switch (step.do) {
      case 'goto':
        await h.goto(this.anchor(step.anchor), { run: !!step.run });
        break;
      case 'point': {
        const ok = await h.point(this.anchor(step.anchor), step.label ? this.text(step.label) : '');
        if (!ok && step.miss) await h.say(this.text(step.miss));
        break;
      }
      case 'unpoint':
        h.unpoint();
        break;
      case 'carry':
        await h.carry(this.anchor(step.from), this.anchor(step.to));
        break;
      case 'prop':
        h.prop(step.key, step.on !== false);
        break;
      case 'act':
        h.act(step.motion);
        if (step.ms) await sleep(step.ms);
        break;
      case 'fx':
        h.fx(step.fx);
        break;
      case 'mood':
        h.mood(step.mood);
        break;
      case 'wait':
        await sleep(step.ms || 1000);
        break;
      default:
        console.warn('[LLM Wiki Tutor] unknown do', step.do);
    }
  }

  // 확인 창. 닫거나 취소하면 다시 볼지 한 번 더 묻는다 (Esc 를 잘못 눌러 수업이 멈추지 않게)
  async confirm(items, live = () => true) {
    const T = this.T;
    for (;;) {
      if (!items.length || (await this.plugin.confirmWrites(items))) return true;
      if (!live()) return false;
      const i = await this.host.ask(T.t('engine.declinedAsk'), [T.t('engine.showAgain'), T.t('engine.later')]);
      if (!live()) return false;
      if (i === 0) continue;
      await this.host.say(T.t('engine.laterOk'));
      return false;
    }
  }

  // 쓰기 (하나 또는 여럿). preview 가 false 가 아니면 승인 모달을 먼저 띄운다. 거절하면 false
  async runWrite(step, L, live) {
    const list = step.writes || [step.write];
    const text = (o) => this.content(o);
    if (step.preview !== false) {
      // 이미 있는 것은 미리보기에서 뺀다 (다시 돌릴 때 같은 걸 또 묻지 않게)
      const fresh = list.filter((w) => !this.app.vault.getAbstractFileByPath(this.path(w.path)));
      if (!(await this.confirm(fresh.map((w) => this.practice.describe(w, text)), live))) return false;
    }
    for (const w of list) await this.practice.apply(w, L.id, text);
    this.checks.feed();
    return true;
  }

  // 사용자가 할 때까지 기다린다. "지금 할 일" 칸을 띄워 두고(힌트 · 대신 해 줘를 언제든 누를 수 있다),
  // 30초 손을 놓고 있으면 힌트, 또 30초면 "대신 해 줄까?"
  async runWait(step, L, live) {
    const args = {};
    // '$now' 는 기다리기 시작한 시각, '$이름' 은 vars[이름] (예: '$ingestAt' = 실전 ingest 를 시작한 시각)
    const special = (v) => (v === '$now' ? Date.now() : v.startsWith('$') ? this.progress.vars[v.slice(1)] ?? Date.now() : null);
    for (const [k, v] of Object.entries(step.args || {})) {
      const s = typeof v === 'string' && v.startsWith('$') ? special(v) : null;
      args[k] = s != null ? s : typeof v === 'string' || (v && typeof v === 'object') ? this.path(v) : v;
    }
    const h = this.host;
    const T = this.T;
    // 이미 해 둔 일이면 기다리지 않는다. 다시 보는 중이면 왜 넘어가는지 말해 준다
    if (await this.checks.test(step.waitFor, args)) {
      if (step.task && live()) await h.say(T.t('engine.already', { task: this.text(step.task) }));
      return live() ? undefined : 'stop';
    }
    if (!live()) return 'stop';
    const task = step.task ? { text: this.text(step.task), hint: !!step.hint, help: step.fallback ? (step.helpLabel ? this.text(step.helpLabel) : T.t('task.help')) : '' } : null;
    const w = this.checks.wait(step.waitFor, args, ([have, need]) => task && live() && this.setTask({ ...task, have, need }));
    if (task) this.setTask(task);
    const since = Date.now();
    // 손을 놓은 지 ms 가 지나거나(time) 할 일 칸의 버튼을 누를 때까지(hint · help)
    const nudge = (ms) =>
      new Promise((res) => {
        const from = Date.now();
        const timer = setInterval(() => {
          if (w.done || !live()) finish(null);
          else if (Date.now() - Math.max(from, since, this.checks.activeAt) >= ms) finish('time');
        }, 500);
        const finish = (k) => {
          clearInterval(timer);
          h.onTask = null;
          res(k);
        };
        h.onTask = finish;
      });
    const nag = async () => {
      let hinted = !step.hint;
      let asked = !step.fallback;
      for (;;) {
        const k = await nudge(!hinted ? HINT_MS : !asked ? ASK_MS : Infinity);
        if (w.done || !live()) return null;
        if (k === 'help' && step.fallback) return 'fallback';
        if (k === 'hint' || !hinted) {
          hinted = true;
          if (!step.hint) continue;
          if (step.hint.anchor) await h.point(this.anchor(step.hint.anchor), step.hint.label ? this.text(step.hint.label) : '');
          if (w.done || !live()) return null;
          if (step.hint.say) await h.say(this.text(step.hint.say));
          h.unpoint();
          continue;
        }
        asked = true;
        const i = await h.ask(step.helpAsk ? this.text(step.helpAsk) : T.t('engine.hintDoIt'), [step.helpLabel ? this.text(step.helpLabel) : T.t('engine.yesDoIt'), T.t('engine.illDoIt')]);
        if (w.done || !live()) return null;
        if (i === 0) return 'fallback';
      }
    };
    const result = await Promise.race([w.promise.then(() => 'ok'), nag()]);
    w.cancel();
    if (!live()) return 'stop';
    h.onTask = null;
    h.unpoint();
    this.setTask(null);
    h.clearBubbles();
    if (result === 'fallback') {
      const r = await this.runStep(step.fallback, L, live);
      if (r === 'stop') return 'stop';
      if (r === 'wait') return this.runWait(step, L, live); // 도움만 주고 계속 기다린다
    } else if (task) h.act('happy');
  }

  // 1문항 퀴즈. 질문 앞에 "Q." 를 붙인다. 틀리면 wrong 을 말하고 한 번 더 (두 번 틀리면 답을 알려 주고 넘어간다).
  // 답 자리는 매번 섞는다. 레슨 데이터엔 정답이 늘 앞에 있어서, 섞지 않으면 읽지 않고 첫 버튼만 눌러도 다 맞는다.
  // 한 번에 맞혔는지를 복습 상자에 적는다
  async runQuiz(q, L, live) {
    const h = this.host;
    const order = q.choices.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const choices = order.map((i) => this.text(q.choices[i]));
    const save = (ok) => {
      this.progress.quiz[L.id] = review.next(this.progress.quiz[L.id], ok, localDay);
      this.plugin.saveSoon();
    };
    for (let tries = 0; tries < 2; tries++) {
      const i = await h.ask(`Q. ${this.text(q.q)}`, choices, { kind: 'quiz' });
      if (!live()) return false;
      if (tries === 0) save(order[i] === q.answer);
      if (order[i] === q.answer) {
        h.act('happy');
        await h.say(this.text(q.fb), { kind: 'cheer' });
        return tries === 0;
      }
      h.act('ttilt');
      if (tries === 0 && q.wrong) await h.say(this.text(q.wrong));
      if (!live()) return false;
    }
    // 두 번 다 틀렸으면 "맞아."는 떼고 까닭만 말한다
    await h.say(this.T.t('engine.answerWas', { a: this.text(q.choices[q.answer]) }) + ' ' + this.text(q.fb).replace(/^(맞아\.|Right\.|对。)\s*/, ''));
    return false;
  }
}

module.exports = { Engine, HINT_MS, ASK_MS };
