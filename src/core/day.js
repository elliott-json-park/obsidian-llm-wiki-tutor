// 날짜 (사용자 컴퓨터의 지금 시각대). toISOString 은 UTC 라 한국에선 아침 9시까지 어제로 나온다. 날짜가 필요하면 여기 것을 쓴다
'use strict';

const two = (n) => String(n).padStart(2, '0');

// 오늘(+ offset 일)을 'YYYY-MM-DD' 로
function localDay(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// 파일 이름에 쓸 수 있는 지금 시각 'YYYY-MM-DD HHMM'
function localStamp() {
  const d = new Date();
  return `${localDay()} ${two(d.getHours())}${two(d.getMinutes())}`;
}

module.exports = { localDay, localStamp };
