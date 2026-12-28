// 졸업 후 습관 코치. B8 을 마친 뒤에만 일한다.
//  - ingest 요일에 옵시디언을 열면 하루 한 번: "오늘 ingest 날이야. raw 에 새 재료 n개." → 지금 요리 / 다음에 (새 재료가 없으면 말하지 않는다)
//  - raw/ 아래에 오늘 글이 적히면 '세 줄 적음'으로 친다. 저녁(20시 뒤)까지 없으면 하루 한 번: "세 줄만 적을래?" → 적을게 / 다음에
//  - 하루에 말 거는 횟수는 2회까지. 설정에서 끌 수 있다
'use strict';
const { localDay } = require('./day');
const { freshRaws, isGuide } = require('./raws');
const { writtenLines } = require('./written');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

class Habit {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
  }

  get state() {
    const st = this.plugin.state;
    if (!st.habit) st.habit = { lastThreeLines: null, lastIngest: null, nags: {} };
    st.habit.nags = st.habit.nags || {};
    return st.habit;
  }

  graduated() {
    const p = this.plugin.state.progress;
    return !!(p && p.finished && p.finished.includes('B8')) || !!this.plugin.state.graduated;
  }

  enabled() {
    return this.plugin.settings.habitCoach !== false && this.graduated();
  }

  wroteToday() {
    return this.state.lastThreeLines === localDay();
  }

  // 오늘 몇 번 말 걸었나
  nagsToday() {
    const n = this.state.nags;
    const d = localDay();
    for (const k of Object.keys(n)) if (!k.startsWith(d)) delete n[k];
    return Object.keys(n).length;
  }

  mark(kind) {
    this.state.nags[`${localDay()}:${kind}`] = true;
    this.plugin.saveSoon();
  }

  // raw/ 의 노트가 생기거나 바뀌었다. 글이 적혀 있으면 오늘 치 세 줄을 한 걸로 (노트를 열어 보거나 지운 것은 부르지 않는다 — main.js)
  async onRawChange(file) {
    if (!file || !file.stat || file.extension !== 'md' || isGuide(file.name) || this.wroteToday()) return;
    if (!file.path.startsWith(this.plugin.practice.resolve('practice:raw') + '/')) return;
    if (!writtenLines(await this.app.vault.cachedRead(file)).length) return;
    this.state.lastThreeLines = localDay();
    this.plugin.saveSoon();
    this.plugin.wikiChanged();
  }

  // 요리를 마쳤다 (어느 길로든)
  cooked() {
    this.state.lastIngest = localDay();
    this.plugin.saveSoon();
  }

  // 1분마다 (plugin 의 interval)
  async tick(force) {
    if (!force && !this.enabled()) return;
    const { engine, host, stage } = this.plugin;
    if (engine.running || !stage || !stage.visible()) return;
    const T = this.plugin.T;
    const d = localDay();
    const n = this.state.nags;
    const day = DAYS[new Date().getDay()];
    // ingest 날
    if ((force === 'ingest' || day === (this.plugin.settings.ingestDay || 'fri')) && !n[`${d}:ingest`] && this.state.lastIngest !== d && this.nagsToday() < 2) {
      const fresh = (await freshRaws(this.plugin)).length;
      if (fresh) {
        this.mark('ingest');
        const i = await host.ask(T.t('habit.ingestDay', { n: fresh }), [T.t('habit.cook'), T.t('engine.later')]);
        if (i === 0) await this.plugin.cook();
        return;
      }
    }
    // 저녁까지 세 줄이 없다
    if ((force === 'lines' || new Date().getHours() >= 20) && !this.wroteToday() && !n[`${d}:lines`] && this.nagsToday() < 2) {
      this.mark('lines');
      const i = await host.ask(T.t('habit.threeLines'), [T.t('habit.write'), T.t('engine.later')]);
      if (i === 0) await this.openToday();
    }
  }

  // raw/오늘날짜.md 를 만들어 연다
  async openToday() {
    const path = `practice:raw/${localDay()}.md`;
    await this.plugin.practice.apply({ op: 'note', path, content: '- \n' }, 'habit', (x) => x);
    if (this.plugin.state.snapshots) delete this.plugin.state.snapshots.habit; // 되돌릴 일이 없는 쓰기다
    await this.plugin.engine.openNote(this.plugin.practice.resolve(path));
    // 바로 쓸 수 있게 커서를 맨 끝 목록 점 뒤에 둔다
    const ed = this.app.workspace.activeEditor && this.app.workspace.activeEditor.editor;
    if (!ed) return;
    let line = ed.lastLine();
    while (line > 0 && !ed.getLine(line)) line--;
    ed.setCursor({ line, ch: ed.getLine(line).length });
    ed.focus();
  }
}

module.exports = { Habit, DAYS };
