// 실전 모드 (B8 과 졸업 뒤의 "내 위키"). 사용자가 이미 쓰는 AI 로 진짜 ingest · query · lint 를 한다. 플러그인은 LLM 을 부르지 않는다.
//  real: 'askMode'      평소 쓰는 AI 를 묻는다 → state.aiMode = 'folder'(클로드 데스크톱 앱, 폴더 연결) | 'paste'(그 밖, 복붙)
//  real: 'folderGuide'  클로드 앱에 볼트 폴더를 연결하는 법 카드 + 확인 프롬프트 복사
//  real: 'ingest'       folder: ingest 프롬프트 복사 카드 / paste: 프롬프트 묶어 복사 → 답 붙여넣기 → 노트로 쪼개 승인 → 적용
//  real: 'rescue'       AI 쪽이 막혔을 때: 문장 다시 복사 / 복붙으로 바꾸기 / 나중에
//  real: 'settle'       folder 에서 AI 가 다 썼다: 새 노트를 세고, 요리한 재료를 적어 두고, 첫 노트를 연다
//  real: 'promptCards'  졸업 선물: 매일 쓸 프롬프트 3장 복사 버튼 (폴더를 연결했을 때만 쓸모가 있다)
// 졸업 뒤: cook · ask · clean (진행 지도의 "내 위키" 버튼, 명령, ingest 요일의 고양이)
'use strict';
const clipboard = require('./clipboard');
const wikiindex = require('./wikiindex');
const { samples } = require('./samples');
const { localStamp } = require('./day');
const { base, wikiNotes, freshRaws, markIngested } = require('./raws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (x) => x;
const INDEX = 'practice:wiki/index.md';
const LOG = 'practice:wiki/log.md';

const modeOf = (engine) => engine.plugin.state.aiMode || (engine.progress.vars && engine.progress.vars.mode) || null;

function setMode(engine, mode) {
  engine.plugin.state.aiMode = mode;
  engine.progress.vars.mode = mode; // 레슨의 { if: 'mode' } 가 본다
}

// 클립보드에 넣는다. 안 되면 글을 띄워 직접 복사하게 한다
async function copy(engine, text) {
  const T = engine.T;
  try {
    await navigator.clipboard.writeText(text);
    engine.plugin.notice(T.t('real.copied'));
    return true;
  } catch (e) {
    console.error('[LLM Wiki Tutor] clipboard', e);
    await engine.plugin.askPaste({ title: T.t('real.copySelf'), help: T.t('real.copyFailed'), value: text, apply: T.t('replay.ok') });
    return false;
  }
}

async function readPractice(engine, rel) {
  const f = engine.app.vault.getAbstractFileByPath(engine.path('practice:' + rel));
  if (!f || Array.isArray(f.children)) return '';
  return engine.app.vault.cachedRead(f);
}

// 프롬프트에 실을 지금 노트들
async function currentNotes(engine, needle, cap) {
  const root = engine.practice.root() + '/';
  const list = await Promise.all(wikiNotes(engine.plugin).map(async (f) => ({ path: f.path.slice(root.length), content: await engine.app.vault.cachedRead(f), mtime: f.stat.mtime })));
  return clipboard.pickNotes(list, needle, cap);
}

async function prompt(engine, kind, extra = {}) {
  const used = (extra.raws || []).reduce((n, r) => n + r.content.length, 0);
  const needle = extra.question || (extra.raws || []).map((r) => r.content).join('\n');
  const { notes, omitted } = await currentNotes(engine, needle, Math.max(8000, 60_000 - used));
  return clipboard.build(kind, { lang: engine.lang, agents: await readPractice(engine, 'AGENTS.md'), index: await readPractice(engine, 'wiki/index.md'), notes, omitted, ...extra });
}

async function askMode(engine) {
  const T = engine.T;
  const i = await engine.host.ask(T.t('real.askMode'), [T.t('real.modeClaude'), T.t('real.modeOther')]);
  if (i == null) return 'stop';
  setMode(engine, i === 0 ? 'folder' : 'paste');
  await engine.plugin.save();
}

async function folderGuide(engine, step, L, live) {
  const T = engine.T;
  const h = engine.host;
  const vault = engine.app.vault.getName();
  for (;;) {
    const r = await h.card(T.t('real.folderTitle'), T.t('real.folderBody', { vault }), [T.t('real.copyCheck'), T.t('real.ok')]);
    if (!live()) return 'stop';
    if (r !== 0) return;
    await copy(engine, T.t('real.checkPrompt'));
    await h.say(T.t('real.checkSay'));
    if (!live()) return 'stop';
  }
}

// 문장을 복사하는 카드. 복사했으면 true, "나중에"면 false
async function copyCard(engine, title, body, text, live) {
  const T = engine.T;
  const r = await engine.host.card(title, body, [T.t('real.copyPrompt'), T.t('engine.later')]);
  if (!live()) return false;
  if (r !== 0) {
    await engine.host.say(T.t('engine.laterOk'));
    return false;
  }
  await copy(engine, text);
  return live();
}

async function ingestFolder(engine, live) {
  const T = engine.T;
  const root = engine.practice.root();
  if (!(await copyCard(engine, T.t('real.ingestFolderTitle'), T.t('real.ingestFolderBody', { root }), T.t('real.ingestPrompt', { root }), live))) return 'stop';
  await engine.host.say(T.t('real.waitFolder'));
  if (!live()) return 'stop';
}

// AI 답을 받는다 → 붙여넣은 글, 또는 null (나중에). 우리가 준 프롬프트를 그대로 붙이면 다시 묻는다
async function receive(engine, opts, live) {
  for (;;) {
    const text = await engine.plugin.askPaste(opts);
    if (!live()) return null;
    if (text == null) {
      await engine.host.say(engine.T.t('engine.laterOk'));
      return null;
    }
    if (!clipboard.isPrompt(text)) return text;
    await engine.host.say(engine.T.t('paste.isPrompt'));
    if (!live()) return null;
  }
}

// 받은 노트들을 미리보기로 보여 주고 쓴다. 목차는 합치고(빠진 줄 되살리기), 작업 기록은 한 줄 덧붙인다 → 쓴 노트 수, 거절하면 0
async function applyFiles(engine, files, logLine, owner, live) {
  const T = engine.T;
  const { vault } = engine.app;
  const S = samples(engine.lang);
  const writes = files.filter((f) => f.path !== 'wiki/index.md').map((f) => ({ op: 'put', path: 'practice:' + f.path, content: f.content }));
  const given = files.find((f) => f.path === 'wiki/index.md');
  const cur = await readPractice(engine, 'wiki/index.md');
  const names = new Set([...wikiNotes(engine.plugin).map((f) => f.basename), ...writes.map((w) => base(w.path))]);
  let index = given ? wikiindex.merge(cur, given.content, (n) => names.has(n)) : cur;
  // 목차에 안 올라간 노트는 제 칸에 한 줄 넣는다
  const HEADS = { sources: S.SOURCES_HEAD, concepts: S.CONCEPTS_HEAD, answers: S.ANSWERS_HEAD };
  for (const w of writes) index = wikiindex.add(index, HEADS[w.path.split('/')[1]] || '', base(w.path));
  if (index !== cur) writes.push({ op: 'put', path: INDEX, content: index });
  const n = files.filter((f) => f.path !== 'wiki/index.md').length;
  if (!(await engine.confirm(writes.map((w) => engine.practice.describe(w, same)), live))) return 0;
  for (const w of writes) await engine.practice.apply(w, owner, same);
  const line = `- ${logLine(n)}\n`;
  if (vault.getAbstractFileByPath(engine.path(LOG))) await engine.practice.apply({ op: 'append', path: LOG, content: line }, owner, same);
  engine.checks.feed();
  if (writes.length) await engine.openNote(engine.path(writes[0].path));
  return n || writes.length;
}

// 노트를 나누는 표시가 없는 답은 통째로 한 노트에 받는다
const whole = (engine, text, dir = 'wiki') => [{ path: `${dir}/${engine.T.t('real.rawAnswerName', { stamp: localStamp() })}.md`, content: String(text).trim() + '\n' }];

async function parseAnswer(engine, text, dir) {
  const T = engine.T;
  const parsed = clipboard.parse(text, engine.practice.root());
  if (parsed && parsed.skipped.length) engine.plugin.notice(T.t('real.skipped', { n: parsed.skipped.length }));
  if (parsed && parsed.files.length) return parsed.files;
  await engine.host.say(T.t('real.noBlocks'));
  return whole(engine, text, dir);
}

async function ingestPaste(engine, owner, live) {
  const T = engine.T;
  const h = engine.host;
  const all = await freshRaws(engine.plugin);
  if (!all.length) {
    await h.say(T.t('real.noFresh'));
    return 'stop';
  }
  const raws = clipboard.pickRaws(all);
  const body = T.t('real.pasteBody', { n: raws.length, list: raws.map((r) => `- ${base(r.name)}`).join('\n') }) + (raws.length < all.length ? '\n\n' + T.t('real.pasteMore', { n: all.length - raws.length }) : '');
  if (!(await copyCard(engine, T.t('real.pasteTitle'), body, await prompt(engine, 'ingest', { raws }), live))) return 'stop';
  await h.say(T.t('real.pasteSay'));
  if (!live()) return 'stop';
  const text = await receive(engine, {}, live);
  if (text == null) return 'stop';
  const files = await parseAnswer(engine, text);
  if (!live()) return 'stop';
  const rels = raws.map((r) => r.rel);
  const n = await applyFiles(engine, files, (k) => `ingest · ${raws.map((r) => r.rel).join(', ')} → ${T.t('real.pages', { n: k })}`, owner, live);
  if (!live() || !n) return 'stop';
  const snap = engine.practice.snapshot(owner);
  snap.ingested = [...(snap.ingested || []), ...rels];
  markIngested(engine.plugin, rels);
  engine.progress.vars.ingestDone = true;
  h.fx({ type: 'confetti' });
  await h.say(T.t('real.applied', { n }), { kind: 'cheer' });
}

async function ingest(engine, step, L, live) {
  const v = engine.progress.vars;
  // 이 시각 뒤에 wiki/ 에 생기거나 바뀐 파일을 "진짜 요리 결과"로 센다 (레슨의 waitFor filesTouched since: '$ingestAt')
  v.ingestAt = Date.now();
  v.ingestDone = false;
  v.cooking = (await freshRaws(engine.plugin)).map((r) => r.rel);
  engine.plugin.saveSoon();
  return modeOf(engine) === 'folder' ? ingestFolder(engine, live) : ingestPaste(engine, L.id, live);
}

async function rescue(engine, step, L, live) {
  const T = engine.T;
  const h = engine.host;
  const root = engine.practice.root();
  const r = await h.card(T.t('real.rescueTitle'), T.t('real.rescueBody', { vault: engine.app.vault.getName() }), [T.t('real.copyAgain'), T.t('real.switchPaste'), T.t('engine.later')]);
  if (!live()) return 'stop';
  if (r === 0) {
    await copy(engine, T.t('real.ingestPrompt', { root }));
    return 'wait';
  }
  if (r === 1) {
    setMode(engine, 'paste');
    return ingestPaste(engine, L.id, live);
  }
  await h.say(T.t('engine.laterOk'));
  return 'stop';
}

async function settle(engine, step, L, live) {
  const T = engine.T;
  const v = engine.progress.vars;
  if (v.ingestDone) return;
  const since = (v.ingestAt || Date.now()) - 2000;
  const touched = wikiNotes(engine.plugin).filter((f) => Math.max(f.stat.ctime, f.stat.mtime) >= since);
  const made = touched.filter((f) => f.stat.ctime >= since);
  // 노트에 적힌 재료는 요리한 것으로 저절로 센다. AI 가 재료 이름을 하나도 안 적었으면 이번에 넘긴 재료를 다 요리한 걸로 본다
  const left = new Set((await freshRaws(engine.plugin)).map((r) => r.rel));
  const cooking = v.cooking || [];
  if (cooking.length && cooking.every((r) => left.has(r)) && touched.length) markIngested(engine.plugin, cooking);
  v.ingestDone = true;
  const first = made[0] || touched[0];
  if (first) await engine.openNote(first.path);
  if (!live()) return 'stop';
  engine.host.fx({ type: 'confetti' });
  await engine.host.say(T.t('real.settled', { a: made.length, b: touched.length - made.length }), { kind: 'cheer' });
}

async function promptCards(engine, step, L, live) {
  const T = engine.T;
  const h = engine.host;
  // 복붙으로 쓰는 AI 는 볼트를 못 읽어서 "위키를 읽고…" 문장이 소용없다. 노트까지 묶어 주는 "내 위키" 버튼을 알려 준다
  if (modeOf(engine) !== 'folder') {
    await engine.plugin.openMap();
    await h.card(T.t('hub.introTitle'), T.t('hub.introBody'), [T.t('replay.ok')]);
    return live() ? undefined : 'stop';
  }
  const root = engine.practice.root();
  const cards = [1, 2, 3].map((n) => ({ label: T.t(`real.card${n}`), text: T.t(`real.card${n}Text`, { root }) }));
  for (;;) {
    const r = await h.card(T.t('real.cardsTitle'), T.t('real.cardsBody'), [...cards.map((c) => c.label), T.t('replay.close')]);
    if (!live()) return 'stop';
    if (r == null || r < 0 || r >= cards.length) return;
    await copy(engine, cards[r].text);
    await sleep(600);
  }
}

/* ── 졸업 뒤: 내 위키 ── */

const OWNER = { id: 'hub' };

// 마지막 한 번만 되돌릴 수 있게 새로 적기 시작한다
function begin(engine) {
  if (engine.plugin.state.snapshots) delete engine.plugin.state.snapshots.hub;
}

async function ensureMode(engine, live) {
  if (!modeOf(engine)) {
    if ((await askMode(engine)) === 'stop' || !live()) return false;
    if (modeOf(engine) === 'folder' && (await folderGuide(engine, null, OWNER, live)) === 'stop') return false;
  }
  return live();
}

// 요리: B8 과 같은 단계를 그대로 돈다
async function cook(engine) {
  const { COOK } = require('./lessons/courseB');
  return engine.runJob('cook', async (live) => {
    if (!(await freshRaws(engine.plugin)).length) return void (await engine.host.say(engine.T.t('real.noFresh')));
    if (!(await ensureMode(engine, live))) return;
    begin(engine);
    for (const s of COOK) {
      const r = await engine.runStep(s, OWNER, live);
      if (!live() || r === 'stop') return;
    }
    engine.plugin.habit.cooked();
  });
}

async function ask(engine) {
  const T = engine.T;
  return engine.runJob('ask', async (live) => {
    if (!(await ensureMode(engine, live))) return;
    const q = await engine.plugin.askPaste({ title: T.t('hub.askTitle'), help: T.t('hub.askHelp'), placeholder: T.t('hub.askPlaceholder'), apply: T.t('hub.askGo'), rows: 3 });
    if (!live() || q == null) return;
    const question = q.trim();
    if (modeOf(engine) === 'folder') {
      const text = T.t('real.askPrompt', { root: engine.practice.root(), q: question });
      if (await copyCard(engine, T.t('hub.askTitle'), T.t('hub.askFolderBody'), text, live)) await engine.host.say(T.t('hub.askFolderSay'));
      return;
    }
    if (!(await copyCard(engine, T.t('hub.askTitle'), T.t('hub.askPasteBody'), await prompt(engine, 'query', { question }), live))) return;
    const i = await engine.host.ask(T.t('hub.askKeep'), [T.t('hub.askSave'), T.t('hub.askDone')]);
    if (!live() || i !== 0) return;
    const text = await receive(engine, { help: T.t('hub.askSaveHelp'), apply: T.t('hub.askSave') }, live);
    if (text == null) return;
    // 물어보기는 답변 폴더에만 쓴다
    const parsed = clipboard.parse(text, engine.practice.root());
    const files = parsed ? parsed.files.filter((f) => f.path.startsWith('wiki/answers/')) : [];
    const name = question.replace(/[\\/:*?"<>|#^[\]\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || localStamp();
    begin(engine);
    const n = await applyFiles(engine, files.length ? files : [{ path: `wiki/answers/${name}.md`, content: `# ${question}\n\n${text.trim()}\n` }], () => `query · ${question.replace(/\s+/g, ' ')} → ${files.length ? files.map((f) => base(f.path)).join(', ') : name}`, 'hub', live);
    if (live() && n) await engine.host.say(T.t('replay.saved'));
  });
}

async function clean(engine) {
  const T = engine.T;
  return engine.runJob('clean', async (live) => {
    if (!wikiNotes(engine.plugin).length) return void (await engine.host.say(T.t('hub.noNotes')));
    if (!(await ensureMode(engine, live))) return;
    if (modeOf(engine) === 'folder') {
      if (await copyCard(engine, T.t('hub.cleanTitle'), T.t('hub.cleanFolderBody'), T.t('real.card3Text', { root: engine.practice.root() }), live)) await engine.host.say(T.t('hub.cleanFolderSay'));
      return;
    }
    if (!(await copyCard(engine, T.t('hub.cleanTitle'), T.t('hub.cleanPasteBody'), await prompt(engine, 'lint'), live))) return;
    const text = await receive(engine, { help: T.t('hub.cleanHelp') }, live);
    if (text == null) return;
    const parsed = clipboard.parse(text, engine.practice.root());
    if (!parsed || !parsed.files.length) return void (await engine.host.say(T.t('hub.cleanNothing')));
    begin(engine);
    const n = await applyFiles(engine, parsed.files, (k) => `lint → ${T.t('real.pages', { n: k })}`, 'hub', live);
    if (live() && n) await engine.host.say(T.t('hub.cleaned', { n }), { kind: 'cheer' });
  });
}

const KINDS = { askMode, folderGuide, ingest, rescue, settle, promptCards };

function run(engine, step, L, live) {
  const f = KINDS[step.real];
  if (!f) throw new Error('unknown real step ' + step.real);
  return f(engine, step, L, live);
}

module.exports = { run, KINDS: Object.keys(KINDS), modeOf, setMode, cook, ask, clean };
