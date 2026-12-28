// raw 폴더의 재료와 wiki 폴더의 노트를 센다. "아직 요리(ingest) 안 한 재료" 판정과 진행 지도의 "내 위키" 숫자가 여기서 나온다.
//
// 요리했나? 는 둘 중 하나면 그렇다고 본다
//  1. 플러그인이 직접 요리해서 적어 둔 목록(state.ingested)에 있다
//  2. wiki 의 어떤 노트가 'raw/<파일 이름>' 을 재료로 적어 두었다 (클로드 앱처럼 플러그인 밖에서 요리한 경우. 규칙 파일이 그렇게 적으라고 한다)
'use strict';
const { writtenLines } = require('./written');

const base = (p) => String(p).split('/').pop().replace(/\.md$/i, '');
const isGuide = (name) => /^(README|읽어 주세요)\.md$/i.test(name);

const under = (plugin, rel) => {
  const dir = plugin.practice.resolve('practice:' + rel) + '/';
  return plugin.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(dir));
};
const rawFiles = (plugin) => under(plugin, 'raw').filter((f) => !isGuide(f.name));
// 목차 · 작업 기록을 뺀 진짜 노트
const isMeta = (plugin, f) => ['wiki/index.md', 'wiki/log.md'].some((r) => f.path === plugin.practice.resolve('practice:' + r));
const wikiNotes = (plugin) => under(plugin, 'wiki').filter((f) => !isMeta(plugin, f));

async function wikiText(plugin) {
  const { vault } = plugin.app;
  return (await Promise.all(under(plugin, 'wiki').map((f) => vault.cachedRead(f)))).join('\n');
}

// 아직 요리 안 한 재료 [{ name, rel, file, content }]. 아무것도 안 적힌 빈 노트는 재료로 치지 않는다
async function freshRaws(plugin) {
  const done = new Set(plugin.state.ingested || []);
  const root = plugin.practice.resolve('practice:raw') + '/';
  const text = (await wikiText(plugin)).normalize('NFC');
  const out = [];
  for (const f of rawFiles(plugin)) {
    const name = f.path.slice(root.length);
    const rel = 'raw/' + name;
    if (done.has(rel) || text.includes(rel.replace(/\.md$/i, '').normalize('NFC'))) continue;
    const content = await plugin.app.vault.cachedRead(f);
    if (!writtenLines(content).length) continue;
    out.push({ name, rel, file: f, content });
  }
  return out;
}

function markIngested(plugin, rels) {
  const st = plugin.state;
  st.ingested = [...new Set([...(st.ingested || []), ...rels])];
  plugin.saveSoon();
}

// 진행 지도의 "내 위키": { raws, notes, links, orphans: [이름], missing: [이름], fresh }. wiki 폴더가 아직 없으면 null
async function wikiStats(plugin) {
  const { app } = plugin;
  if (!app.vault.getAbstractFileByPath(plugin.practice.resolve('practice:wiki'))) return null;
  const notes = wikiNotes(plugin);
  const paths = new Set(notes.map((f) => f.path));
  const { resolvedLinks, unresolvedLinks } = app.metadataCache;
  const linked = new Set();
  const missing = new Set();
  let links = 0;
  for (const f of notes) {
    for (const to of Object.keys(resolvedLinks[f.path] || {})) {
      if (!paths.has(to) || to === f.path) continue;
      links++;
      linked.add(to);
    }
    for (const name of Object.keys(unresolvedLinks[f.path] || {})) if (!/^raw\//.test(name)) missing.add(base(name));
  }
  // 고아 노트는 개념 노트에서만 센다 (요약 · 답변은 목차에서만 이어지는 게 정상이다)
  const concepts = plugin.practice.resolve('practice:wiki/concepts') + '/';
  const orphans = notes.filter((f) => f.path.startsWith(concepts) && !linked.has(f.path)).map((f) => f.path);
  return { raws: rawFiles(plugin).length, notes: notes.length, links, orphans, missing: [...missing], fresh: (await freshRaws(plugin)).length };
}

module.exports = { base, isGuide, rawFiles, wikiNotes, freshRaws, markIngested, wikiStats };
