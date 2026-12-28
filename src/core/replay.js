// 체험 모드. LLM 없이, 미리 만들어 둔 결과(core/samples)를 "AI가 지금 쓰는 중"처럼 한 노트씩 보여 준다.
// 실전 모드와 같은 승인 모달을 먼저 띄우고, 고양이는 노트북 앞에서 타자를 치며 노트가 생길 때마다 종이가 wiki 폴더로 날아간다.
//  replay: 'raw'    n      재료 n편을 raw/ 에 넣는다 (물고 가는 연출)
//  replay: 'ingest' stage  n편째까지의 결과를 쓴다
//  replay: 'query'         질문 3개 중 하나 → 출처 달린 답 → 저장
//  replay: 'lint'          점검 결과 → 고치기
//  replay: 'schema'        규칙 한 줄 덧붙이기 → 기존 노트 다시 정리 → 달라진 노트
//
// 볼트에 이미 있는 노트를 다룰 때 (settle):
//  - 샘플의 같은 판이거나 더 뒤 판이면 그대로 둔다. 마친 레슨을 다시 봐도 위키가 옛날로 돌아가지 않는다
//  - 사용자나 사용자 AI 가 고친 노트는, 다시 보는 중이면 그대로 두고 처음 듣는 중이면 미리보기에 "고침"으로 보여 준 뒤 쓴다
//  - 목차는 줄 단위로 합친다 (사용자가 저장한 답변 줄 같은 것이 사라지지 않게)
'use strict';
const { samples } = require('./samples');
const wikiindex = require('./wikiindex');
const { base } = require('./raws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (x) => x;
const INDEX_PATH = 'practice:wiki/index.md';

// 샘플의 그 노트가 거쳐 가는 판들 (먼저 쓰는 것부터)
function versions(S, path) {
  return [...S.STAGES[1], ...S.STAGES[2], ...S.STAGES[3], ...S.LINT.fix, ...S.SCHEMA.after].filter((w) => w.op === 'put' && w.path === path).map((w) => w.content.trim());
}

// 노트들을 남겨 두고 다시 듣는 중인가
const again = (engine, L) => engine.progress.finished.includes(L.id) || !!engine.progress.keepNotes;

// 이미 있는 노트(cur)에 이 쓰기를 어떻게 할까: 그대로 둘 거면 null, 쓸 거면 쓸 내용
function settle(engine, S, w, cur, L) {
  const now = cur.trim();
  if (now === w.content.trim()) return null;
  const all = versions(S, w.path);
  const want = all.lastIndexOf(w.content.trim());
  if (w.path === INDEX_PATH) {
    const names = new Set(wikiindex.entries(cur).map((e) => e.target));
    const covers = (v) => wikiindex.entries(v).every((e) => names.has(e.target));
    // 이 판보다 뒤 판의 줄이 다 있거나, 줄이 더 많은 채로 이 판을 다 담고 있으면 이미 지나온 자리다
    const later = all.slice(want + 1).some((v) => covers(v) && wikiindex.entries(v).length > wikiindex.entries(w.content).length);
    if (later || (again(engine, L) && covers(w.content))) return null;
    const { vault } = engine.app;
    const wiki = engine.path('practice:wiki') + '/';
    const alive = (name) => vault.getMarkdownFiles().some((f) => f.path.startsWith(wiki) && f.basename === name);
    const merged = wikiindex.merge(cur, w.content, alive);
    return merged.trim() === now ? null : merged;
  }
  const have = all.lastIndexOf(now);
  if (have >= 0) return have >= want ? null : w.content;
  return again(engine, L) ? null : w.content;
}

// 샘플 쓰기들을 지금 볼트에 맞춘다 → [{ op, path, content, keep }]. keep 이면 연출만 하고 쓰지 않는다
async function fit(engine, S, items, L) {
  const { vault } = engine.app;
  const out = [];
  for (const w of items) {
    const o = { op: w.op, path: w.path, content: engine.content(w.content || ''), keep: false };
    const f = vault.getAbstractFileByPath(engine.path(w.path));
    if (w.op === 'append') o.keep = !f || (await engine.contains(engine.path(w.path), o.content));
    else if (f) {
      const c = settle(engine, S, o, await vault.read(f), L);
      if (c == null) o.keep = true;
      else o.content = c;
    }
    out.push(o);
  }
  return out;
}

const confirm = (engine, items, live) => engine.confirm(items.filter((w) => !w.keep).map((w) => engine.practice.describe(w, same)), live);

// 노트를 하나씩 쓰면서 고양이가 타자를 치고 종이를 날린다 → { made, changed, kept }
async function cook(engine, L, items, live) {
  const h = engine.host;
  const T = engine.T;
  const { vault } = engine.app;
  const to = await h.locate(engine.anchor('folder:practice:wiki'));
  const n = { made: 0, changed: 0, kept: 0 };
  h.mood('busy');
  for (const w of items) {
    if (!live()) break;
    if (w.op === 'put') {
      h.clearBubbles();
      h.say(T.t(w.keep ? 'replay.reading' : 'replay.writing', { name: base(w.path) }), { ms: 1400, kind: 'status' });
      await sleep(900);
      if (!live()) break;
      if (to && !w.keep) h.fx({ type: 'paper', to: { x: to.x, y: to.y }, ms: 800 });
      n[w.keep ? 'kept' : vault.getAbstractFileByPath(engine.path(w.path)) ? 'changed' : 'made']++;
    }
    if (!w.keep) await engine.practice.apply(w, L.id, same);
    if (w.op === 'put') await sleep(500);
  }
  engine.checks.feed();
  if (!live()) return n;
  h.mood('idle');
  h.clearBubbles();
  return n;
}

// 이 레슨에서 요리한 재료를 적어 둔다 (실전 모드가 다시 묶지 않게. 되돌리면 같이 풀린다)
function markCooked(engine, L, rel) {
  const st = engine.plugin.state;
  if ((st.ingested || []).includes(rel)) return;
  st.ingested = [...(st.ingested || []), rel];
  const snap = engine.practice.snapshot(L.id);
  snap.ingested = [...(snap.ingested || []), rel];
}

async function raw(engine, step, L, live) {
  const r = samples(engine.lang).RAW[step.n - 1];
  const path = 'practice:raw/' + r.name;
  // 재료는 사용자 것이다. 이미 있으면 (고쳤더라도) 건드리지 않는다
  const w = { op: 'put', path, content: r.content, keep: !!engine.app.vault.getAbstractFileByPath(engine.path(path)) };
  if (!(await confirm(engine, [w], live))) return 'stop';
  if (step.carry !== false) await engine.host.carry(engine.anchor(step.from || 'editor'), engine.anchor('folder:practice:raw'));
  if (!live()) return 'stop';
  if (!w.keep) await engine.practice.apply(w, L.id, same);
  engine.checks.feed();
}

async function ingest(engine, step, L, live) {
  const S = samples(engine.lang);
  const T = engine.T;
  const items = await fit(engine, S, S.STAGES[step.stage], L);
  if (!(await confirm(engine, items, live))) return 'stop';
  const n = await cook(engine, L, items, live);
  if (!live()) return 'stop';
  markCooked(engine, L, 'raw/' + S.RAW[step.stage - 1].name);
  if (n.made + n.changed === 0) await engine.host.say(T.t('replay.kept'));
  else await engine.host.say(T.t(n.changed ? 'replay.ingestDone' : 'replay.ingestDoneNew', { a: n.made, b: n.changed }), { kind: 'cheer' });
}

// 답을 위키에 저장한다: 답변 노트 + 목차 한 줄 + 작업 기록 한 줄
async function saveAnswer(engine, S, q, L) {
  const { practice } = engine;
  const src = S.SOURCES_WORD;
  await practice.apply({ op: 'put', path: 'practice:' + q.save, content: `# ${q.q}\n\n${q.a}\n\n${src}:\n${q.sources.map((p) => `- [[${base(p)}]]`).join('\n')}\n` }, L.id, same);
  const f = engine.app.vault.getAbstractFileByPath(engine.path(INDEX_PATH));
  if (f) {
    const cur = await engine.app.vault.read(f);
    const next = wikiindex.add(cur, S.ANSWERS_HEAD, base(q.save));
    if (next !== cur) await practice.apply({ op: 'put', path: INDEX_PATH, content: next }, L.id, same);
  }
  const line = `- query · ${q.q} → ${base(q.save)}\n`;
  const log = 'practice:' + S.PATHS.LOG;
  if (engine.app.vault.getAbstractFileByPath(engine.path(log)) && !(await engine.contains(engine.path(log), line))) await practice.apply({ op: 'append', path: log, content: line }, L.id, same);
  engine.checks.feed();
}

// 질문 셋 중 하나 → 출처 달린 답 → 저장. 보고 나면 다시 목록으로 (다른 것도 물어볼 수 있게). "넘어가기"로 끝.
// 셋 중 하나(none)는 위키가 아직 모르는 질문이다. 지어내지 않고 "없다"고 하는 것까지가 물어보기(query)다
async function query(engine, step, L, live) {
  const S = samples(engine.lang);
  const h = engine.host;
  const T = engine.T;
  const seen = new Set();
  for (;;) {
    h.clearBubbles();
    const i = await h.card(T.t('replay.queryTitle'), T.t('replay.queryIntro'), [...S.QUERY.map((q, k) => (seen.has(k) ? '✓ ' : '') + q.q), T.t(seen.size ? 'replay.queryDone' : 'engine.skip')]);
    if (!live()) return 'stop';
    if (i < 0 || i >= S.QUERY.length) return;
    seen.add(i);
    const q = S.QUERY[i];
    h.mood('busy');
    await sleep(1200);
    if (!live()) return 'stop';
    h.mood('idle');
    if (q.none && !engine.app.vault.getAbstractFileByPath(engine.path('practice:' + q.needs))) {
      await h.card(q.q, q.none, [T.t('engine.back')]);
      if (!live()) return 'stop';
      continue;
    }
    const saved = !!engine.app.vault.getAbstractFileByPath(engine.path('practice:' + q.save));
    const body = `${q.a}\n\n${T.t('replay.sources')}: ${q.sources.map((p) => `[[${base(p)}]]`).join(' · ')}`;
    const r = await h.card(q.q, body, saved ? [T.t('engine.back')] : [T.t('replay.save'), T.t('engine.back')]);
    if (!live()) return 'stop';
    if (!saved && r === 0) {
      await saveAnswer(engine, S, q, L);
      h.act('tbagin');
      await sleep(2300);
      if (!live()) return 'stop';
      await h.say(T.t('replay.saved'));
      if (!live()) return 'stop';
    }
  }
}

async function lint(engine, step, L, live) {
  const S = samples(engine.lang);
  const h = engine.host;
  const T = engine.T;
  // 돋보기로 바닥을 훑다가 종이 두 장을 비교하고 "!"
  h.prop('magnify', true);
  await sleep(3300);
  if (!live()) return 'stop';
  h.prop('magnify', false);
  h.act('tcompare');
  await sleep(2500);
  if (!live()) return 'stop';
  const body = S.LINT.findings.map((f, i) => `${i + 1}. ${f.text}`).join('\n\n');
  const r = await h.card(T.t('replay.lintTitle'), body, [T.t('replay.fix'), T.t('replay.lintLater')]);
  if (!live()) return 'stop';
  if (r !== 0) return;
  const items = await fit(engine, S, S.LINT.fix, L);
  if (!(await confirm(engine, items, live))) return 'stop';
  const n = await cook(engine, L, items, live);
  if (!live()) return 'stop';
  await h.say(T.t(n.made + n.changed ? 'replay.fixed' : 'replay.kept'), { kind: 'cheer' });
}

async function schema(engine, step, L, live) {
  const S = samples(engine.lang);
  const h = engine.host;
  const T = engine.T;
  const rule = await fit(engine, S, [{ op: 'append', path: 'practice:AGENTS.md', content: S.SCHEMA.rule }], L);
  if (!(await confirm(engine, rule, live))) return 'stop';
  if (!rule[0].keep) {
    await engine.practice.apply(rule[0], L.id, same);
    engine.checks.feed();
  }
  h.act('tsticknote');
  await sleep(2400);
  if (!live()) return 'stop';
  await h.say(T.t('replay.ruleAdded'));
  if (!live()) return 'stop';
  // "기존 노트를 다시 정리"하는 일이라 없는 노트는 만들지 않는다 (B6 에서 고치기를 미뤘으면 ingest 노트가 없다)
  const { vault } = engine.app;
  const exist = S.SCHEMA.after.filter((w) => vault.getAbstractFileByPath(engine.path(w.path)));
  const count = exist.filter((w) => w.op === 'put').length;
  const items = await fit(engine, S, exist.map((w) => (w.op === 'append' ? { ...w, content: w.content.replace('{changed}', count) } : w)), L);
  if (!(await confirm(engine, items, live))) return 'stop';
  await cook(engine, L, items, live);
  if (!live()) return 'stop';
  const changed = items.filter((w) => w.op === 'put').map((w) => `- [[${base(w.path)}]]`).join('\n');
  await h.card(T.t('replay.schemaTitle'), `${T.t('replay.schemaBody')}\n\n${changed}`, [T.t('replay.ok')]);
}

const KINDS = { raw, ingest, query, lint, schema };

function run(engine, step, L, live) {
  const f = KINDS[step.replay];
  if (!f) throw new Error('unknown replay ' + step.replay);
  return f(engine, step, L, live);
}

module.exports = { run, settle, versions, KINDS: Object.keys(KINDS) };
