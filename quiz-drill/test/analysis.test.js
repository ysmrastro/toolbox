/*
 * analysis.test.js — 分析タブの集計（analysis.js）
 *
 * 日時はローカルの Date の API（new Date(年, 月, 日, 時, 分)）で作る。期待値もローカルの日付で書くので、
 * TZ=UTC でも TZ=Asia/Tokyo でも同じ結果になる。期待値はテストの中に直接書く。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const A = require('../analysis.js');

/** ローカルの日時の ISO 文字列（月は 1 始まりで書く） */
function at(y, m, d, h, min) {
  return new Date(y, m - 1, d, h || 0, min || 0).toISOString();
}

let seq = 0;
function ans(key, iso, ok) {
  seq += 1;
  return { id: 'dev:' + String(seq).padStart(5, '0'), key, at: iso, ok };
}
function clear(setId, iso) {
  seq += 1;
  return { id: 'dev:' + String(seq).padStart(5, '0'), kind: 'clear', setId, at: iso };
}
function lucky(ref, iso) {
  seq += 1;
  return { id: 'dev:' + String(seq).padStart(5, '0'), kind: 'lucky', ref, on: true, at: iso };
}

function set(id, n, cats) {
  return {
    id, title: '問題集' + id,
    questions: Array.from({ length: n }, (_, i) => Object.assign(
      { id: 'q' + (i + 1), question: '問', choices: ['あ', 'い'], answer: 1 },
      cats && cats[i] !== undefined ? { category: cats[i] } : {})),
  };
}

const NOW = new Date(2026, 10, 22, 21, 0);   // 2026-11-22（日）21:00

/* ===================== 日付 ===================== */

test('dayKey: ローカルの0時で区切る（23:59 と 翌0:01 は別の日）', () => {
  assert.strictEqual(A.dayKey(at(2026, 11, 21, 23, 59)), '2026-11-21');
  assert.strictEqual(A.dayKey(at(2026, 11, 22, 0, 1)), '2026-11-22');
});

