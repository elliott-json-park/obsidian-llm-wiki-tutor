'use strict';
/*
 * LLM Wiki Tutor — Obsidian plugin
 *
 * 옵시디언 기초와 LLM Wiki 를 가르치는 픽셀 고양이. 작업 영역 바닥에 앉아 말풍선으로 설명하고,
 * 파일 탐색기의 폴더를 가리키고, 파일을 물고 옮기는 연출을 한다. 수업이 끝나면 "내 위키"에서 진짜 요리 · 물어보기 · 청소를 돕는다.
 *
 * 구조
 *  - src/kit   : 펫 판 (iframe 안에서 돈다). 고양이 렌더러는 Vault Pet 에서 가져왔다
 *  - src/core  : 레슨 데이터 · 엔진 · 실전 모드 · 습관 코치
 *  - src/plugin: 무대(stage) · iframe 다리(frame) · 호스트(host) · UI 자리 찾기(anchors) · 진행 지도(mapview) · 이 파일
 */
const obsidian = require('obsidian');
const { Plugin, PluginSettingTab, Setting, Notice } = obsidian;
const { TutorHost } = require('./host');
const { PetStage } = require('./stage');
const { load: loadStore } = require('./store');
const { confirmWrites } = require('./preview');
const { askPaste } = require('./paste');
const { MapView, VIEW_TYPE: MAP_VIEW } = require('./mapview');
const { askRestart, askYes } = require('./restart');
const { LectureNotes } = require('./notes');
const { Habit, DAYS } = require('../core/habit');
const { Checks } = require('../core/checks');
const { Practice } = require('../core/practice');
const { Engine } = require('../core/engine');
const realmode = require('../core/realmode');
const I18N = require('../kit/i18n');

function obsidianLanguage() {
  try {
    if (typeof obsidian.getLanguage === 'function') return String(obsidian.getLanguage() || 'en').toLowerCase();
  } catch {
    // 옛 옵시디언
  }
  return String((window.moment && window.moment.locale()) || document.documentElement.lang || 'en').toLowerCase();
}

class TutorSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const p = this.plugin;
    const T = p.T;
    containerEl.empty();
    new Setting(containerEl)
      .setName(T.t('set.language'))
      .setDesc(T.t('set.languageDesc'))
      .addDropdown((d) =>
        d
          .addOptions({ ko: '한국어', en: 'English', zh: '中文' })
          .setValue(p.settings.language)
          .onChange(async (v) => {
            p.settings.language = v;
            p.T.set(v);
            await p.save();
            p.host.pushConfig();
            p.languageChanged();
            this.display();
          }),
      );
    new Setting(containerEl)
      .setName(T.t('set.scale'))
      .setDesc(T.t('set.scaleDesc'))
      .addSlider((s) =>
        s
          .setLimits(3, 8, 1)
          .setValue(p.settings.scale)
          .setDynamicTooltip()
          .onChange(async (v) => {
            p.settings.scale = v;
            await p.save();
            p.host.pushConfig();
          }),
      );
    new Setting(containerEl)
      .setName(T.t('set.showPet'))
      .setDesc(T.t('set.showPetDesc'))
      .addToggle((t) =>
        t.setValue(p.settings.showPet).onChange(async (v) => {
          await p.setShowPet(v);
        }),
      );
    new Setting(containerEl)
      .setName(T.t('set.sound'))
      .setDesc(T.t('set.soundDesc'))
      .addToggle((t) =>
        t.setValue(p.settings.sound).onChange(async (v) => {
          p.settings.sound = v;
          await p.save();
          p.host.pushConfig();
        }),
      );
    new Setting(containerEl)
      .setName(T.t('set.practiceFolder'))
      .setDesc(T.t('set.practiceFolderDesc'))
      .addText((t) => {
        t.setPlaceholder(p.practice.root()).setValue(p.settings.practiceFolder || '');
        // 한 글자마다가 아니라 다 적고 나왔을 때 바꾼다. 이미 만든 폴더도 같이 이름이 바뀐다
        const done = async () => {
          const name = t.getValue().trim().replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/^\.+|\.+$/g, '') || null;
          if (name === (p.settings.practiceFolder || null)) return void t.setValue(name || '');
          try {
            if (!(await p.practice.rename(name))) p.notice(T.t('set.folderTaken', { name: name || p.practice.root() }));
          } catch (e) {
            p.engine.failed('rename', e);
          }
          t.setValue(p.settings.practiceFolder || '');
          await p.save();
          p.wikiChanged();
        };
        t.inputEl.addEventListener('blur', done);
        t.inputEl.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && t.inputEl.blur());
      });
    new Setting(containerEl)
      .setName(T.t('set.aiMode'))
      .setDesc(T.t('set.aiModeDesc'))
      .addDropdown((d) =>
        d
          .addOptions({ '': T.t('set.aiModeAsk'), folder: T.t('real.modeClaude'), paste: T.t('real.modeOther') })
          .setValue(p.state.aiMode || '')
          .onChange(async (v) => {
            p.state.aiMode = v || null;
            await p.save();
          }),
      );
    new Setting(containerEl)
      .setName(T.t('set.habitCoach'))
      .setDesc(T.t('set.habitCoachDesc'))
      .addToggle((t) =>
        t.setValue(p.settings.habitCoach !== false).onChange(async (v) => {
          p.settings.habitCoach = v;
          await p.save();
        }),
      );
    new Setting(containerEl)
      .setName(T.t('set.ingestDay'))
      .setDesc(T.t('set.ingestDayDesc'))
      .addDropdown((d) => {
        const opts = {};
        for (const k of DAYS) opts[k] = T.t('day.' + k);
        d.addOptions(opts)
          .setValue(p.settings.ingestDay || 'fri')
          .onChange(async (v) => {
            p.settings.ingestDay = v;
            await p.save();
          });
      });
    new Setting(containerEl)
      .setName(T.t('set.yieldVaultPet'))
      .setDesc(T.t('set.yieldVaultPetDesc'))
      .addToggle((t) =>
        t.setValue(p.settings.yieldVaultPet !== false).onChange(async (v) => {
          p.settings.yieldVaultPet = v;
          await p.save();
        }),
      );
    containerEl.createDiv({ cls: 'lwt-disclaimer', text: 'The cat renderer comes from Vault Pet (MIT). No network access.' });
  }
}

