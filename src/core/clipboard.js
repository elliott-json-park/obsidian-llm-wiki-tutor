// 복붙 길. 플러그인은 LLM 을 부르지 않는다. 대신
//  build()  : 규칙 파일 + 목차 + 관련 노트 + 할 일(요리 · 물어보기 · 청소)을 프롬프트 한 덩어리로 묶는다 (사용자가 복사해서 자기 AI 에 붙여넣는다)
//  parse()  : AI 의 답에서 `=== FILE: wiki/… ===` ~ `=== END ===` 블록을 꺼내 쓰기 목록으로 만든다
// 경로는 wiki/ 아래만 받는다. 하나도 못 찾으면 null — 부르는 쪽이 통째로 한 노트에 저장할지 정한다.
// 작업 기록(wiki/log.md)은 AI 에게 맡기지 않는다. 지난 기록 전부를 다시 쓰게 하면 줄이 빠지기 쉬워서, 플러그인이 한 줄 덧붙인다.
'use strict';
const { base } = require('./raws');

const CAP = 60_000; // 프롬프트에 싣는 재료 · 노트의 글자 수 한도 (채팅창에 붙일 수 있는 만큼)

const SPEC = {
  ko: `출력 규격 — 만들거나 고칠 노트마다 아래 형식으로만 쓰고, 형식 밖의 말은 쓰지 마.
=== FILE: wiki/<폴더>/<노트 이름>.md ===
(노트 내용 전체)
=== END ===
- 요약은 wiki/sources/, 개념은 wiki/concepts/ 아래.
- 이미 있는 노트를 고칠 때는 [지금 있는 노트]의 내용을 살려서 고친 전체를 써. 내용이 안 실린 노트는 고치지 말고 링크만 걸어.
- wiki/index.md 는 통째로 다시 써서 같은 형식으로 포함해.
- wiki/log.md 는 쓰지 마. 작업 기록은 따로 남겨.`,
  en: `Output format — for every note you create or update, write only in this form and nothing outside it.
=== FILE: wiki/<folder>/<note name>.md ===
(full note content)
=== END ===
- Summaries go under wiki/sources/, concepts under wiki/concepts/.
- When you update a note that already exists, keep what is in [Current notes] and write the full updated note. Don't rewrite notes whose content isn't included here; just link to them.
- Rewrite wiki/index.md in full and include it in the same form.
- Don't write wiki/log.md. The work log is kept separately.`,
  zh: `输出格式 — 每篇要新建或修改的笔记，只按下面的格式写，格式之外什么都不要写。
=== FILE: wiki/<文件夹>/<笔记名>.md ===
（笔记全文）
=== END ===
- 摘要放在 wiki/sources/ 下，概念放在 wiki/concepts/ 下。
- 修改已有笔记时，保留【现有笔记】里的内容，写出修改后的全文。没有附上内容的笔记不要改，只加链接。
- wiki/index.md 整篇重写，用同样的格式一起给出。
- 不要写 wiki/log.md。工作记录另外保存。`,
};

const QUERY_SPEC = {
  ko: `답은 평소 말로 쓰되, 어느 노트를 보고 답했는지 [[노트 이름]]으로 출처를 달아. 위키에 없는 내용이면 지어내지 말고 "위키에 없다"고 말해.
위키에 있어서 답했다면, 저장할 수 있게 마지막에 아래 형식으로 한 번 더 써 줘.
=== FILE: wiki/answers/<질문을 짧게>.md ===
(답 + 출처)
=== END ===`,
  en: `Answer in plain words and cite the notes you used as [[note name]]. If the wiki doesn't have it, don't make it up; say so.
If you could answer from the wiki, repeat the answer once at the end in this form so it can be saved:
=== FILE: wiki/answers/<short question>.md ===
(answer + sources)
=== END ===`,
  zh: `用平常的话回答，并用 [[笔记名]] 注明你参考了哪些笔记。维基里没有的内容不要编造，就说“维基里没有”。
如果能根据维基回答，最后再按下面的格式写一遍，方便保存：
=== FILE: wiki/answers/<简短的问题>.md ===
（回答 + 出处）
=== END ===`,
};