test('addDays: 月・年をまたぐ', () => {
  assert.strictEqual(A.addDays('2026-11-30', 1), '2026-12-01');
  assert.strictEqual(A.addDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(A.addDays('2026-03-01', -1), '2026-02-28');
});

test('weekStart: 月曜始まり（日曜はその前の月曜の週）', () => {
  assert.strictEqual(A.weekStart('2026-11-22'), '2026-11-16');   // 日
  assert.strictEqual(A.weekStart('2026-11-16'), '2026-11-16');   // 月
  assert.strictEqual(A.weekStart('2026-11-17'), '2026-11-16');   // 火
});

/* ===================== 日別の集計 ===================== */

test('dailyCounts: 日ごとの回答数と正解数。日をまたぐ回答は別の日に入る', () => {
  const log = [
    ans('s::q1', at(2026, 11, 21, 23, 59), true),
    ans('s::q2', at(2026, 11, 22, 0, 1), false),
    ans('s::q1', at(2026, 11, 22, 9, 0), true),
  ];
  assert.deepStrictEqual(A.dailyCounts(log), {
    '2026-11-21': { answers: 1, corrects: 1 },
    '2026-11-22': { answers: 2, corrects: 1 },
  });
});

test('dailyCounts: 消去の印を無視して、印より前の回答も数える。印そのものは数えない', () => {
  const log = [
    ans('s::q1', at(2026, 11, 20, 10), true),
    clear('s', at(2026, 11, 21, 10)),
    ans('s::q1', at(2026, 11, 22, 10), true),
  ];
  assert.deepStrictEqual(A.dailyCounts(log), {
    '2026-11-20': { answers: 1, corrects: 1 },
    '2026-11-22': { answers: 1, corrects: 1 },
  });
});

test('dailyCounts: まぐれは不正解として数える。まぐれの印は回答に数えない', () => {
  const a = ans('s::q1', at(2026, 11, 22, 10), true);
  const log = [a, lucky(a.id, at(2026, 11, 22, 10, 1))];
  assert.deepStrictEqual(A.dailyCounts(log), { '2026-11-22': { answers: 1, corrects: 0 } });
});

test('dailyCounts: 空のログ', () => {
  assert.deepStrictEqual(A.dailyCounts([]), {});
  assert.deepStrictEqual(A.dailyCounts(undefined), {});
});

/* ===================== サマリー・連続日数 ===================== */

function dailyOf(obj) {
  const out = {};
  Object.keys(obj).forEach((k) => { out[k] = { answers: obj[k], corrects: 0 }; });
  return out;
}

test('currentStreak: 今日解いていれば今日から数える', () => {
  const d = dailyOf({ '2026-11-20': 1, '2026-11-21': 2, '2026-11-22': 3 });
  assert.strictEqual(A.currentStreak(d, NOW), 3);
});

test('currentStreak: 今日まだ解いていなければ、昨日までの連続を数える', () => {
  const d = dailyOf({ '2026-11-19': 1, '2026-11-20': 1, '2026-11-21': 2 });
  assert.strictEqual(A.currentStreak(d, NOW), 3);
});

test('currentStreak: 昨日も解いていなければ0', () => {
  const d = dailyOf({ '2026-11-19': 1, '2026-11-20': 1 });
  assert.strictEqual(A.currentStreak(d, NOW), 0);
});

test('currentStreak: 月をまたいで続く', () => {
  const d = dailyOf({ '2026-10-31': 1, '2026-11-01': 1, '2026-11-02': 1 });
  assert.strictEqual(A.currentStreak(d, new Date(2026, 10, 2, 8)), 3);
});

test('currentStreak: 0時をまたいだ直後は、新しい日の「今日」はまだ0件', () => {
  const log = [ans('s::q1', at(2026, 11, 21, 23, 59), true)];
  const d = A.dailyCounts(log);
  const justAfter = new Date(2026, 10, 22, 0, 1);
  assert.strictEqual(A.currentStreak(d, justAfter), 1);
  assert.strictEqual(A.summaryCards(d, justAfter).today, 0);
});

test('summaryCards: 今日・今週（月曜から）・累計・自己ベスト（同数なら先の日）', () => {
  const d = dailyOf({
    '2026-11-15': 9,   // 先週の日曜（今週に入らない）
    '2026-11-16': 4,   // 今週の月曜
    '2026-11-20': 9,
    '2026-11-22': 5,
  });
  const s = A.summaryCards(d, NOW);
  assert.strictEqual(s.today, 5);
  assert.strictEqual(s.week, 18);
  assert.strictEqual(s.total, 27);
  assert.strictEqual(s.days, 4);
  assert.deepStrictEqual(s.best, { date: '2026-11-15', count: 9 });
  assert.strictEqual(s.streak, 1);   // 11/21 に解いていないので、今日の1日だけ
});

test('summaryCards: 空', () => {
  assert.deepStrictEqual(A.summaryCards({}, NOW), { today: 0, week: 0, total: 0, streak: 0, best: null, days: 0 });
});

/* ===================== 日別のグラフと累計 ===================== */

test('dailySeries: 30日は今日を含めて30日。累計は期間より前の分から始まる', () => {
  const d = dailyOf({ '2026-10-01': 7, '2026-10-24': 2, '2026-11-22': 3 });
  const s = A.dailySeries(d, '30', NOW);
  assert.strictEqual(s.days.length, 30);
  assert.strictEqual(s.days[0].date, '2026-10-24');
  assert.strictEqual(s.days[29].date, '2026-11-22');
  assert.strictEqual(s.startCum, 7);
  assert.strictEqual(s.days[0].cum, 9);
  assert.strictEqual(s.days[1].cum, 9);
  assert.strictEqual(s.days[29].cum, 12);
  assert.strictEqual(s.max, 3);
  assert.strictEqual(s.active, 2);
});

test('dailySeries: 期間の切り替え（90日・1年・すべて）', () => {
  const d = dailyOf({ '2025-06-01': 1, '2026-11-22': 1 });
  assert.strictEqual(A.dailySeries(d, '90', NOW).days.length, 90);
  assert.strictEqual(A.dailySeries(d, '90', NOW).days[0].date, '2026-08-25');
  const y = A.dailySeries(d, '365', NOW);
  assert.strictEqual(y.days.length, 365);
  assert.strictEqual(y.startCum, 1);
  const all = A.dailySeries(d, 'all', NOW);
  assert.strictEqual(all.days[0].date, '2025-06-01');
  assert.strictEqual(all.startCum, 0);
  assert.strictEqual(all.days[all.days.length - 1].cum, 2);
});

test('dailySeries: 期間の中に解いた日が無ければ active は0（案内文を出す）', () => {
  const d = dailyOf({ '2026-01-01': 5 });
  const s = A.dailySeries(d, '30', NOW);
  assert.strictEqual(s.active, 0);
  assert.strictEqual(s.startCum, 5);
  assert.strictEqual(s.days[29].cum, 5);
});

test('dailySeries: 記録が空で「すべて」なら30日の枠を返す', () => {
  const s = A.dailySeries({}, 'all', NOW);
  assert.strictEqual(s.days.length, 30);
  assert.strictEqual(s.active, 0);
  assert.strictEqual(s.cumMax, 0);
});

/* ===================== 週ごとの正答率 ===================== */

test('weeklyAccuracy: 月曜始まりの週ごと。回答の無い週は rate が null', () => {
  const d = {
    '2026-11-10': { answers: 4, corrects: 1 },   // 11/9 の週
    '2026-11-21': { answers: 2, corrects: 2 },   // 11/16 の週
    '2026-11-22': { answers: 2, corrects: 1 },   // 11/16 の週（日曜）
  };
  const w = A.weeklyAccuracy(d, '30', NOW);
  // 30日の始まりは 10/24（土）→ その週の月曜 10/19 から
  assert.strictEqual(w[0].week, '2026-10-19');
  assert.strictEqual(w[w.length - 1].week, '2026-11-16');
  const byWeek = Object.fromEntries(w.map((g) => [g.week, g]));
  assert.strictEqual(byWeek['2026-11-09'].rate, 0.25);
  assert.strictEqual(byWeek['2026-11-16'].answers, 4);
  assert.strictEqual(byWeek['2026-11-16'].rate, 0.75);
  assert.strictEqual(byWeek['2026-11-02'].rate, null);
});

test('weeklyAccuracy: 期間の始まりより前の日は、同じ週でも数えない', () => {
  const d = { '2026-10-19': { answers: 10, corrects: 0 }, '2026-10-24': { answers: 2, corrects: 2 } };
  const w = A.weeklyAccuracy(d, '30', NOW);
  assert.strictEqual(w[0].answers, 2);
  assert.strictEqual(w[0].rate, 1);
});

/* ===================== カレンダー ===================== */

test('heatmap: 53列×7行。最後の列が今週で、今日より後は null', () => {
  const h = A.heatmap(dailyOf({ '2026-11-22': 3 }), NOW);
  assert.strictEqual(h.weeks.length, 53);
  const last = h.weeks[52];
  assert.strictEqual(last[0].date, '2026-11-16');
  assert.strictEqual(last[6].date, '2026-11-22');
  assert.strictEqual(last[6].answers, 3);
  const mid = A.heatmap({}, new Date(2026, 10, 18, 12));   // 水曜
  assert.strictEqual(mid.weeks[52][2].date, '2026-11-18');
  assert.strictEqual(mid.weeks[52][3], null);
  assert.strictEqual(h.from, '2025-11-17');
});

test('heatmap: 月のラベルは月の1日が入る列', () => {
  const h = A.heatmap({}, NOW);
  const nov = h.months.find((m) => m.month === 11);
  assert.ok(h.weeks[nov.col].some((c) => c && c.date === '2026-11-01'));
  assert.strictEqual(h.months.length, 12);
});

test('heatThresholds / heatLevel: 解いた日の件数の四分位で5段階', () => {
  const th = A.heatThresholds([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepStrictEqual(th, [3, 5, 7]);
  assert.strictEqual(A.heatLevel(0, th), 0);
  assert.strictEqual(A.heatLevel(1, th), 1);
  assert.strictEqual(A.heatLevel(3, th), 1);
  assert.strictEqual(A.heatLevel(4, th), 2);
  assert.strictEqual(A.heatLevel(7, th), 3);
  assert.strictEqual(A.heatLevel(8, th), 4);
  // 件数がそろっていても区切りは増えていく（段階が潰れない）
  assert.deepStrictEqual(A.heatThresholds([5, 5, 5]), [5, 6, 7]);
  assert.deepStrictEqual(A.heatThresholds([]), [1, 2, 3]);
});

/* ===================== マイルストーン ===================== */

test('milestones: 累計・1日の問題数は初めて届いた日。次の目標までの残り', () => {
  const d = dailyOf({ '2026-11-01': 60, '2026-11-02': 45, '2026-11-03': 120 });
  const m = A.milestones(d);
  const get = (kind, t) => m.list.find((x) => x.kind === kind && x.target === t);
  assert.strictEqual(get('total', 100).date, '2026-11-02');
  assert.strictEqual(get('total', 500).achieved, false);
  assert.strictEqual(get('day', 50).date, '2026-11-01');
  assert.strictEqual(get('day', 100).date, '2026-11-03');
  assert.strictEqual(get('streak', 3).date, '2026-11-03');
  assert.deepStrictEqual(m.next, { target: 500, remaining: 275 });
});

test('milestones: 連続は過去の最長で判定（途切れても達成は消えない）', () => {
  const d = dailyOf({ '2026-10-01': 1, '2026-10-02': 1, '2026-10-03': 1, '2026-10-10': 1 });
  const m = A.milestones(d);
  const s3 = m.list.find((x) => x.kind === 'streak' && x.target === 3);
  const s7 = m.list.find((x) => x.kind === 'streak' && x.target === 7);
  assert.strictEqual(s3.date, '2026-10-03');
  assert.strictEqual(s7.achieved, false);
});

test('milestones: 空の記録は何も達成していない。次は100問', () => {
  const m = A.milestones({});
  assert.ok(m.list.every((x) => !x.achieved));
  assert.deepStrictEqual(m.next, { target: 100, remaining: 100 });
});

/* ===================== 習熟度 ===================== */

test('mastery: 未回答・苦手・学習中・定着に分ける', () => {
  const sets = [set('s', 5)];
  const t = (d, h) => at(2026, 11, d, h);
  const log = [
    // q1: 3連続正解・正答率100% → 定着
    ans('s::q1', t(1, 9), true), ans('s::q1', t(2, 9), true), ans('s::q1', t(3, 9), true),
    // q2: 最後が不正解 → 苦手
    ans('s::q2', t(1, 9), true), ans('s::q2', t(2, 9), false),
    // q3: 正解2回だけ（直近3回に届かない）→ 学習中
    ans('s::q3', t(1, 9), true), ans('s::q3', t(2, 9), true),
    // q4: 直近3回は正解だが正答率 3/4=75% → 学習中（苦手でもない: 75% ≥ 70%）
    ans('s::q4', t(1, 9), false), ans('s::q4', t(2, 9), true), ans('s::q4', t(3, 9), true), ans('s::q4', t(4, 9), true),
    // q5: 未回答
  ];
  const m = A.mastery(sets, log);
  assert.deepStrictEqual(m, { total: 5, unseen: 1, weak: 1, learning: 2, mastered: 1, answered: 4, answeredRate: 0.8 });
});

test('mastery: 消去の印より前の回答は数えない（未回答に戻る）', () => {
  const sets = [set('s', 2)];
  const log = [
    ans('s::q1', at(2026, 11, 1, 9), true), ans('s::q1', at(2026, 11, 2, 9), true), ans('s::q1', at(2026, 11, 3, 9), true),
    clear('s', at(2026, 11, 4, 9)),
    ans('s::q2', at(2026, 11, 5, 9), false),
  ];
  const m = A.mastery(sets, log);
  assert.strictEqual(m.unseen, 1);
  assert.strictEqual(m.weak, 1);
  assert.strictEqual(m.mastered, 0);
});

test('mastery: まぐれは不正解として数える（直近3回の連続が切れる）', () => {
  const sets = [set('s', 1)];
  const a = ans('s::q1', at(2026, 11, 3, 9), true);
  const log = [ans('s::q1', at(2026, 11, 1, 9), true), ans('s::q1', at(2026, 11, 2, 9), true), a, lucky(a.id, at(2026, 11, 3, 10))];
  const m = A.mastery(sets, log);
  assert.strictEqual(m.mastered, 0);
  assert.strictEqual(m.weak, 1);   // 最後がまぐれ＝不正解
});

test('mastery: 読み込んでいない問題集の回答は数えない。問題が無ければ answeredRate は null', () => {
  const log = [ans('other::q1', at(2026, 11, 1, 9), true)];
  assert.strictEqual(A.mastery([set('s', 2)], log).unseen, 2);
  assert.strictEqual(A.mastery([], log).answeredRate, null);
});

/* ===================== 問題集ごと・分類ごと ===================== */

test('sinceMs: 今月・30日・日付・全期間', () => {
  assert.strictEqual(A.sinceMs('all', NOW), null);
  assert.strictEqual(A.sinceMs('', NOW), null);
  assert.strictEqual(A.sinceMs('month', NOW), new Date(2026, 10, 1).getTime());
  assert.strictEqual(A.sinceMs('30', NOW), new Date(2026, 9, 24).getTime());
  assert.strictEqual(A.sinceMs('2026-11-05', NOW), new Date(2026, 10, 5).getTime());
  assert.strictEqual(A.sinceMs('2026-02-30', NOW), null);
});

test('breakdown: 実施数の多い順。消去の印を反映し、開始日以降だけを数える', () => {
  const sets = [set('a', 3, ['地理', '歴史', '地理']), set('b', 2, ['歴史'])];   // b の q2 は分類なし
  const log = [
    ans('a::q1', at(2026, 11, 1, 9), true),
    ans('a::q2', at(2026, 11, 10, 9), false),
    ans('b::q1', at(2026, 11, 10, 9), true),
    ans('b::q1', at(2026, 11, 11, 9), true),
    ans('b::q2', at(2026, 11, 12, 9), false),
    clear('a', at(2026, 11, 5, 9)),   // a の 11/1 の回答は数えない
  ];
  const all = A.breakdown(sets, log, null);
  assert.deepStrictEqual(all.bySet.map((g) => [g.id, g.answers, g.answered, g.questions, g.rate]), [
    ['b', 3, 2, 2, 2 / 3],
    ['a', 1, 1, 3, 0],
  ]);
  assert.deepStrictEqual(all.byCategory.map((g) => [g.category, g.answers]), [['歴史', 3], [null, 1], ['地理', 0]]);

  const since = A.breakdown(sets, log, new Date(2026, 10, 11).getTime());
  assert.deepStrictEqual(since.bySet.map((g) => [g.id, g.answers]), [['b', 2], ['a', 0]]);
  assert.strictEqual(since.bySet[1].rate, null);
});

test('breakdown: 開始日より前に付けた消去の印も反映する', () => {
  const sets = [set('a', 1)];
  const log = [ans('a::q1', at(2026, 11, 20, 9), true), clear('a', at(2026, 11, 20, 10)), ans('a::q1', at(2026, 11, 21, 9), false)];
  const r = A.breakdown(sets, log, new Date(2026, 10, 21).getTime());
  assert.strictEqual(r.bySet[0].answers, 1);
  assert.strictEqual(r.bySet[0].rate, 0);
  const r2 = A.breakdown(sets, log, new Date(2026, 10, 1).getTime());
  assert.strictEqual(r2.bySet[0].answers, 1);   // 印より前の 11/20 9:00 は数えない
});

test('breakdown: 空のログ', () => {
  const r = A.breakdown([set('a', 2)], [], null);
  assert.strictEqual(r.bySet[0].answers, 0);
  assert.strictEqual(r.bySet[0].rate, null);
});

test('投稿の文章: 今日解いていれば今日の数を入れ、3桁ごとに区切る', () => {
  assert.strictEqual(A.shareText({ today: 64, streak: 24, total: 3159 }), '4択ドリルで、今日は64問。連続24日、累計3,159問。');
  assert.strictEqual(A.shareText({ today: 0, streak: 0, total: 5 }), '4択ドリルの学習の記録。連続0日、累計5問。');
});

test('投稿の画像: 数字とカレンダーが入り、問題集の名前は入らない', () => {
  const C = require('../charts.js');
  const now = new Date(2026, 10, 27, 12, 0);
  const daily = A.dailyCounts([ans('secret::q1', at(2026, 11, 27, 9), true)]);
  const card = C.shareCard({ date: '2026年11月27日（金）', streak: 1, today: 1, week: 1, total: 123456, heat: A.heatmap(daily, now, 34), series: A.dailySeries(daily, '30', now) });
  assert.strictEqual(card.width, 1200);
  assert.strictEqual(card.height, 1080);
  assert.match(card.svg, /直近30日の問題数と累計/);
  assert.strictEqual(card.svg.match(/data-bar=/g).length, 1);   // 解いた日は1日だけ
  assert.match(card.svg, /^<svg xmlns=/);
  assert.match(card.svg, /123,456<tspan/);
  assert.match(card.svg, /直近34週/);
  assert.doesNotMatch(card.svg, /secret|NaN|undefined|class=/);
});

test('投稿の画像: 記録が無くても作れる（棒も線も出さない）', () => {
  const C = require('../charts.js');
  const now = new Date(2026, 10, 27, 12, 0);
  const daily = A.dailyCounts([]);
  const card = C.shareCard({ date: '2026年11月27日（金）', streak: 0, today: 0, week: 0, total: 0, heat: A.heatmap(daily, now, 34), series: A.dailySeries(daily, '30', now) });
  assert.doesNotMatch(card.svg, /NaN|undefined|Infinity|data-bar=|<path/);
});

/* ===================== 結果の投稿 ===================== */

const Qz = require('../quiz.js');
const Ch = require('../charts.js');

function finishedOf(points, picks, extra) {
  const questions = picks.map((_, i) => Object.assign({ id: 'q' + i, question: 'ひみつの問題文' + i, choices: ['a', 'b', 'c', 'd'], answer: 1 },
    points ? { points: points[i] } : {}));
  const set = { id: 's', title: '1級 第9回', questions };
  const index = {};
  const answers = {};
  const order = questions.map((q, i) => {
    const key = 's::' + q.id;
    index[key] = { set, question: q, index: i };
    answers[key] = { order: [0, 1, 2, 3], picked: picks[i], correct: picks[i] === 0, lucky: false };
    return key;
  });
  return { f: Object.assign({ mode: 'seq', order, answers }, extra || {}), index };
}

test('結果の要約: 通しの回は正解数・正答率・得点を数え、まぐれは不正解にする', () => {
  const { f, index } = finishedOf([2, 2, 3, 3], [0, 0, 0, 1]);
  f.answers['s::q1'].lucky = true;
  const r = Qz.resultSummary(f, index);
  assert.deepStrictEqual([r.correct, r.total, r.rate, r.points, r.maxPoints, r.lucky, r.blank], [2, 4, 50, 5, 10, 1, 0]);
  assert.deepStrictEqual(r.marks, ['ok', 'ng', 'ok', 'ng']);
  assert.strictEqual(r.title, '1級 第9回');
  assert.strictEqual(r.mock, null);
});

test('結果の要約: 模擬試験の練習は、制限時間内の答えを主に出し、時間外を含めた結果を添える', () => {
  const points = [30, 30, 20, 20];
  const { f, index } = finishedOf(points, [0, 0, 0, null], { mode: 'mock', practice: true, elapsedSec: 3100, limitSec: 3000, auto: false });
  f.inTime = { 's::q0': 0, 's::q1': 0, 's::q2': null, 's::q3': null };
  const r = Qz.resultSummary(f, index);
  assert.deepStrictEqual([r.correct, r.points, r.blank], [2, 60, 2]);
  assert.deepStrictEqual(r.marks, ['ok', 'ok', 'blank', 'blank']);
  assert.deepStrictEqual(r.mock.all, { correct: 3, points: 80 });
  assert.strictEqual(r.mock.over, true);
  assert.deepStrictEqual(r.mock.pass, { line: 70, ok: false, short: 10 });
});

test('結果の要約: リハーサルは提出した答えで数え、100点満点でなければ合格ラインを出さない', () => {
  const { f, index } = finishedOf([2, 2], [0, null], { mode: 'mock', practice: false, elapsedSec: 100, limitSec: 3000, auto: false });
  f.inTime = { 's::q0': 0, 's::q1': null };
  const r = Qz.resultSummary(f, index);
  assert.deepStrictEqual([r.correct, r.blank, r.mock.pass, r.mock.over], [1, 1, null, false]);
});

test('結果の投稿の文章: 名前の有無と、模擬試験の呼び方', () => {
  const { f, index } = finishedOf([2, 2], [0, 1]);
  const r = Qz.resultSummary(f, index);
  assert.strictEqual(A.resultShareText(r, r.title), '4択ドリルで「1級 第9回」を解いた。2問中1問正解（50%）。得点 2 / 4点。');
  assert.strictEqual(A.resultShareText(r, ''), '4択ドリルで、2問中1問正解（50%）。得点 2 / 4点。');
  const m = finishedOf(null, [0], { mode: 'mock', practice: false, elapsedSec: 1, limitSec: 3000 });
  assert.strictEqual(A.resultShareText(Qz.resultSummary(m.f, m.index), ''), '4択ドリルの模擬試験（リハーサル）で、1問中1問正解（100%）。');
});

test('結果の画像: 数字と正誤の並びが入り、問題文は入らない。名前は指定したときだけ', () => {
  const { f, index } = finishedOf([2, 2, 3], [0, 1, 0]);
  const r = Qz.resultSummary(f, index);
  const card = Ch.resultCard({ date: '2026年11月29日（日）', title: r.title, mode: '問題集ごとに通し', result: r });
  assert.deepStrictEqual([card.width, card.height], [1200, 675]);
  assert.strictEqual(card.svg.match(/data-mark=/g).length, 3);
  assert.match(card.svg, /1級 第9回/);
  assert.match(card.svg, /得点/);
  assert.doesNotMatch(card.svg, /ひみつ|合格ライン|NaN|undefined|Infinity|class=/);
  const noName = Ch.resultCard({ date: 'd', title: '', mode: 'm', result: r });
  assert.doesNotMatch(noName.svg, /第9回/);
});

test('結果の画像: 問題が多すぎてマスが入らないときは、割合の帯にする', () => {
  const { f, index } = finishedOf(null, Array.from({ length: 600 }, (_, i) => i % 2));
  const r = Qz.resultSummary(f, index);
  const card = Ch.resultCard({ date: 'd', title: '<長い&名前>'.repeat(10), mode: 'm', result: r });
  assert.doesNotMatch(card.svg, /data-mark=|NaN|undefined|<長い/);
  assert.strictEqual(card.svg.match(/data-share=/g).length, 2);
});

test('結果の投稿: 練習で時間を超えた回は、文章も画像も制限時間内の結果だと分かる', () => {
  const { f, index } = finishedOf([50, 50], [0, 0], { mode: 'mock', practice: true, elapsedSec: 3100, limitSec: 3000 });
  f.inTime = { 's::q0': 0, 's::q1': null };
  const r = Qz.resultSummary(f, index);
  assert.strictEqual(A.resultShareText(r, ''), '4択ドリルの模擬試験（練習）で、制限時間内は2問中1問正解（50%）。得点 50 / 100点。');
  const card = Ch.resultCard({ date: 'd', title: '', mode: 'm', result: r });
  assert.match(card.svg, /正解（制限時間内）/);
  assert.match(card.svg, /正答率（制限時間内）/);
  assert.match(card.svg, /制限時間内の未解答 1問/);
  assert.match(card.svg, /時間外の答えを含めると 2問正解・100点/);
});