class TutorPlugin extends Plugin {
  async onload() {
    const data = loadStore(await this.loadData());
    this.settings = data.settings;
    this.state = data.state;
    if (!(await this.loadData())) {
      const ol = obsidianLanguage();
      this.settings.language = ol.startsWith('ko') ? 'ko' : ol.startsWith('zh') ? 'zh' : 'en';
    }
    this.T = new I18N.Strings(this.settings.language);
    this.host = new TutorHost(this);
    this.checks = new Checks(this);
    this.practice = new Practice(this);
    this.engine = new Engine(this);
    this.notes = new LectureNotes(this);
    this.habit = new Habit(this);
    this.stage = null;
    this.saveTimer = null;

    this.registerView(MAP_VIEW, (leaf) => new MapView(leaf, this));
    this.addSettingTab(new TutorSettingTab(this.app, this));
    this.addRibbonIcon('cat', 'LLM Wiki Tutor', () => this.onOpen());
    const T = this.T;
    this.addCommand({ id: 'open', name: T.t('cmd.open'), callback: () => this.onOpen() });
    this.addCommand({ id: 'map', name: T.t('cmd.map'), callback: () => this.openMap() });
    this.addCommand({ id: 'resume', name: T.t('cmd.resume'), callback: () => this.withStage(() => this.engine.resume()) });
    this.addCommand({ id: 'restart', name: T.t('cmd.restart'), callback: () => this.restartPrompt() });
    this.addCommand({ id: 'skip', name: T.t('cmd.skip'), callback: () => this.withStage(() => this.engine.skip()) });
    this.addCommand({ id: 'stop', name: T.t('cmd.stop'), callback: () => this.engine.running && this.engine.pause() });
    this.addCommand({ id: 'undo', name: T.t('cmd.undo'), callback: () => this.undoCurrent() });
    this.addCommand({ id: 'next-bubble', name: T.t('cmd.next'), callback: () => this.host.nav('next') });
    this.addCommand({ id: 'prev-bubble', name: T.t('cmd.prev'), callback: () => this.host.nav('prev') });
    this.addCommand({ id: 'review', name: T.t('cmd.review'), callback: () => this.withStage(() => this.engine.reviewQuiz()) });
    // 아래 넷은 위키를 만든 뒤에만 명령 목록에 나온다
    const hub = (id, fn) =>
      this.addCommand({
        id,
        name: T.t('cmd.' + id),
        checkCallback: (checking) => {
          if (!this.app.vault.getAbstractFileByPath(this.practice.resolve('practice:wiki'))) return false;
          if (!checking) fn();
          return true;
        },
      });
    hub('cook', () => this.cook());
    hub('ask', () => this.ask());
    hub('clean', () => this.clean());
    hub('today', () => this.habit.openToday());

    // 볼트 · 작업 영역 이벤트 → 조건 판정 (+ 습관 코치의 '오늘 raw 에 손댔나')
    const feed = () => this.checks.feed();
    const { vault, workspace } = this.app;
    // 옵시디언이 켜지며 있던 파일마다 create 를 부른다. 그건 사용자가 한 일이 아니니 다 켜진 뒤부터 듣는다
    workspace.onLayoutReady(() => {
      for (const ev of ['create', 'modify', 'delete', 'rename']) {
        this.registerEvent(
          vault.on(ev, (f) => {
            feed();
            if (!f || !this.practice.inside(f.path)) return;
            this.wikiChanged();
            if (ev !== 'delete') this.habit.onRawChange(f).catch((e) => console.error('[LLM Wiki Tutor] habit', e));
          }),
        );
      }
    });
    // 쓰는 중에는 힌트를 띄우지 않는다 (옵시디언은 글쇠를 멈춘 뒤에야 저장해서, 볼트 이벤트만으로는 모른다)
    this.registerDomEvent(document, 'keydown', () => this.checks.touch(), { capture: true, passive: true });
    // 습관 코치: 1분마다 본다 (졸업 전엔 바로 돌아온다)
    this.registerInterval(window.setInterval(() => this.habit.tick().catch((e) => console.error('[LLM Wiki Tutor] habit', e)), 60_000));
    for (const ev of ['file-open', 'layout-change', 'active-leaf-change']) this.registerEvent(workspace.on(ev, feed));
    this.registerEvent(this.app.metadataCache.on('resolved', feed));
    this.addCommand({ id: 'reset-position', name: this.T.t('cmd.resetPosition'), callback: () => this.host.resetPosition() });
    this.addCommand({
      id: 'toggle-pet',
      name: this.T.t('cmd.togglePet'),
      callback: async () => {
        await this.setShowPet(!this.settings.showPet);
      },
    });

    this.app.workspace.onLayoutReady(() => {
      // 이름을 굳히지 않던 옛 판에서 올라왔고 연습 폴더가 이미 있으면 지금 이름 · 언어로 굳힌다
      if (this.app.vault.getAbstractFileByPath(this.practice.root())) this.practice.pin();
      if (this.settings.showPet) this.mountStage();
    });
    this.registerEvent(this.app.workspace.on('css-change', () => this.applyTheme()));
  }

  onunload() {
    if (this.engine) this.engine.stop();
    // 미뤄 둔 저장을 마저 한다 (방금 넘긴 단계를 잃지 않게)
    if (this.saveTimer) this.save();
    clearTimeout(this.hideTimer);
    clearTimeout(this.wikiTimer);
    this.yieldVaultPet(false);
    this.unmountStage();
    if (this.host) this.host.destroy();
  }

  /* ── 진행 지도 ── */

