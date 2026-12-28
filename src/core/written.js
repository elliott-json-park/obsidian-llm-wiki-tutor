// 사람이 쓴 줄만 센다: 제목(#) 줄과 글머리표만 있는 빈 줄은 뺀다
'use strict';

function writtenLines(text) {
  return String(text || '')
    .replace(/^---\n[\s\S]*?\n---\n/, '') // 맨 위 속성(frontmatter)은 글이 아니다
    .split('\n')
    .filter((s) => !/^\s*#/.test(s))
    .map((s) => s.replace(/^[\s\-*>]+(\[[ xX]\])?\s*/, '').trim())
    .filter((s) => s.length >= 2);
}

module.exports = { writtenLines };