const LINT_SPEC = {
  ko: `먼저 찾은 것을 번호를 붙여 짧게 말해 줘: 서로 어긋나는 내용, 낡은 내용, 아무도 링크하지 않는 노트, 있어야 하는데 없는 개념 노트.
그다음 고친 노트를 아래 형식으로 써 줘. 저장하기 전에 내가 하나씩 보고 정할게. 고칠 게 없으면 "고칠 것 없음"이라고만 말해.
=== FILE: wiki/<폴더>/<노트 이름>.md ===
(고친 노트 내용 전체)
=== END ===
- 재료(raw)에 근거가 없는 내용은 새로 지어내지 마.
- 새 노트를 만들었으면 wiki/index.md 도 통째로 다시 써서 포함해. wiki/log.md 는 쓰지 마.`,
  en: `First list what you found, briefly and numbered: contradictions, stale content, notes nothing links to, and concept notes that should exist but don't.
Then write the fixed notes in the form below. I will review them before anything is saved. If there is nothing to fix, just say "Nothing to fix".
=== FILE: wiki/<folder>/<note name>.md ===
(full fixed note)
=== END ===
- Don't make up content that has no basis in the ingredients (raw).
- If you created a new note, also rewrite wiki/index.md in full and include it. Don't write wiki/log.md.`,
  zh: `先把发现的问题编号、简短地列出来：互相矛盾的内容、过时的内容、没有任何链接指向的笔记、应该有却没有的概念笔记。
然后按下面的格式写出改好的笔记。保存之前我会先看一遍再决定。没有要改的，就只说“没有要改的”。
=== FILE: wiki/<文件夹>/<笔记名>.md ===
（改好的笔记全文）
=== END ===
- 食材（raw）里没有依据的内容不要编造。
- 如果新建了笔记，把 wiki/index.md 也整篇重写并一起给出。不要写 wiki/log.md。`,
};

// 프롬프트 머리 · 칸 이름
const WORDS = {
  ko: {
    head: '너는 아래 규칙 파일(AGENTS.md)대로 일하는 위키 관리자야. 규칙을 먼저 읽고 그대로 따라.',
    raws: '[새 재료 — raw/ 에 들어온 것. 읽기만 하고 고치지 마]',
    notes: '[지금 있는 노트]',
    omitted: '[이름만 — 길어서 내용은 뺀 노트]',
    task: '할 일: 위 재료를 ingest 해.',
    lint: '할 일: 위 위키를 lint 해.',
    question: '질문',
  },
  en: {
    head: 'You are the wiki keeper who works by the rules file (AGENTS.md) below. Read the rules first and follow them exactly.',
    raws: '[New ingredients in raw/ — read only, never edit]',
    notes: '[Current notes]',
    omitted: '[Names only — notes left out because of length]',
    task: 'Task: ingest the ingredients above.',
    lint: 'Task: lint the wiki above.',
    question: 'Question',
  },
  zh: {
    head: '你是按下面的规则文件（AGENTS.md）工作的维基管理员。先读规则，再严格照做。',
    raws: '[新食材 — 放进 raw/ 的文件。只读，不要修改]',
    notes: '【现有笔记】',
    omitted: '【只列名字 — 因篇幅省略内容的笔记】',
    task: '任务：ingest 上面的食材。',
    lint: '任务：lint 上面的维基。',
    question: '问题',
  },
};

function section(title, body) {
  return `[${title}]\n${String(body || '').trim()}\n`;
}

// kind: 'ingest' | 'query' | 'lint'
// ctx = { lang, agents, index, raws: [{ name, content }], notes: [{ path, content }], omitted: [경로], question }
function build(kind, ctx) {
  const lang = WORDS[ctx.lang] ? ctx.lang : 'ko';
  const W = WORDS[lang];
  const parts = [W.head, '', section('AGENTS.md', ctx.agents), section('wiki/index.md', ctx.index)];
  if (ctx.notes && ctx.notes.length) {
    parts.push(W.notes);
    for (const n of ctx.notes) parts.push(`=== NOTE: ${n.path} ===\n${String(n.content).trim()}\n=== END ===`);
    parts.push('');
  }
  if (ctx.omitted && ctx.omitted.length) parts.push(W.omitted, ...ctx.omitted.map((p) => `- ${p}`), '');
  if (kind === 'ingest') {
    parts.push(W.raws);
    for (const r of ctx.raws) parts.push(`=== RAW: raw/${r.name} ===\n${String(r.content).trim()}\n=== END ===`);
    parts.push('', W.task, SPEC[lang]);
  } else if (kind === 'lint') parts.push(W.lint, LINT_SPEC[lang]);
  else parts.push(section(W.question, ctx.question), QUERY_SPEC[lang]);
  return parts.join('\n');
}

