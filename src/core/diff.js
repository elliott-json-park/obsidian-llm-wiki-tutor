// 줄 단위 차이. 미리보기에서 "고침"인 노트의 바뀐 줄만 보여 줄 때 쓴다
'use strict';

const MAX = 400; // 이보다 긴 노트는 표가 너무 커진다. 앞뒤 같은 줄을 떼고도 길면 통째로 바뀐 걸로 본다

// → [{ type: 'same' | 'add' | 'del', text }]
function diffLines(before, after) {
  const a = String(before || '').replace(/\n$/, '').split('\n');
  const b = String(after || '').replace(/\n$/, '').split('\n');
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  const row = (type) => (text) => ({ type, text });
  let mid;
  if (x.length > MAX || y.length > MAX) mid = [...x.map(row('del')), ...y.map(row('add'))];
  else {
    const L = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    mid = [];
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        mid.push(row('same')(x[i++]));
        j++;
      } else if (i < x.length && (j >= y.length || L[i + 1][j] >= L[i][j + 1])) mid.push(row('del')(x[i++]));
      else mid.push(row('add')(y[j++]));
    }
  }
  return [...a.slice(0, s).map(row('same')), ...mid, ...a.slice(a.length - e).map(row('same'))];
}

// 바뀐 줄과 그 앞뒤 한 줄만. 건너뛴 자리는 { type: 'gap' }
function changedOnly(rows, around = 1) {
  const keep = rows.map((_, i) => rows.slice(Math.max(0, i - around), i + around + 1).some((r) => r.type !== 'same'));
  const out = [];
  rows.forEach((r, i) => {
    if (keep[i]) out.push(r);
    else if (out.length && out[out.length - 1].type !== 'gap') out.push({ type: 'gap', text: '…' });
  });
  while (out.length && out[out.length - 1].type === 'gap') out.pop();
  return out;
}

module.exports = { diffLines, changedOnly };