  async openMap() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(MAP_VIEW)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: MAP_VIEW, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  eachMap(fn) {
    for (const leaf of this.app.workspace.getLeavesOfType(MAP_VIEW)) if (leaf.view instanceof MapView) fn(leaf.view);
  }

  // 엔진이 한 단계 넘길 때마다. 열린 진행 지도를 다시 그린다
  progressChanged() {
    this.eachMap((v) => v.render());
  }

  // 지금 할 일이 바뀌었다 (세 줄 중 몇 줄 썼는지까지)
  taskChanged() {
    this.eachMap((v) => v.renderTask());
  }

  // 연습 폴더 안이 바뀌었다. 여러 노트가 한꺼번에 바뀌곤 해서 잠깐 모았다가 "내 위키" 숫자를 다시 센다
  wikiChanged() {
    clearTimeout(this.wikiTimer);
    this.wikiTimer = setTimeout(() => this.eachMap((v) => v.renderHub()), 600);
  }

  // 필기 노트가 바뀌었다 (plugin/notes.js). 열린 진행 지도의 필기 칸만 고친다
  notesChanged(ev) {
    this.eachMap((v) => v.onNotes(ev));
  }

  // 고양이 말은 바로 바뀌지만 이미 만든 노트의 이름 · 내용은 그대로다. 그걸 알려 준다
  languageChanged() {
    if (this.state.contentLang && this.state.contentLang !== this.settings.language) this.notice(this.T.t('set.languageKept', { root: this.practice.root() }), 8000);
    this.eachMap((v) => {
      v.render();
      v.renderNotes();
    });
  }

  // "수업 처음부터": 수업만 / 노트까지 / 취소
  async restartPrompt() {
    const r = await askRestart(this.app, this.T, this.practice.root());
    if (!r) return;
    this.engine.stop();
    if (r === 'wipe') {
      const n = await this.practice.wipe();
      Object.assign(this.state, { graduated: false, habit: null });
      this.engine.progress.finished = [];
      this.notice(this.T.t('restart.wiped', { n }));
    }
    this.withStage(() => this.engine.restart());
  }

  async setScale(n) {
    this.settings.scale = n;
    await this.save();
    this.host.pushConfig();
  }

  // 지금 레슨(아직 시작 전이면 바로 앞 레슨)이 만든 것을 지우고 그 레슨을 처음으로 돌린다
  async undoCurrent() {
    const T = this.T;
    const E = this.engine;
    const p = E.progress;
    const snaps = this.state.snapshots || {};
    const used = (id) => !!snaps[id] && ['created', 'appended', 'replaced'].some((k) => (snaps[id][k] || []).length);
    const ids = E.lessons().map((l) => l.id);
    const at = ids.indexOf(p.lessonId);
    const id = used(p.lessonId) ? p.lessonId : ids.slice(0, Math.max(0, at)).reverse().find(used);
    if (!id) return this.notice(T.t('engine.nothingToUndo'));
    // 뒤 레슨이 이 레슨의 노트 위에 더 썼으면 순서대로 되돌려야 한다
    const later = ids.slice(ids.indexOf(id) + 1).reverse().find(used);
    if (later) return this.notice(T.t('engine.undoLater', { id: later }), 7000);
    const title = `${id} ${E.text(E.lesson(id).title)}`;
    if (!(await askYes(this.app, T, T.t('engine.undoAsk', { title }), T.t('engine.undoAskBody'), T.t('engine.undoYes')))) return;
    E.stop();
    const n = await this.practice.undo(id);
    Object.assign(p, { lessonId: id, stepIndex: 0, vars: {}, back: null, finished: p.finished.filter((x) => x !== id) });
    delete p.quiz[id];
    await this.save();
    this.progressChanged();
    this.notice(T.t('engine.undone', { n }));
  }

  // "내 위키"의 마지막 요리 · 저장 · 청소를 되돌린다
  async undoHub() {
    const T = this.T;
    if (!(await askYes(this.app, T, T.t('hub.undoAsk'), T.t('hub.undoAskBody'), T.t('engine.undoYes')))) return;
    this.engine.stop();
    const n = await this.practice.undo('hub');
    await this.save();
    this.wikiChanged();
    this.notice(T.t('engine.undone', { n }));
  }

