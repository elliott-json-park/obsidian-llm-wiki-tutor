// 복습 상자. 레슨의 퀴즈를 하루 · 사흘 · 일주일 · 보름 · 한 달 뒤에 다시 묻는다. 한 번에 맞히면 다음 상자로, 틀리면 처음 상자로.
// 상자는 progress.quiz = { 레슨 id: { box, due: 'YYYY-MM-DD' } }. 한 번도 안 푼 문제(건너뛴 레슨)는 묻지 않는다.
'use strict';

const GAPS = [1, 3, 7, 15, 30];

function next(prev, ok, localDay) {
  if (!ok) return { box: 0, due: localDay() };
  const box = Math.min((prev ? prev.box : 0) + 1, GAPS.length);
  return { box, due: localDay(GAPS[box - 1]) };
}

const quizOf = (L) => {
  const s = L.steps.find((x) => x.quiz);
  return s ? s.quiz : null;
};

// 오늘 물을 것 [{ L, quiz }]. 자주 틀린(상자가 낮은) 것부터
function due(quiz, lessons, today = require('./day').localDay()) {
  return lessons
    .filter((L) => quiz[L.id] && quiz[L.id].due <= today && quizOf(L))
    .map((L) => ({ L, quiz: quizOf(L) }))
    .sort((a, b) => quiz[a.L.id].box - quiz[b.L.id].box || (quiz[a.L.id].due < quiz[b.L.id].due ? -1 : 1));
}

module.exports = { next, due, quizOf, GAPS };
