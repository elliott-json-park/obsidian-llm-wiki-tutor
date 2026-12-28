// 볼트 조건 판정. 레슨의 waitFor 가 기다리는 "사용자가 실제로 했나"를 여기서 본다.
// 플러그인이 볼트·작업 영역 이벤트를 feed() 로 넣어 주면, 기다리는 조건을 다시 본다 (250ms 묶음).
// 조건 함수는 (app, args, plugin) → boolean | Promise<boolean>. 경로는 엔진이 practice: 를 풀어서 넘긴다.
'use strict';
const { writtenLines } = require('./written');
const { freshRaws } = require('./raws');

const SETTLE_MS = 5000; // AI 가 여러 노트를 이어서 쓰는 중일 수 있다. 이만큼 조용해지면 다 쓴 걸로 본다
const POLL_MS = 1500; // 이벤트가 안 오는 변화(시간이 지나야 참이 되는 조건)도 놓치지 않게

const isFolder = (f) => !!f && Array.isArray(f.children);
const fileAt = (app, path) => {
  const f = app.vault.getAbstractFileByPath(path);
  return f && !isFolder(f) ? f : null;
};
const folderAt = (app, path) => {
  const f = app.vault.getAbstractFileByPath(path);
  return isFolder(f) ? f : null;
};

const CONDS = {
  always: () => true,
  fileExists: (app, { path }) => !!fileAt(app, path),
  folderExists: (app, { path }) => !!folderAt(app, path),
  // 그 파일이 지금 보고 있는 노트다
  fileOpened: (app, { path }) => {
    const f = app.workspace.getActiveFile();
    return !!f && f.path === path;
  },
  // 파일 안에 pattern(정규식, 여러 줄) 이 min 번 이상
  async fileHasText(app, { path, pattern, min = 1 }) {
    const f = fileAt(app, path);
    if (!f) return false;
    const t = await app.vault.cachedRead(f);
    const re = new RegExp(pattern, 'gm');
    return (t.match(re) || []).length >= min;
  },
  // 비어 있지 않은 줄이 min 개 이상 (A1 60초 도전)
  async linesWritten(app, { path, min = 3 }) {
    const f = fileAt(app, path);
    if (!f) return false;
    return writtenLines(await app.vault.cachedRead(f)).length >= min;
  },
  // from 노트가 to 노트로 [[링크]] 한다
  linkBetween: (app, { from, to }) => {
    const r = app.metadataCache.resolvedLinks[from];
    return !!(r && r[to]);
  },
  graphOpened: (app) => app.workspace.getLeavesOfType('graph').length > 0,
  // 파일 탐색기에서 그 폴더가 펼쳐져 있다
  explorerRevealed: (app, { path }) => {
    const leaf = app.workspace.getLeavesOfType('file-explorer')[0];
    const it = leaf && leaf.view && leaf.view.fileItems && leaf.view.fileItems[path];
    return !!it && !it.collapsed;
  },
  // since(ms) 뒤에 그 폴더 아래 파일이 생기거나 바뀌었고, 이제 조용하다 (실전 모드: AI 가 wiki/ 에 다 썼나).
  // 새 파일만 보면 이미 있는 노트를 고치기만 한 경우를 영영 못 알아챈다
  filesTouched: (app, { path, since = 0 }) => {
    const times = app.vault
      .getFiles()
      .filter((f) => f.path.startsWith(path + '/') && f.stat)
      .map((f) => Math.max(f.stat.ctime, f.stat.mtime))
      .filter((t) => t >= since - 2000);
    return times.length > 0 && Date.now() - Math.max(...times) >= SETTLE_MS;
  },
  // raw 폴더에 아직 요리 안 한 재료가 있다. 지금 쓰고 있는 노트는 세 줄이 되거나 손을 오래 멈출 때까지 기다린다
  freshRaw: async (app, args, plugin) => {
    const open = app.workspace.getActiveFile();
    return (await freshRaws(plugin)).some((r) => {
      const writing = open && open.path === r.file.path && writtenLines(r.content).length < 3;
      return Date.now() - r.file.stat.mtime >= (writing ? SETTLE_MS * 4 : SETTLE_MS);
    });
  },
  // 폴더 안 파일 수
  fileCountIn: (app, { path, min = 1 }) => {
    const f = folderAt(app, path);
    return !!f && f.children.filter((c) => !isFolder(c)).length >= min;
  },
};

// 얼마나 했나 [한 것, 할 것]. "지금 할 일" 칸이 1/3 처럼 보여 준다
const PROGRESS = {
  async linesWritten(app, { path, min = 3 }) {
    const f = fileAt(app, path);
    return [f ? Math.min(min, writtenLines(await app.vault.cachedRead(f)).length) : 0, min];
  },
};

class Checks {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.activeAt = 0; // 사용자가 마지막으로 뭔가 한 때 (한창 쓰는 중엔 힌트를 띄우지 않는다)
    this.poll = null;
    this.waiters = new Set();
    this.timer = null;
  }

  // 사용자가 손을 움직이고 있다 (글쇠)
  touch() {
    this.activeAt = Date.now();
  }

  // 볼트·작업 영역에서 무슨 일이 생겼다. 기다리는 조건을 곧 다시 본다
  feed() {
    this.touch();
    if (!this.waiters.size) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.recheck(), 250);
  }

  async recheck() {
    for (const w of [...this.waiters]) {
      try {
        if (w.onProgress && PROGRESS[w.cond]) w.onProgress(await PROGRESS[w.cond](this.app, w.args));
        if (await this.test(w.cond, w.args)) w.resolve(true);
      } catch (e) {
        console.error('[LLM Wiki Tutor] check', w.cond, e);
      }
    }
  }

  async test(cond, args) {
    const f = CONDS[cond];
    if (!f) throw new Error('unknown condition ' + cond);
    return !!(await f(this.app, args || {}, this.plugin));
  }

  // 조건이 참이 될 때까지 기다리는 표. { promise, done, cancel }
  wait(cond, args, onProgress) {
    const w = { cond, args, onProgress, done: false };
    w.promise = new Promise((res) => {
      w.resolve = (v) => {
        if (w.done) return;
        w.done = true;
        this.drop(w);
        res(v);
      };
    });
    w.cancel = () => {
      w.done = true;
      this.drop(w);
    };
    this.waiters.add(w);
    if (!this.poll) this.poll = setInterval(() => this.recheck(), POLL_MS);
    if (onProgress && PROGRESS[cond]) PROGRESS[cond](this.app, args).then((v) => !w.done && onProgress(v)).catch(() => {});
    // 지금 이미 참이면 바로
    this.test(cond, args).then((ok) => ok && w.resolve(true)).catch(() => {});
    return w;
  }

  drop(w) {
    this.waiters.delete(w);
    if (this.waiters.size) return;
    clearInterval(this.poll);
    this.poll = null;
  }

  cancelAll() {
    for (const w of [...this.waiters]) w.cancel();
  }
}

module.exports = { Checks, CONDS, writtenLines };