// 이 AI 에게 먼저 보여 줄 노트를 고른다: 할 일의 글(needle = 새 재료나 질문)과 말이 겹치는 노트부터, 같으면 요즘 고친 것부터.
// notes = [{ path, content, mtime }] → { notes, omitted: [경로] }
const words = (s) => [...new Set(String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))];
function pickNotes(notes, needle, cap = CAP) {
  const text = String(needle || '').toLowerCase();
  const asked = text.length < 500 ? words(text) : [];
  const score = (n) => {
    const name = base(n.path).toLowerCase();
    const body = String(n.content).toLowerCase();
    return (text.includes(name) ? 10 : 0) + words(name).filter((w) => text.includes(w)).length * 2 + asked.filter((w) => body.includes(w)).length;
  };
  const list = notes.map((n) => ({ n, s: score(n) })).sort((a, b) => b.s - a.s || (b.n.mtime || 0) - (a.n.mtime || 0));
  const out = { notes: [], omitted: [] };
  let left = cap;
  for (const { n } of list) {
    if (n.content.length <= left) {
      left -= n.content.length;
      out.notes.push(n);
    } else out.omitted.push(n.path);
  }
  return out;
}

// 한 번에 싣는 재료 (적어도 하나). 나머지는 다음 요리로
function pickRaws(raws, cap = CAP) {
  const out = [];
  let left = cap;
  for (const r of raws) {
    if (out.length && r.content.length > left) continue;
    out.push(r);
    left -= r.content.length;
  }
  return out;
}

// 경로를 wiki/… 로 정리한다. 못 쓰는 경로면 null. 파일 이름에 못 쓰는 글자와 링크를 깨는 글자는 뺀다
function cleanPath(p, root) {
  let s = String(p).trim().replace(/\\/g, '/').replace(/^["'`]+|["'`]+$/g, '');
  if (root && s.startsWith(root + '/')) s = s.slice(root.length + 1);
  s = s.replace(/^\.?\//, '');
  if (!s.startsWith('wiki/') || /<[^>]*>/.test(s)) return null;
  const parts = s.split('/').map((x) => x.replace(/[:*?"<>|#^[\]]/g, '').trim());
  if (parts.length < 2 || parts.some((x) => !x || /^\.+$/.test(x))) return null;
  s = parts.join('/');
  if (/\.md$/i.test(s)) s = s.replace(/\.md$/i, '.md');
  else if (/\.(canvas|base|txt|html?|json|js|css|png|jpe?g|pdf)$/i.test(s)) return null;
  else s += '.md';
  return base(s) ? s : null;
}

const HEAD_RE = /^[\s>*`#]*===+\s*FILE:\s*(.+?)\s*===+[\s*`]*$/i;
const END_RE = /^[\s>*`]*===+\s*END\s*===+[\s*`]*$/i;
const isFence = (l) => /^\s*(```|~~~)/.test(l);

// 채팅 앱은 답이나 노트 하나하나를 코드 칸(```)으로 감싸곤 한다. 그 껍데기만 벗긴다
function unfence(lines) {
  let a = 0;
  let b = lines.length;
  const trim = () => {
    while (a < b && !lines[a].trim()) a++;
    while (b > a && !lines[b - 1].trim()) b--;
  };
  trim();
  if (b - a >= 2 && /^\s*(```|~~~)\s*(markdown|md)?\s*$/i.test(lines[a]) && /^\s*(```|~~~)\s*$/.test(lines[b - 1])) {
    a++;
    b--;
  } else if (b > a && /^\s*(```|~~~)\s*$/.test(lines[b - 1]) && lines.slice(a, b).filter(isFence).length % 2) b--;
  trim();
  return lines.slice(a, b).join('\n');
}

// AI 답 → { files: [{ path, content }], skipped: [원래 경로] } 또는 null (블록이 하나도 없음)
// END 가 빠져도 다음 FILE 이나 글 끝까지를 그 노트로 본다. 같은 경로가 두 번 나오면 뒤엣것을 쓴다
function parse(text, root) {
  const files = new Map();
  const skipped = [];
  let name = null;
  let body = [];
  const close = () => {
    if (name == null) return;
    const path = cleanPath(name, root);
    const content = unfence(body);
    if (path === 'wiki/log.md') {
      // 작업 기록은 플러그인이 적는다
    } else if (!path || !content) skipped.push(name);
    else files.set(path, { path, content: content + '\n' });
    name = null;
    body = [];
  };
  let any = false;
  for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = line.match(HEAD_RE);
    if (m) {
      close();
      any = true;
      name = m[1].trim();
    } else if (END_RE.test(line)) close();
    else if (name != null) body.push(line);
  }
  close();
  return any ? { files: [...files.values()], skipped } : null;
}

// AI 의 답이 아니라 우리가 준 프롬프트를 그대로 붙여넣었나 (흔한 실수)
const isPrompt = (text) => Object.values(WORDS).some((W) => String(text || '').includes(W.head));

module.exports = { build, parse, pickNotes, pickRaws, cleanPath, isPrompt, SPEC, QUERY_SPEC, LINT_SPEC };
