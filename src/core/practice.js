// 연습 폴더. 수업의 모든 쓰기는 이 폴더 안에서만 일어나고, 레슨마다 만든 것을 기억해 두었다가 되돌릴 수 있다.
// 경로의 'practice:' 접두사는 연습 폴더 루트로 바뀐다 ('practice:' = 루트, 'practice:raw/x.md' = 루트/raw/x.md).
'use strict';

const DEFAULT_ROOT = { ko: '내 위키 연습', en: 'My Wiki Practice', zh: '我的维基练习' };

class Practice {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
  }

  // 연습 폴더 이름. 한번 만들면 그 이름으로 굳힌다 — 기본 이름은 언어마다 달라서, 굳히지 않으면
  // 수업 중에 언어를 바꾸는 순간 다른 폴더를 찾다가 수업이 멈춘다
  root() {
    const s = this.plugin.settings;
    const st = this.plugin.state;
    return (s.practiceFolder || (st && st.root) || DEFAULT_ROOT[s.language] || DEFAULT_ROOT.ko).replace(/\/+$/, '');
  }

  // 노트 이름 · 내용의 언어. 폴더를 만들 때의 언어로 굳힌다 (고양이 말의 언어는 설정을 바로 따른다)
  lang() {
    return this.plugin.state.contentLang || this.plugin.settings.language;
  }

  pin() {
    const st = this.plugin.state;
    if (!st.root) st.root = this.root();
    if (!st.contentLang) st.contentLang = this.plugin.settings.language;
  }

  unpin() {
    this.plugin.state.root = null;
    this.plugin.state.contentLang = null;
  }

  // 설정에서 이름을 바꿨다: 이미 만든 폴더도 같이 옮긴다. 그 이름의 폴더가 이미 있으면 false
  async rename(name) {
    const { vault, fileManager } = this.app;
    const from = this.root();
    const st = this.plugin.state;
    const to = name || DEFAULT_ROOT[this.lang()] || DEFAULT_ROOT.ko;
    if (to !== from) {
      const old = vault.getAbstractFileByPath(from);
      if (old && vault.getAbstractFileByPath(to)) return false;
      if (old) await fileManager.renameFile(old, to);
      const move = (p) => (p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p);
      for (const s of Object.values(st.snapshots || {})) {
        s.created = (s.created || []).map(move);
        for (const x of [...(s.appended || []), ...(s.replaced || [])]) x.path = move(x.path);
      }
      if (st.root) st.root = to;
    }
    this.plugin.settings.practiceFolder = name || null;
    return true;
  }

  // 경로. { ko, en } 꼴이면 지금 언어 것을 고른다 (엔진을 거치지 않고 바로 올 때도 있다 — waitFor 의 fallback 쓰기)
  resolve(p) {
    if (p && typeof p === 'object') {
      const lang = this.lang();
      p = p[lang] != null ? p[lang] : p.ko;
    }
    if (typeof p !== 'string') return p;
    if (!p.startsWith('practice:')) return p;
    const rest = p.slice(9).replace(/^\/+/, '').replace(/\/+$/, '');
    return rest ? `${this.root()}/${rest}` : this.root();
  }

  inside(path) {
    const r = this.root();
    return path === r || path.startsWith(r + '/');
  }

  snapshot(lessonId) {
    const st = this.plugin.state;
    st.snapshots = st.snapshots || {};
    const s = (st.snapshots[lessonId] = st.snapshots[lessonId] || { created: [], appended: [], replaced: [] });
    s.replaced = s.replaced || [];
    return s;
  }

  // 미리보기용: 이 쓰기가 만들 것 { path, content, op }
  // label 은 연습 폴더 안 자리를 "raw > README.md" 처럼 (폴더 > 파일) 보여 준다
  describe(w, text) {
    const path = this.resolve(w.path);
    const r = this.root();
    const rel = path === r ? path : path.startsWith(r + '/') ? path.slice(r.length + 1) : path;
    return { op: w.op, path, label: rel.split('/').join(' > '), content: w.content ? text(w.content) : '' };
  }

  async ensureFolder(path) {
    const { vault } = this.app;
    const parts = path.split('/');
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!vault.getAbstractFileByPath(cur)) await vault.createFolder(cur);
    }
  }

  // 쓰기 하나를 적용한다. w = { op: 'folder' | 'note' | 'append' | 'move', path, to?, content?, open? }
  async apply(w, lessonId, text) {
    const { vault, workspace } = this.app;
    const path = this.resolve(w.path);
    if (!this.inside(path)) throw new Error('practice: write outside practice folder ' + path);
    this.pin();
    const snap = this.snapshot(lessonId);
    const exists = () => vault.getAbstractFileByPath(path);
    switch (w.op) {
      case 'folder': {
        if (!exists()) {
          await this.ensureFolder(path);
          snap.created.push(path);
        }
        return path;
      }
      case 'note': {
        let f = exists();
        if (!f) {
          const dir = path.split('/').slice(0, -1).join('/');
          if (dir) await this.ensureFolder(dir);
          f = await vault.create(path, w.content ? text(w.content) : '');
          snap.created.push(path);
        }
        if (w.open) await workspace.getLeaf(false).openFile(f, { active: true });
        return path;
      }
      // 만들거나 덮어쓴다 (체험 모드 ingest 가 같은 쪽을 다시 쓴다). 덮어쓴 건 이전 내용을 기억해 되돌린다
      case 'put': {
        const f = exists();
        const t = w.content ? text(w.content) : '';
        if (!f) {
          const dir = path.split('/').slice(0, -1).join('/');
          if (dir) await this.ensureFolder(dir);
          await vault.create(path, t);
          snap.created.push(path);
        } else if (!Array.isArray(f.children)) {
          const prev = await vault.read(f);
          if (prev !== t) {
            await vault.modify(f, t);
            snap.replaced.push({ path, prev });
          }
        }
        return path;
      }
      case 'append': {
        const f = exists();
        if (!f || Array.isArray(f.children)) throw new Error('practice: no note to append ' + path);
        let t = w.content ? text(w.content) : '';
        // 노트가 빈 목록 점으로 끝나 있으면 그 점부터 채운다 (빈 점이 하나 남지 않게)
        if (/(^|\n)[-*] $/.test(await vault.read(f))) t = t.replace(/^\n*[-*] /, '');
        await vault.append(f, t);
        snap.appended.push({ path, text: t });
        return path;
      }
      case 'move': {
        const f = exists();
        const to = this.resolve(w.to);
        if (!f || !this.inside(to)) throw new Error('practice: bad move ' + path + ' → ' + to);
        const dir = to.split('/').slice(0, -1).join('/');
        if (dir) await this.ensureFolder(dir);
        await this.app.fileManager.renameFile(f, to);
        snap.created.push(to);
        return to;
      }
      default:
        throw new Error('practice: unknown op ' + w.op);
    }
  }

  // 연습 폴더를 통째로 비운다 (휴지통으로). "노트까지 초기화"
  async wipe() {
    const { vault } = this.app;
    const root = vault.getAbstractFileByPath(this.root());
    this.plugin.state.snapshots = {};
    this.plugin.state.ingested = [];
    if (!root) {
      this.unpin();
      return 0;
    }
    const files = vault.getAllLoadedFiles().filter((f) => this.inside(f.path) && f.path !== this.root());
    // 깊은 것부터 (파일 → 폴더)
    files.sort((a, b) => b.path.length - a.path.length);
    let n = 0;
    for (const f of files) {
      if (!vault.getAbstractFileByPath(f.path)) continue;
      await this.app.fileManager.trashFile(f);
      n++;
    }
    const again = vault.getAbstractFileByPath(this.root());
    if (again) {
      await this.app.fileManager.trashFile(again);
      n++;
    }
    this.unpin();
    return n;
  }

  // 그 레슨이 만든 것을 지운다 (연습 폴더 안만). 덧붙인 글은 뒤에서부터 잘라 낸다
  async undo(lessonId) {
    const st = this.plugin.state;
    const snap = st.snapshots && st.snapshots[lessonId];
    if (!snap) return 0;
    const { vault } = this.app;
    let n = 0;
    for (const { path, text } of [...snap.appended].reverse()) {
      const f = vault.getAbstractFileByPath(path);
      if (!f || Array.isArray(f.children)) continue;
      const cur = await vault.read(f);
      if (cur.endsWith(text)) {
        await vault.modify(f, cur.slice(0, cur.length - text.length));
        n++;
      }
    }
    for (const { path, prev } of [...(snap.replaced || [])].reverse()) {
      const f = vault.getAbstractFileByPath(path);
      if (!f || Array.isArray(f.children)) continue;
      await vault.modify(f, prev);
      n++;
    }
    for (const path of [...snap.created].reverse()) {
      if (!this.inside(path)) continue;
      const f = vault.getAbstractFileByPath(path);
      if (!f) continue;
      // 폴더 안에 사용자가 넣은 것이 남아 있으면 폴더는 두고 간다
      if (Array.isArray(f.children) && f.children.length) continue;
      await this.app.fileManager.trashFile(f);
      n++;
    }
    // 이 레슨에서 요리한 재료는 다시 "아직 요리 안 함"으로
    if (snap.ingested) st.ingested = (st.ingested || []).filter((r) => !snap.ingested.includes(r));
    delete st.snapshots[lessonId];
    return n;
  }
}

module.exports = { Practice, DEFAULT_ROOT };
