// 목차(wiki/index.md) 다루기. 목차를 통째로 다시 쓰는 일이 두 군데 있다: 체험 모드의 다음 단계, 사용자 AI 의 답.
// 그대로 덮으면 그 사이에 들어온 줄(저장한 답변 등)이 사라진다. 그래서 옛 목차에만 있던 줄을 새 목차의 같은 칸에 되살린다.
'use strict';

// '- [[노트]] — 설명' 에서 노트 이름 (폴더 · 별칭 · 제목 위치는 뗀다)
function target(line) {
  const m = String(line).match(/^\s*[-*]\s.*?\[\[([^\]|#]+)/);
  return m ? m[1].split('/').pop().trim() : null;
}

// 목차의 줄들 [{ head: '## 칸 제목', line, target }]
function entries(text) {
  let head = '';
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (/^##\s/.test(line)) head = line.trim();
    const t = target(line);
    if (t) out.push({ head, line, target: t });
  }
  return out;
}

// head 칸의 맨 끝에 한 줄 넣는다. 그 칸이 없으면 문서 끝에 새로 만든다
function insert(text, head, line) {
  const lines = String(text || '').replace(/\s+$/, '').split('\n');
  const at = head ? lines.findIndex((l) => l.trim() === head) : -1;
  if (at < 0) return [...lines, ...(head ? ['', head] : []), line, ''].join('\n');
  let end = at + 1;
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, line);
  return lines.join('\n') + '\n';
}

const has = (text, name) => entries(text).some((e) => e.target === name);

// 새 목차 next 에, 옛 목차 cur 에만 있던 줄을 되살린다. keep(노트 이름) 이 거짓이면(이미 지운 노트) 버린다
function merge(cur, next, keep = () => true) {
  let out = String(next || '');
  for (const e of entries(cur)) if (!has(out, e.target) && keep(e.target)) out = insert(out, e.head, e.line);
  return out;
}

// 한 줄 더하기 (이미 있으면 그대로). "(아직 비어 있음)" 같은 빈 표시는 지운다
function add(text, head, name, desc) {
  if (has(text, name)) return text;
  const base = String(text || '').replace(/^[(（][^\n]*[)）]\s*$/m, '');
  return insert(base, head, `- [[${name}]]${desc ? ` — ${desc}` : ''}`);
}

module.exports = { entries, insert, merge, add, has };