  cook() {
    return this.withStage(() => realmode.cook(this.engine));
  }
  ask() {
    return this.withStage(() => realmode.ask(this.engine));
  }
  clean() {
    return this.withStage(() => realmode.clean(this.engine));
  }

  // 카드 속 [[노트]] 를 눌렀다
  async openWikiNote(name) {
    const all = this.app.vault.getMarkdownFiles().filter((f) => f.basename === name && this.practice.inside(f.path));
    const wiki = this.practice.resolve('practice:wiki') + '/';
    const f = all.find((x) => x.path.startsWith(wiki)) || all[0];
    if (f) await this.engine.openNote(f.path);
    else this.notice(this.T.t('map.noNote', { name }));
  }

  // Vault Pet 이 같이 켜져 있으면 수업 중엔 그쪽 고양이가 비킨다 (hideFor 는 Vault Pet 2.0.0 의 공개 메서드)
  yieldVaultPet(on) {
    clearInterval(this.yieldTimer);
    this.yieldTimer = null;
    const vp = this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins['vault-pet'];
    const host = vp && vp.host;
    if (!host) return;
    if (on && this.settings.yieldVaultPet !== false) {
      const hide = () => {
        try {
          if (host.hideFor) host.hideFor(70_000);
        } catch {
          // Vault Pet 쪽이 바뀌었을 수 있다
        }
      };
      hide();
      this.yieldTimer = setInterval(hide, 60_000);
    } else {
      try {
        if (host.showPet) host.showPet();
      } catch {
        // 무시
      }
    }
  }

  // 고양이가 없거나 숨어 있으면 띄우고 나서 한다
  withStage(fn) {
    if (!this.stage) {
      this.settings.showPet = true;
      this.mountStage();
    }
    clearTimeout(this.hideTimer);
    this.stage.setHidden(false);
    return fn();
  }

  // 고양이를 끄면 수업도 그 자리에서 멈춘다 (안 보이는 말풍선을 기다리며 돌고 있지 않게)
  async setShowPet(v) {
    if (!v && this.engine.running) await this.engine.pause();
    this.settings.showPet = v;
    await this.save();
    if (v) this.mountStage();
    else this.unmountStage();
  }

  confirmWrites(items) {
    return confirmWrites(this.app, this.T, items);
  }

  askPaste(opts) {
    return askPaste(this.app, this.T, opts);
  }

  notice(text, ms = 4000) {
    new Notice(text, ms);
  }

  async save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.saveData({ version: 1, settings: this.settings, state: this.state });
  }

  saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 1500);
  }

  isDark() {
    return document.body.classList.contains('theme-dark');
  }

  applyTheme() {
    if (this.stage && this.stage.frame) this.stage.frame.setDark(this.isDark());
  }

  mountStage() {
    if (this.stage) return;
    this.stage = new PetStage(this, this.host);
    this.host.stage = this.stage;
    this.stage.mount();
  }

  unmountStage() {
    if (!this.stage) return;
    this.stage.unmount();
    this.stage = null;
    this.host.stage = null;
  }

  hideFor(ms) {
    if (!this.stage) return;
    if (this.engine.running) this.engine.pause();
    this.stage.setHidden(true);
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.stage && this.stage.setHidden(false), ms);
  }

  onPoke() {
    if (this.engine.running) return;
    const n = Math.floor(Math.random() * 3);
    this.host.say(this.T.t(`poke.${n}`), { ms: 2500, kind: 'status' });
  }

  // 리본 · 더블클릭: 진행 지도를 열고, 수업을 시작하거나 이어 한다. 다 마쳤으면 지도(내 위키)만 연다
  onOpen() {
    this.openMap();
    if (this.engine.running) return void this.withStage(() => {});
    if (this.engine.allDone() && !this.engine.reviewing()) return void this.withStage(() => {});
    this.withStage(() => this.engine.resume());
  }
}

module.exports = TutorPlugin;
