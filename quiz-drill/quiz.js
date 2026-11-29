/*
 * quiz.js — 4択ドリルの純粋な処理
 *
 * 【方針】ここに置く関数は**引数だけで答えが決まる**ようにする（DOM・保存先・時計に触らない）。
 * 乱数も引数 rand（0以上1未満を返す関数）で受け取る。テストで決まった並びを作って確かめるため。
 * app.js は DOM に結び付いた1枚のクロージャで外から呼べないので、計算はここに置く。
 *
 * 選択肢の番号は2種類ある。混ぜないこと。
 *   - 元の番号（original）: ファイルの choices の並び。answer / answers はこちらの 1 始まり
 *   - 表示位置（display） : 画面で並べ替えた後の並び
 * このファイルの中では両方とも 0 始まりの添字で扱い、1 始まりにするのは入口（answer の解釈）と
 * 画面の表示だけにする。
 */
var QD_QUIZ = (function () {
  'use strict';

  var FORMAT = 'yontaku-drill/1';

  /* ===================== まとめて削除 ===================== */

  /**
   * まとめて削除の確認の文。pick は { sets, texts, records }（true のものを消す）、
   * n は { sets: 問題集の数, questions: 問題の数, texts: テキストの数, records: 回答の件数 }。
   * 何も選んでいなければ null
   */
  function wipeConfirmText(pick, n) {
    var items = [];
    if (pick.sets) items.push('問題集 ' + n.sets + '個（' + n.questions + '問）');
    if (pick.texts) items.push('自作テキスト ' + n.texts + '個');
    if (pick.records) items.push('学習の記録（回答 ' + n.records + '件・前回の正解の位置・進行中の出題）');
    if (!items.length) return null;
    return '次のものを、この端末から削除します。\n\n・' + items.join('\n・') +
      '\n\n元に戻せません。必要なら、先に「記録を書き出す」で書き出してください。よろしいですか？';
  }

  /* ===================== 数式（TeX）の切り分け ===================== */

  /**
   * 文字列を「文字」と「式」に分ける。式の印は `$…$`（行内）と `$$…$$`（独立した式）。
   * ドル記号そのものは `\$` と書く（文字の側では `$` に直す。式の中ではそのまま TeX に渡す）。
   * 対応が取れない `$`（奇数個など）があるときは、何も落とさず全体を1つの文字として返す。
   * 中身が空の式（`$$` だけ、`$ $` ではなく `$$` の直後が `$$`）も、印を文字のまま残す。
   * `$` も `\$` も含まない文字列は、必ず [{type:'text', value: 元の文字列}] になる（従来の描画と同じ）。
   * 戻り値: [{type:'text', value}] と [{type:'math', value, display}] の並び
   */
  function splitMath(text) {
    var s = String(text == null ? '' : text);
    if (s.indexOf('$') < 0) return [{ type: 'text', value: s }];
    var out = [];
    var buf = '';
    var i = 0;
    function flush() {
      if (buf) out.push({ type: 'text', value: buf });
      buf = '';
    }
    /** from 以降で、エスケープされていない delim の位置。無ければ -1 */
    function findClose(from, delim) {
      for (var j = from; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s.substr(j, delim.length) === delim) return j;
      }
      return -1;
    }
    while (i < s.length) {
      var c = s[i];
      if (c === '\\' && s[i + 1] === '$') { buf += '$'; i += 2; continue; }
      if (c !== '$') { buf += c; i++; continue; }
      var display = s[i + 1] === '$';
      var delim = display ? '$$' : '$';
      var start = i + delim.length;
      var end = findClose(start, delim);
      if (end < 0) return [{ type: 'text', value: s }];
      var body = s.slice(start, end);
      if (body.trim() === '') {
        buf += s.slice(i, end + delim.length);   // 空の式は、印を文字のまま残す
      } else {
        flush();
        out.push({ type: 'math', value: body.trim(), display: display });
      }
      i = end + delim.length;
    }
    flush();
    return out;
  }

  /* ===================== 検証 ===================== */

  function isNonEmptyString(v) {
    return typeof v === 'string' && v.trim() !== '';
  }

  function isId(v) {
    return isNonEmptyString(v) || (typeof v === 'number' && isFinite(v));
  }

  function isInt(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
  }

  /** 任意項目の型を確かめる。問題があればメッセージを返す */
  function optionalErrors(q) {
    var errs = [];
    if (q.no !== undefined && !isInt(q.no)) errs.push('no は整数で書いてください');
    if (q.points !== undefined && !(typeof q.points === 'number' && isFinite(q.points) && q.points > 0)) {
      errs.push('points は正の数で書いてください');
    }
    ['category', 'explanation', 'supplement', 'image', 'imageAlt'].forEach(function (k) {
      if (q[k] !== undefined && typeof q[k] !== 'string') errs.push(k + ' は文字列で書いてください');
    });
    if (q.tags !== undefined && !(Array.isArray(q.tags) && q.tags.every(isNonEmptyString))) {
      errs.push('tags は文字列の配列で書いてください');
    }
    if (q.fixedOrder !== undefined && typeof q.fixedOrder !== 'boolean') {
      errs.push('fixedOrder は true か false で書いてください');
    }
    return errs;
  }

  function questionErrors(q) {
    if (!q || typeof q !== 'object') return ['問題がオブジェクトではありません'];
    var errs = [];
    if (!isId(q.id)) errs.push('id がありません');
    if (!isNonEmptyString(q.question)) errs.push('question（問題文）がありません');

    var n = Array.isArray(q.choices) ? q.choices.length : 0;
    if (!Array.isArray(q.choices) || n < 2) {
      errs.push('choices（選択肢）が2個以上ありません');
    } else if (!q.choices.every(isNonEmptyString)) {
      errs.push('choices に空の選択肢があります');
    }

    // 正解は answer と answers のどちらか一方があればよい（両方あれば answers を使う）
    if (q.answer === undefined && q.answers === undefined) {
      errs.push('answer または answers（正解の番号）がありません');
    } else if (q.answer !== undefined) {
      if (!isInt(q.answer)) {
        errs.push('answer は正解の番号（整数）で書いてください');
      } else if (n >= 2 && (q.answer < 1 || q.answer > n)) {
        errs.push('answer が選択肢の範囲外です（1〜' + n + '）');
      }
    }

    if (q.answers !== undefined) {
      if (!Array.isArray(q.answers) || q.answers.length === 0 || !q.answers.every(isInt)) {
        errs.push('answers は正解の番号の配列で書いてください');
      } else if (n >= 2 && q.answers.some(function (a) { return a < 1 || a > n; })) {
        errs.push('answers に選択肢の範囲外の番号があります（1〜' + n + '）');
      }
    }
    return errs.concat(optionalErrors(q));
  }

  /**
   * 問題ファイル（JSON を解釈したもの）を検証する。
   * 返り値 { ok, errors: [文字列], sets }。ok でなければ sets は空。
   * errors はどの問題集の何問目（id）の何が悪いかを1行ずつ書いたもの。
   */
  function validateFile(data) {
    var errors = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['問題ファイルの形式ではありません'], sets: [] };
    }
    if (data.format !== FORMAT) {
      return {
        ok: false,
        errors: ['format が "' + FORMAT + '" ではありません（' + JSON.stringify(data.format) + '）'],
        sets: [],
      };
    }
    if (!Array.isArray(data.sets) || data.sets.length === 0) {
      return { ok: false, errors: ['sets（問題集）がありません'], sets: [] };
    }

    var setIds = {};
    data.sets.forEach(function (set, si) {
      var where = (si + 1) + '番目の問題集';
      if (!set || typeof set !== 'object') {
        errors.push(where + ': 問題集がオブジェクトではありません');
        return;
      }
      if (isNonEmptyString(set.title)) where = '問題集「' + set.title + '」';

      if (!isNonEmptyString(set.id)) {
        errors.push(where + ': id がありません');
      } else if (setIds[set.id]) {
        errors.push(where + ': 問題集の id「' + set.id + '」が重複しています');
      } else {
        setIds[set.id] = true;
      }
      if (!isNonEmptyString(set.title)) errors.push(where + ': title（表示名）がありません');

      if (!Array.isArray(set.questions) || set.questions.length === 0) {
        errors.push(where + ': questions（問題）がありません');
        return;
      }

      var qIds = {};
      set.questions.forEach(function (q, qi) {
        var qWhere = where + 'の ' + (qi + 1) + ' 問目' +
          (q && isId(q.id) ? '（id: ' + q.id + '）' : '');
        questionErrors(q).forEach(function (e) { errors.push(qWhere + ': ' + e); });
        if (q && isId(q.id)) {
          var key = String(q.id);
          if (qIds[key]) errors.push(qWhere + ': 問題の id が重複しています');
          qIds[key] = true;
        }
      });
    });

    return errors.length
      ? { ok: false, errors: errors, sets: [] }
      : { ok: true, errors: [], sets: data.sets };
  }

  /* ===================== 統合 ===================== */

  /**
   * 読み込み済みの問題集に新しい問題集を足す。同じ id は置き換え（位置はそのまま）、違う id は末尾に追加。
   * 返り値 { sets, added: [id], replaced: [id] }。引数は書き換えない。
   */
  function mergeSets(existing, incoming) {
    var sets = existing.slice();
    var added = [];
    var replaced = [];
    incoming.forEach(function (set) {
      var i = -1;
      for (var k = 0; k < sets.length; k++) {
        if (sets[k].id === set.id) { i = k; break; }
      }
      if (i >= 0) {
        sets[i] = set;
        if (replaced.indexOf(set.id) < 0 && added.indexOf(set.id) < 0) replaced.push(set.id);
      } else {
        sets.push(set);
        added.push(set.id);
      }
    });
    return { sets: sets, added: added, replaced: replaced };
  }

  /* ===================== 模擬試験 ===================== */

  var MOCK_LIMIT_SEC = 50 * 60;   // 本番と同じ50分
  var MOCK_PASS_POINTS = 70;      // 100点満点のときの合格ライン

  /** 残り秒数。開始時刻（ms）から制限時間を引いて、0 未満にはしない */
  function remainingSeconds(startedAt, limitSec, nowMs) {
    return Math.max(0, Math.ceil(limitSec - (nowMs - startedAt) / 1000));
  }

  /** 制限時間を超えた秒数。超えていなければ 0（練習モードで、0 を過ぎても続けたときの表示に使う） */
  function overSeconds(startedAt, limitSec, nowMs) {
    return Math.max(0, Math.floor((nowMs - startedAt) / 1000 - limitSec));
  }

  /** 秒を「49:05」の形にする */
  function formatClock(sec) {
    var s = Math.max(0, Math.round(sec));
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
  }

  /**
   * 模擬試験の途中経過。order は問題の鍵の並び、answers は 鍵 → 選んだ選択肢（元の番号・0始まり）、
   * flags は 鍵 → true（あとで見直す）。返り値は、未解答・見直しの鍵を出題順に並べたもの
   */
  function mockStatus(order, answers, flags) {
    var unanswered = order.filter(function (k) { return answers[k] === undefined; });
    var flagged = order.filter(function (k) { return !!flags[k]; });
    return { answered: order.length - unanswered.length, unanswered: unanswered, flagged: flagged };
  }

  /** 100点満点のときだけ、合格ライン（70点）に対する結果を返す。それ以外は null */
  function passResult(sc) {
    if (!sc.hasPoints || sc.maxPoints !== 100) return null;
    return { line: MOCK_PASS_POINTS, ok: sc.points >= MOCK_PASS_POINTS, short: Math.max(0, MOCK_PASS_POINTS - sc.points) };
  }

  /* ===================== 自作テキスト ===================== */

  var TEXT_FORMAT = 'yontaku-text/1';

  /**
   * 自作テキストのファイル（公式や単位の換算などをまとめたもの）を検証する。
   * 形は { format, texts: [{ id, title, sections: [{ title, note?, items: [{ term, value, note? }] }] }] }。
   * 返り値 { ok, errors: [文字列], texts }。誤りが1つでもあれば ok は false。
   */
  function validateTextFile(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['テキストファイルの形式ではありません'], texts: [] };
    }
    if (data.format !== TEXT_FORMAT) {
      return {
        ok: false,
        errors: ['format が "' + TEXT_FORMAT + '" ではありません（' + JSON.stringify(data.format) + '）'],
        texts: [],
      };
    }
    if (!Array.isArray(data.texts) || data.texts.length === 0) {
      return { ok: false, errors: ['texts（テキスト）がありません'], texts: [] };
    }
    var errors = [];
    var ids = {};
    data.texts.forEach(function (text, ti) {
      var where = (ti + 1) + '番目のテキスト';
      if (!text || typeof text !== 'object') {
        errors.push(where + ': テキストがオブジェクトではありません');
        return;
      }
      if (isNonEmptyString(text.title)) where = 'テキスト「' + text.title + '」';
      if (!isNonEmptyString(text.id)) {
        errors.push(where + ': id がありません');
      } else if (ids[text.id]) {
        errors.push(where + ': テキストの id「' + text.id + '」が重複しています');
      } else {
        ids[text.id] = true;
      }
      if (!isNonEmptyString(text.title)) errors.push(where + ': title（表示名）がありません');
      if (!Array.isArray(text.sections) || text.sections.length === 0) {
        errors.push(where + ': sections（節）がありません');
        return;
      }
      text.sections.forEach(function (sec, si) {
        var sWhere = where + ' の' + (si + 1) + '番目の節';
        if (!sec || typeof sec !== 'object') {
          errors.push(sWhere + ': 節がオブジェクトではありません');
          return;
        }
        if (!isNonEmptyString(sec.title)) errors.push(sWhere + ': title（見出し）がありません');
        else sWhere = where + ' の節「' + sec.title + '」';
        if (sec.note !== undefined && typeof sec.note !== 'string') errors.push(sWhere + ': note は文字列にしてください');
        if (!Array.isArray(sec.items) || sec.items.length === 0) {
          errors.push(sWhere + ': items（項目）がありません');
          return;
        }
        sec.items.forEach(function (item, ii) {
          var iWhere = sWhere + ' の' + (ii + 1) + '番目の項目';
          if (!item || typeof item !== 'object') {
            errors.push(iWhere + ': 項目がオブジェクトではありません');
            return;
          }
          if (!isNonEmptyString(item.term)) errors.push(iWhere + ': term（用語）がありません');
          if (!isNonEmptyString(item.value)) errors.push(iWhere + ': value（値・式）がありません');
          if (item.note !== undefined && typeof item.note !== 'string') errors.push(iWhere + ': note は文字列にしてください');
        });
      });
    });
    return { ok: errors.length === 0, errors: errors, texts: errors.length ? [] : data.texts };
  }

  /** 自作テキストの項目の数 */
  function countTextItems(text) {
    return text.sections.reduce(function (n, sec) { return n + sec.items.length; }, 0);
  }

  /* ===================== 出題順 ===================== */

  /** 問題を指す鍵。問題の id は問題集の中でしか一意でないので、問題集の id と組にする */
  function questionKey(setId, questionId) {
    return setId + '::' + String(questionId);
  }

  /** 鍵 → { set, question, index } の表を作る */
  function indexSets(sets) {
    var map = {};
    sets.forEach(function (set) {
      set.questions.forEach(function (q, i) {
        map[questionKey(set.id, q.id)] = { set: set, question: q, index: i };
      });
    });
    return map;
  }

  /** Fisher–Yates。新しい配列を返す */
  function shuffle(list, rand) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /** 通し: no の順（no が無い問題は配列の位置で並べる。同じ no なら配列順） */
  function sequentialOrder(set) {
    return set.questions
      .map(function (q, i) { return { q: q, i: i, no: q.no !== undefined ? q.no : Infinity }; })
      .sort(function (a, b) { return a.no - b.no || a.i - b.i; })
      .map(function (e) { return questionKey(set.id, e.q.id); });
  }

  /* ===================== 問題を探す =====================
   * 入力が数字だけなら問番号（その問題集の no。no が無い問題は配列の順＝位置+1）、
   * それ以外は語（問題文・選択肢・解説・補足に含まれる文字列）として探す。
   * 前後を引用符 "…" で囲むと、数字だけでも語として探す。
   */

  /** 検索用の正規化: 全角半角（NFKC）をそろえ、大文字小文字を区別しない */
  function normalizeForSearch(text) {
    return String(text == null ? '' : text).normalize('NFKC').toLowerCase();
  }

  /** 問題の探す対象の文字（問題文・選択肢・解説・補足）。TeX の式もそのまま入る */
  function searchableText(question) {
    var parts = [question.question];
    (question.choices || []).forEach(function (c) { parts.push(c); });
    parts.push(question.explanation, question.supplement);
    return normalizeForSearch(parts.filter(function (x) { return x != null; }).join('\n'));
  }

  /**
   * 問題を探す。setId が空（null・''）なら sets すべて。
   * 返り値 { mode: 'empty'|'number'|'text', hits: [{ key, set, question, index }], total }。
   * hits は limit 件まで（問題集の並び順 → 問題集の中は問番号順）。total は該当の総数。
   */
  function searchQuestions(sets, setId, input, limit) {
    var raw = normalizeForSearch(input).trim();
    var empty = { mode: 'empty', hits: [], total: 0 };
    if (!raw) return empty;
    var mode = 'text';
    var terms;
    var m = /^["\u201c\u201d](.*)["\u201c\u201d]$/.exec(raw);
    if (m && raw.length >= 2) {
      terms = m[1].split(/\s+/).filter(Boolean);   // 引用符の中は語として探す（数字だけでも）
      if (!terms.length) return empty;
    } else if (/^\d+$/.test(raw)) {
      mode = 'number';
      terms = [parseInt(raw, 10)];
    } else {
      terms = raw.split(/\s+/).filter(Boolean);
    }
    var target = setId ? sets.filter(function (s) { return s.id === setId; }) : sets;
    var all = [];
    target.forEach(function (set) {
      var entries = set.questions.map(function (q, i) {
        return { key: questionKey(set.id, q.id), set: set, question: q, index: i };
      }).sort(function (a, b) {
        var an = a.question.no !== undefined ? a.question.no : Infinity;
        var bn = b.question.no !== undefined ? b.question.no : Infinity;
        return an - bn || a.index - b.index;
      });
      entries.forEach(function (e) {
        var ok;
        if (mode === 'number') {
          ok = (e.question.no !== undefined ? e.question.no : e.index + 1) === terms[0];
        } else {
          var hay = searchableText(e.question);
          ok = terms.every(function (t) { return hay.indexOf(t) >= 0; });
        }
        if (ok) all.push(e);
      });
    });
    return { mode: mode, hits: all.slice(0, limit == null ? all.length : limit), total: all.length };
  }

  /** 同じ問題集の中で、問番号順に delta（-1 / +1）だけ隣の問題の鍵。端なら null */
  function neighborKey(set, key, delta) {
    var order = sequentialOrder(set);
    var i = order.indexOf(key);
    if (i < 0) return null;
    var j = i + delta;
    return j >= 0 && j < order.length ? order[j] : null;
  }

  /** 問題集の中でランダム */
  function randomOrder(set, rand) {
    return shuffle(sequentialOrder(set), rand);
  }

  /** 全問題からランダム。count が null か全問より多ければ全問 */
  function allRandomOrder(sets, count, rand) {
    var keys = [];
    sets.forEach(function (set) { keys = keys.concat(sequentialOrder(set)); });
    var a = shuffle(keys, rand);
    return count == null ? a : a.slice(0, count);
  }

  /* ===================== 絞り込み =====================
   * 絞り込みは「問題集の問題を減らした写し」を作る形にする。出題順の関数（通し・ランダム）は
   * そのまま使え、どの出題方法にも同じように効く。
   */

  /** 読み込んだ問題に出てくるタグ（最初に出てきた順・重複なし） */
  function collectTags(sets) {
    var tags = [];
    sets.forEach(function (set) {
      set.questions.forEach(function (q) {
        (q.tags || []).forEach(function (t) {
          if (tags.indexOf(t) < 0) tags.push(t);
        });
      });
    });
    return tags;
  }

  /**
   * filter: { type: 'all' } / { type: 'only', tag } / { type: 'exclude', tag }。
   * タグの無い問題は「だけ」には入らず、「除く」には入る。
   */
  function matchesFilter(question, filter) {
    if (!filter || filter.type === 'all') return true;
    var has = Array.isArray(question.tags) && question.tags.indexOf(filter.tag) >= 0;
    if (filter.type === 'only') return has;
    if (filter.type === 'exclude') return !has;
    return true;
  }

  /** 問題を条件で絞った問題集の写しを返す。0問になった問題集は落とす。引数は書き換えない */
  function selectQuestions(sets, pred) {
    return sets
      .map(function (set) {
        var qs = set.questions.filter(function (q) { return pred(set, q); });
        return Object.assign({}, set, { questions: qs });
      })
      .filter(function (set) { return set.questions.length > 0; });
  }

  function filterSets(sets, filter) {
    return selectQuestions(sets, function (set, q) { return matchesFilter(q, filter); });
  }

  /**
   * 前に間違えた問題: 記録で「最後に解いたとき不正解」だった問題だけに絞る。
   * summary は summarizeLog() の返り値（鍵 → { last: 'correct' | 'wrong', lastAt, ... }）。
   * sinceMs（省略可）は、その時刻以降に間違えた問題だけに絞る（wrongSinceMs() で決める）。
   */
  function filterWrong(sets, summary, sinceMs) {
    return selectQuestions(sets, function (set, q) {
      var st = summary[questionKey(set.id, q.id)];
      if (!st || st.last !== 'wrong') return false;
      // sinceMs があれば、最後の不正解がその時刻以降のものだけ
      return sinceMs == null || Date.parse(st.lastAt) >= sinceMs;
    });
  }

  /**
   * 記録の中で、sinceMs 以降に一度でも不正解だった問題の鍵（鍵 → true）。sinceMs が null なら全期間。
   * 間違えたあとに正解し直した問題も入る。消去の印とまぐれ（不正解として数える）は、集計と同じ扱い。
   */
  function wrongKeysSince(log, sinceMs) {
    var map = {};
    effectiveLog(log).forEach(function (e) {
      if (e.ok) return;
      if (sinceMs != null && Date.parse(e.at) < sinceMs) return;
      map[e.key] = true;
    });
    return map;
  }

  /** wrongKeysSince() で選んだ鍵の問題だけに絞る（正解し直した問題も含めて、前に間違えた問題を出すとき） */
  function filterWrongKeys(sets, wrongKeys) {
    return selectQuestions(sets, function (set, q) { return !!wrongKeys[questionKey(set.id, q.id)]; });
  }

  /**
   * 「いつ間違えたか」の選択から、絞り込みの下限の時刻（ミリ秒）を決める。null なら時期では絞らない。
   * choice: { type: 'all' }（いつでも）／ { type: 'within', days }（いまから days×24 時間以内）／
   *         { type: 'since', date: 'YYYY-MM-DD' }（その日の 0 時（端末の時刻）以降）。
   * 日付が空か不正なら null（絞らない）。
   */
  function wrongSinceMs(choice, nowMs) {
    if (!choice) return null;
    if (choice.type === 'within') {
      return choice.days > 0 ? nowMs - choice.days * 24 * 3600 * 1000 : null;
    }
    if (choice.type === 'since') {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(choice.date || '');
      if (!m) return null;
      var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      // 2月30日のような日付は、繰り上がるので不正として扱う
      if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
      return d.getTime();
    }
    return null;
  }

  /**
   * まだ1回も解いていない問題だけに絞る（記録が無いか、回答が0件）。
   * 問題集の記録を消した（消去の印）あとは、その問題集の問題もまだ解いていないものとして数える。
   */
  function filterUnseen(sets, summary) {
    return selectQuestions(sets, function (set, q) {
      var st = summary[questionKey(set.id, q.id)];
      return !st || !(st.attempts > 0);
    });
  }

  /* ===================== 今日の一問 ===================== */

  /** 端末のローカルの日の鍵 'YYYY-MM-DD'（analysis.js の dayKeyOf と同じ形） */
  function localDayKey(d) {
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** 文字列 → 0 以上の整数（FNV-1a）。日付から「ほぼ別の問題」を決める、乱数を使わない決まった値 */
  function hashString(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** 鍵の一覧から、seed で決まる1つを選ぶ。順は鍵の辞書順に固定する（問題集の並びに左右されない）。空なら null */
  function pickBySeed(keys, seed) {
    if (keys.length === 0) return null;
    var sorted = keys.slice().sort();
    return sorted[hashString(seed) % sorted.length];
  }

  /**
   * 今日の一問の選び方（優先順）。summary は summarizeLog() の返り値、todayKey は今日の日の鍵。
   *   1. 前に間違えた問題（最後の回答が不正解）のうち、最後に回答した日が今日より前のもの
   *   2. まだ一度も解いていない問題
   *   3. 全問題
   * exclude（鍵 → true）の問題は、どれからも外す。候補が0なら null。
   */
  function pickDaily(sets, summary, todayKey, seed, exclude) {
    var wrong = [];
    var unseen = [];
    var all = [];
    sets.forEach(function (set) {
      set.questions.forEach(function (q) {
        var key = questionKey(set.id, q.id);
        if (exclude && exclude[key]) return;
        all.push(key);
        var st = summary[key];
        if (!st || !(st.attempts > 0)) {
          unseen.push(key);
        } else if (st.last === 'wrong' && localDayKey(new Date(st.lastAt)) < todayKey) {
          wrong.push(key);
        }
      });
    });
    var pool = wrong.length ? wrong : unseen.length ? unseen : all;
    return pickBySeed(pool, seed);
  }

  /** 保存された「今日の一問の対象から外した問題集の id」を、文字列の配列に正す（壊れた値は空にする） */
  function parseExcludedSets(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.forEach(function (v) { if (typeof v === 'string' && out.indexOf(v) < 0) out.push(v); });
    return out;
  }

  /** 外した id の一覧に、問題集 id を入れる（included: false）か外す（true）。新しい配列を返す */
  function setExcluded(excluded, setId, included) {
    var rest = parseExcludedSets(excluded).filter(function (id) { return id !== setId; });
    return included ? rest : rest.concat([setId]);
  }

  /** 外した問題集を除いた問題集（今日の一問の対象）。一覧に無い id は無視する。引数は書き換えない */
  function dailySets(sets, excluded) {
    var ex = parseExcludedSets(excluded);
    return sets.filter(function (set) { return ex.indexOf(set.id) < 0; });
  }

  /** ログのうち、today（日の鍵）より前の回答だけにする。消去の印は時刻によらず残す（問題集の消去を反映するため） */
  function logBefore(log, todayKey) {
    return log.filter(function (e) {
      return e.kind === 'clear' || localDayKey(new Date(e.at)) < todayKey;
    });
  }

  /**
   * 今日の一問の鍵。日付と「今日より前の記録」だけで決まるので、同じ日は今日いくつ解いても変わらない。
   * 問題が1つも無ければ null。
   */
  function dailyQuestion(sets, log, now) {
    var today = localDayKey(now);
    var summary = summarizeLog(logBefore(log, today));
    return pickDaily(sets, summary, today, 'daily:' + today, null);
  }

  /**
   * 「もう1問」の鍵。今日の一問の問題と、今日すでに解いた問題を除き、同じ優先順で選ぶ。
   * 日付に今日の回答数を混ぜるので、解くたびに別の問題になる。候補が0なら null。
   */
  function extraQuestion(sets, log, now) {
    var today = localDayKey(now);
    var summary = summarizeLog(log);
    var exclude = {};
    var daily = dailyQuestion(sets, log, now);
    if (daily) exclude[daily] = true;
    var count = 0;
    effectiveLog(log).forEach(function (e) {
      if (localDayKey(new Date(e.at)) === today) {
        exclude[e.key] = true;
        count += 1;
      }
    });
    return pickDaily(sets, summary, today, 'extra:' + today + ':' + count, exclude);
  }

  /** 問題集の問題数の合計 */
  function countQuestions(sets) {
    return sets.reduce(function (n, set) { return n + set.questions.length; }, 0);
  }

  /* ===================== 選択肢と正誤 ===================== */

  /**
   * 表示順を作る。返り値は「表示位置 → 元の添字」の配列（0 始まり）。
   * fixedOrder の問題は並べ替えない（選択肢が画像の中の番号を指す問題など）。
   *
   * prevPos は、前回この問題を表示したときの代表の正解（correctIndices の先頭）の表示位置。
   * 渡されたら、代表の正解を**それ以外の位置**に置く。完全な無作為だと 1/選択肢数 の確率で
   * 前回と同じ位置に正解が来て、番号で覚えてしまうため。
   * 作り方: 代表の正解の位置を prevPos 以外から無作為に選び、残りの選択肢を残りの位置に
   * 無作為に並べる。prevPos が無い（範囲外を含む）ときは今までどおり全体を無作為に並べる。
   */
  function choiceOrder(question, rand, prevPos) {
    var n = question.choices.length;
    var identity = question.choices.map(function (_, i) { return i; });
    if (question.fixedOrder) return identity;
    if (!isInt(prevPos) || prevPos < 0 || prevPos >= n || n < 2) return shuffle(identity, rand);

    var main = correctIndices(question)[0];
    var free = identity.filter(function (i) { return i !== prevPos; });   // 正解を置ける位置
    var pos = free[Math.floor(rand() * free.length)];
    var rest = shuffle(identity.filter(function (i) { return i !== main; }), rand);
    var order = [];
    for (var d = 0, k = 0; d < n; d++) order.push(d === pos ? main : rest[k++]);
    return order;
  }

  /** 表示順の中で代表の正解が置かれた位置（次回の choiceOrder に渡す値） */
  function correctPosition(question, order) {
    return order.indexOf(correctIndices(question)[0]);
  }

  /** 正解の元の添字（0 始まり）。answers があればそのどれでも正解 */
  function correctIndices(question) {
    var list = Array.isArray(question.answers) ? question.answers : [question.answer];
    return list.map(function (n) { return n - 1; });
  }

  function isCorrectOriginal(question, originalIndex) {
    return correctIndices(question).indexOf(originalIndex) >= 0;
  }

  /** 表示位置で選んだものを元の添字に戻して判定する */
  function judge(question, order, displayIndex) {
    var original = order[displayIndex];
    return { original: original, correct: isCorrectOriginal(question, original) };
  }

  /**
   * セッションの1問の回答（{ correct, lucky }）を正解として数えるか。まぐれにした正解は不正解として数える
   */
  function answerCorrect(a) {
    return !!a && !!a.correct && !a.lucky;
  }

  /* ===================== 採点・表示用の値 ===================== */

  /**
   * results: [{ question, correct }]。points の無い問題は1点として数える。
   * hasPoints は points の付いた問題が1問でもあるか（得点を画面に出すかどうか）。
   */
  function score(results) {
    var s = { correct: 0, total: results.length, points: 0, maxPoints: 0, hasPoints: false };
    results.forEach(function (r) {
      var p = r.question.points !== undefined ? r.question.points : 1;
      if (r.question.points !== undefined) s.hasPoints = true;
      s.maxPoints += p;
      if (r.correct) { s.correct += 1; s.points += p; }
    });
    return s;
  }

  /**
   * 解き終わった回の要約。結果の画面と、投稿する画像・文章が同じ数字を使う。
   * finished: { mode, order, answers: { key: { picked, correct, lucky } }, 模擬試験は practice, inTime, elapsedSec, limitSec, auto }。
   * index: { key: { set, question } }。
   * 返り値の correct・points・marks は、判定に使うほうの結果（模擬試験の練習モードは、制限時間内に選んでいた答え）。
   * all は時間外の答えも含めた結果。marks は出題順の 'ok' | 'ng' | 'blank'。まぐれは不正解に数える。
   */
  function resultSummary(finished, index) {
    var isMock = finished.mode === 'mock';
    var titles = [];
    var seen = {};
    var allMarks = [], timedMarks = [], allRows = [], timedRows = [];
    var lucky = 0;
    finished.order.forEach(function (key) {
      var entry = index[key];
      var q = entry.question;
      var a = finished.answers[key];
      if (!seen['$' + entry.set.id]) { seen['$' + entry.set.id] = true; titles.push(entry.set.title); }
      if (a && a.lucky) lucky += 1;
      var ok = answerCorrect(a);
      allRows.push({ question: q, correct: ok });
      allMarks.push(ok ? 'ok' : (!a || a.picked === null ? 'blank' : 'ng'));
      if (isMock) {
        var picked = finished.inTime ? finished.inTime[key] : a.picked;
        var has = picked !== null && picked !== undefined;
        var within = has && isCorrectOriginal(q, picked);
        timedRows.push({ question: q, correct: within });
        timedMarks.push(within ? 'ok' : (has ? 'ng' : 'blank'));
      }
    });
    var all = score(allRows);
    var timed = isMock ? score(timedRows) : all;
    var main = isMock && finished.practice ? timed : all;
    var marks = isMock && finished.practice ? timedMarks : allMarks;
    return {
      title: titles.length === 1 ? titles[0] : titles.length + '個の問題集',
      correct: main.correct,
      total: main.total,
      rate: main.total ? Math.round(main.correct / main.total * 100) : 0,
      hasPoints: main.hasPoints,
      points: main.points,
      maxPoints: main.maxPoints,
      lucky: lucky,
      blank: marks.filter(function (m) { return m === 'blank'; }).length,
      marks: marks,
      mock: !isMock ? null : {
        practice: !!finished.practice,
        elapsedSec: finished.elapsedSec,
        limitSec: finished.limitSec,
        auto: !!finished.auto,
        over: !!finished.practice && finished.elapsedSec > finished.limitSec,
        all: { correct: all.correct, points: all.points },
        within: timed,
        pass: passResult(timed),   // 合格ラインは、制限時間内の得点で判定する
      },
    };
  }

  /** 「第11回 問5」の形。no が無ければ問題集の中の位置（1 始まり）を使う */
  function questionLabel(set, question, index) {
    var no = question.no !== undefined ? question.no : index + 1;
    return set.title + ' 問' + no;
  }

  /** 丸付き数字（①〜⑳）。それより大きい番号は (21) の形 */
  function circled(n) {
    return n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : '(' + n + ')';
  }

  /**
   * 解説で分からない問題を AI に質問するためにコピーする文章。
   * 選択肢は元の番号順にする（解説が ①② で書かれていても番号が合う）。画像は含められないので、あることだけを書く。
   * picked は自分が選んだ選択肢の元の添字（0 始まり）。見返しなどで回答が無いときは null。
   */
  function askText(set, question, index, picked) {
    var correct = correctIndices(question);
    var lines = [
      '次の問題について、解説を読んでもよく分かりません。分かりやすく説明してください。',
      '',
      '【問題】' + questionLabel(set, question, index),
      question.question,
    ];
    if (question.image) {
      lines.push('（この問題には図がありますが、ここには含まれていません' +
        (question.imageAlt ? '。図の説明: ' + question.imageAlt : '') + '）');
    }
    lines.push('', '【選択肢】');
    question.choices.forEach(function (choice, i) { lines.push(circled(i + 1) + ' ' + choice); });
    lines.push('', '【正解】' + correct.map(function (i) { return circled(i + 1); }).join('・') +
      (correct.length > 1 ? '（どれを選んでも正解）' : ''));
    if (picked !== null && picked !== undefined) {
      lines.push('【私の回答】' + circled(picked + 1) + (isCorrectOriginal(question, picked) ? '（正解）' : '（不正解）'));
    }
    if (question.explanation) lines.push('', '【解説】', question.explanation);
    if (question.supplement) lines.push('', '【補足】', question.supplement);
    if (lines.join('\n').indexOf('$') >= 0) lines.push('', '（$ で囲まれた部分は TeX の数式です）');
    lines.push('', '【分からないところ】', '');
    return lines.join('\n');
  }

  /** 問題文の冒頭（改行は空白にし、長ければ … で切る） */
  function excerpt(text, max) {
    var s = String(text).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  /* ===================== 学習の記録（回答のログ） =====================
   * 記録は「1回答えるごとに1件」のログ { id, key, at, ok } を積み上げる形。
   *   id  : 一意なID（端末ID＋時刻＋連番。2台で衝突しない）
   *   key : 「問題集id::問題id」
   *   at  : 答えた日時（ISO 文字列）
   *   ok  : 正解なら true
   * 回数や正答率はすべてログから計算する（summarizeLog）。ログを id で和集合にすれば、
   * 2台で解いた記録が合算され、同じファイルを何度読み込んでも増えない。
   *
   * 以前は問題ごとの集計 { attempts, corrects, last, lastAt } だけを持っていた。
   * これは migrateStats() でログに変換する（旧形式のファイルの読み込みにも使う）。
   *
   * 問題集の記録を消すときは、ログから消すのではなく「消去の印」{ id, kind: 'clear', setId, at } を足す
   * （墓標）。ログを消すだけだと、もう一方の端末のファイルを読み込んだときに和集合で戻ってしまうため。
   * 集計では、その問題集の回答のうち最新の印の at 以前のものを数えない（effectiveLog）。
   * kind の無い要素は回答として扱う。
   *
   * たまたま当たった回答には「まぐれの印」{ id, kind: 'lucky', ref: 回答の id, on, at } を足す。
   * 回答の ok を書き換えないのは、和集合が id で重複を捨てるため（書き換えはもう一方の端末に伝わらない）。
   * 同じ ref の印のうち最新（at が同じなら id の大きい方）の on を採り、on なら集計では不正解として数える。
   * 取り消すときは on: false の印を足す。
   */

  var HISTORY_FORMAT = 'yontaku-drill-history/2';
  var HISTORY_FORMAT_V1 = 'yontaku-drill-history/1';
  var HISTORY_FILE_NAME = 'quiz-drill-記録.json';   // 保存のたびに置き換えやすいよう固定
  var WEAK_THRESHOLDS = [0.5, 0.7, 0.8];
  var DEFAULT_WEAK_THRESHOLD = 0.7;
  var WEAK_LIST_MAX = 30;

  function isCount(v) {
    return isInt(v) && v >= 0;
  }

  function isDateString(v) {
    return typeof v === 'string' && !isNaN(Date.parse(v));
  }

  /** ログ1件から、アプリが使う項目だけを取り出す */
  function coreEntry(e) {
    if (e.kind === 'clear') return { id: e.id, kind: 'clear', setId: e.setId, at: e.at };
    if (e.kind === 'lucky') return { id: e.id, kind: 'lucky', ref: e.ref, on: e.on, at: e.at };
    return { id: e.id, key: e.key, at: e.at, ok: e.ok };
  }

  function isClear(e) {
    return e.kind === 'clear';
  }

  /** 印の前後: at が新しい方、同じなら id の大きい方を後とみなす */
  function isLater(a, b) {
    var ma = Date.parse(a.at), mb = Date.parse(b.at);
    return ma > mb || (ma === mb && a.id > b.id);
  }

  /** 回答の id → いまその回答がまぐれとされているか（同じ ref の最新の印の on） */
  function luckyRefs(log) {
    var latest = {};
    log.forEach(function (e) {
      if (e.kind !== 'lucky') return;
      if (!latest[e.ref] || isLater(e, latest[e.ref])) latest[e.ref] = e;
    });
    var out = {};
    Object.keys(latest).forEach(function (ref) { if (latest[ref].on) out[ref] = true; });
    return out;
  }

  function inSet(key, setId) {
    return key.indexOf(setId + '::') === 0;
  }

  /**
   * 集計に使う回答だけを返す。印の要素（消去・まぐれ）そのものと、消去の印のある問題集の回答のうち
   * 最新の消去の印の at 以前のものを除く。印より後の回答はふつうに数える。
   * まぐれとされた正解は { ...回答, ok: false, lucky: true } の写しにして返す（元のログは書き換えない）。
   * 不正解の回答に付いたまぐれの印は何もしない。消去の印で除かれた回答に付いた印も何もしない。
   */
  function effectiveLog(log) {
    var clearedAt = {};   // 問題集id → 最新の印の時刻（ミリ秒）
    log.forEach(function (e) {
      if (!isClear(e)) return;
      var ms = Date.parse(e.at);
      if (clearedAt[e.setId] === undefined || ms > clearedAt[e.setId]) clearedAt[e.setId] = ms;
    });
    var ids = Object.keys(clearedAt);
    var lucky = luckyRefs(log);
    return log.filter(function (e) {
      if (e.kind !== undefined) return false;
      for (var i = 0; i < ids.length; i++) {
        if (inSet(e.key, ids[i]) && Date.parse(e.at) <= clearedAt[ids[i]]) return false;
      }
      return true;
    }).map(function (e) {
      return e.ok && lucky[e.id] ? Object.assign({}, e, { ok: false, lucky: true }) : e;
    });
  }

  /** 問題集の記録を消したら数えなくなる回答の件数（今数えている分） */
  function countSetAnswers(log, setId) {
    return effectiveLog(log).filter(function (e) { return inSet(e.key, setId); }).length;
  }

  /** 前回の正解の位置から、その問題集の分を除いた写し */
  function removeSetPositions(positions, setId) {
    var out = {};
    Object.keys(positions).forEach(function (k) {
      if (!inSet(k, setId)) out[k] = positions[k];
    });
    return out;
  }

  /**
   * ログを問題ごとに集計する。返り値は 鍵 → { attempts, corrects, wrongs, lucky, rate, last, lastAt, lastLucky }。
   * rate は 0〜1。last は最後に解いたときの結果（'correct' | 'wrong'）。
   * まぐれとされた回答は不正解として数える（wrongs に入り、corrects には入らない）。lucky はその件数、
   * lastLucky は最後の回答がまぐれか。
   * 同じ日時のログが並んだら id の大きい方を「後」とみなす（読み込んだ順に左右されないように）。
   * 消去の印は反映する（effectiveLog）。
   */
  function summarizeLog(log) {
    var map = {};
    var lastMs = {};
    var lastId = {};
    effectiveLog(log).forEach(function (e) {
      var s = map[e.key];
      if (!s) {
        s = map[e.key] = { attempts: 0, corrects: 0, wrongs: 0, lucky: 0, rate: 0, last: null, lastAt: null, lastLucky: false };
      }
      s.attempts += 1;
      if (e.ok) s.corrects += 1; else s.wrongs += 1;
      if (e.lucky) s.lucky += 1;
      var ms = Date.parse(e.at);
      if (s.lastAt === null || ms > lastMs[e.key] || (ms === lastMs[e.key] && e.id > lastId[e.key])) {
        s.last = e.ok ? 'correct' : 'wrong';
        s.lastAt = e.at;
        s.lastLucky = !!e.lucky;
        lastMs[e.key] = ms;
        lastId[e.key] = e.id;
      }
    });
    Object.keys(map).forEach(function (k) { map[k].rate = map[k].corrects / map[k].attempts; });
    return map;
  }

  /**
   * 以前の集計 { 鍵: { attempts, corrects, last, lastAt } } をログに変換する。
   * 各問題について corrects 件の正解と attempts−corrects 件の不正解を作り、日時は lastAt から
   * 1秒ずつさかのぼらせる。最後の1件が last になるように置き、それより前は不正解を先に並べる。
   * id は集計の値だけから決まる形（mig:鍵:attempts:corrects:lastAt:連番）。2台が同じ集計を
   * 持っていれば同じ id になり、和集合で二重にならない。
   * last と回数が食い違う（last が正解なのに corrects が0など）ときは回数を優先する。
   */
  function migrateStats(stats) {
    var out = [];
    Object.keys(stats).forEach(function (key) {
      var r = stats[key];
      var n = r.attempts;
      var c = r.corrects;
      if (!(n > 0)) return;
      var lastOk = r.last === 'correct';
      if (lastOk && c === 0) lastOk = false;
      if (!lastOk && c === n) lastOk = true;
      var olderCorrects = c - (lastOk ? 1 : 0);
      var flags = [];
      for (var i = 0; i < n - 1; i++) flags.push(i >= (n - 1) - olderCorrects);   // 前が不正解・後ろが正解
      flags.push(lastOk);
      var base = Date.parse(r.lastAt);
      flags.forEach(function (ok, i) {
        out.push({
          id: 'mig:' + key + ':' + n + ':' + c + ':' + r.lastAt + ':' + i,
          key: key,
          at: new Date(base - (n - 1 - i) * 1000).toISOString(),
          ok: ok,
        });
      });
    });
    return out;
  }

  /** ログの和集合（id で1件にまとめる）。返り値 { log, added }。引数は書き換えない */
  function unionLog(current, incoming) {
    var seen = {};
    current.forEach(function (e) { seen[e.id] = true; });
    var added = [];
    incoming.forEach(function (e) {
      if (seen[e.id]) return;
      seen[e.id] = true;
      added.push(coreEntry(e));
    });
    return { log: current.concat(added), added: added };
  }

  /** 前回の正解の位置: 今の端末に無い鍵だけ足す（ある鍵は今の端末を残す） */
  function mergePositions(current, incoming) {
    var out = Object.assign({}, current);
    Object.keys(incoming || {}).forEach(function (k) {
      if (out[k] === undefined) out[k] = incoming[k];
    });
    return out;
  }

  /**
   * 書き出す中身を作る。now は Date。問題文などの中身は入れない。
   * summary は分析用（読み込むときは無視する）。問題集が読み込まれている記録にだけ、
   * 問題集の表示名・問番号・分類・タグを添える。問番号は no が無ければ問題集の中の位置（1 始まり）。
   */
  function buildHistoryExport(log, positions, sets, now) {
    var index = indexSets(sets);
    var sum = summarizeLog(log);
    var summary = {};
    Object.keys(sum).forEach(function (key) {
      var rec = Object.assign({}, sum[key]);
      var e = index[key];
      if (e) {
        rec.setTitle = e.set.title;
        rec.no = e.question.no !== undefined ? e.question.no : e.index + 1;
        if (e.question.category !== undefined) rec.category = e.question.category;
        if (e.question.tags !== undefined) rec.tags = e.question.tags.slice();
      }
      summary[key] = rec;
    });
    return {
      format: HISTORY_FORMAT,
      exportedAt: now.toISOString(),
      log: log.map(coreEntry),
      positions: Object.assign({}, positions),
      summary: summary,
    };
  }

  function validateV1(h, errors) {
    if (!h || typeof h !== 'object' || Array.isArray(h)) {
      errors.push('history がオブジェクトではありません');
      return;
    }
    Object.keys(h).forEach(function (key) {
      var r = h[key];
      var where = '記録「' + key + '」: ';
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        errors.push(where + 'オブジェクトではありません');
        return;
      }
      if (!isCount(r.attempts)) errors.push(where + 'attempts は0以上の整数で書いてください');
      if (!isCount(r.corrects)) errors.push(where + 'corrects は0以上の整数で書いてください');
      else if (isCount(r.attempts) && r.corrects > r.attempts) errors.push(where + 'corrects が attempts より多くなっています');
      if (r.last !== 'correct' && r.last !== 'wrong') errors.push(where + 'last は "correct" か "wrong" で書いてください');
      if (!isDateString(r.lastAt)) errors.push(where + 'lastAt が日時ではありません');
    });
  }

  function validateV2(log, errors) {
    if (!Array.isArray(log)) {
      errors.push('log が配列ではありません');
      return;
    }
    log.forEach(function (e, i) {
      var where = (i + 1) + '件目の記録' + (e && isNonEmptyString(e.id) ? '（id: ' + e.id + '）' : '') + ': ';
      if (!e || typeof e !== 'object' || Array.isArray(e)) {
        errors.push(where + 'オブジェクトではありません');
        return;
      }
      if (!isNonEmptyString(e.id)) errors.push(where + 'id がありません');
      if (!isDateString(e.at)) errors.push(where + 'at が日時ではありません');
      if (e.kind === 'clear') {
        if (!isNonEmptyString(e.setId)) errors.push(where + '消去の印に setId がありません');
      } else if (e.kind === 'lucky') {
        if (!isNonEmptyString(e.ref)) errors.push(where + 'まぐれの印に ref（回答の id）がありません');
        if (typeof e.on !== 'boolean') errors.push(where + 'まぐれの印の on は true か false で書いてください');
      } else if (e.kind !== undefined) {
        errors.push(where + 'kind は "clear"・"lucky" か、書かない（回答）かのどれかです');
      } else {
        if (!isNonEmptyString(e.key)) errors.push(where + 'key がありません');
        if (typeof e.ok !== 'boolean') errors.push(where + 'ok は true か false で書いてください');
      }
    });
  }

  /** 記録のファイルを検証する（新旧どちらの形式も）。返り値 { ok, errors } */
  function validateHistory(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['学習の記録のファイルではありません'] };
    }
    var errors = [];
    if (data.format === HISTORY_FORMAT) validateV2(data.log, errors);
    else if (data.format === HISTORY_FORMAT_V1) validateV1(data.history, errors);
    else {
      return { ok: false, errors: ['format が "' + HISTORY_FORMAT + '" ではありません（' + JSON.stringify(data.format) + '）'] };
    }
    if (data.positions !== undefined) {
      var p = data.positions;
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push('positions がオブジェクトではありません');
      } else {
        Object.keys(p).forEach(function (key) {
          if (!isCount(p[key])) errors.push('positions「' + key + '」: 0以上の整数で書いてください');
        });
      }
    }
    return { ok: errors.length === 0, errors: errors };
  }

  /** 検証済みのファイルからログを取り出す。旧形式は migrateStats() で変換する */
  function historyToLog(data) {
    return data.format === HISTORY_FORMAT_V1 ? migrateStats(data.history) : data.log.map(coreEntry);
  }

  /** 記録の概要: 解いた問題の数・最後に不正解だった問題の数・回答の総数（読み込んでいない問題集の分も含む） */
  function historySummary(summary) {
    var keys = Object.keys(summary);
    return {
      answered: keys.length,
      wrong: keys.filter(function (k) { return summary[k].last === 'wrong'; }).length,
      answers: keys.reduce(function (n, k) { return n + summary[k].attempts; }, 0),
    };
  }

  /**
   * 最後に解いた日時を、この端末で解いたものとほかの端末から取り込んだものに分けて返す（ISO 文字列。無ければ null）。
   * 端末は回答の id の先頭（端末ID）で分かる。目印や消去の印（kind あり）は数えない。
   */
  function latestAnswers(log, deviceId) {
    var res = { own: null, other: null };
    (log || []).forEach(function (e) {
      if (!e || e.kind || typeof e.at !== 'string' || typeof e.id !== 'string') return;
      var field = e.id.split(':')[0] === deviceId ? 'own' : 'other';
      if (res[field] === null || e.at > res[field]) res[field] = e.at;
    });
    return res;
  }

  /* ===================== 苦手な問題 ===================== */

  /** 苦手: 1回以上解いていて、正答率がしきい値未満か、最後に不正解 */
  function isWeak(s, threshold) {
    return !!s && s.attempts > 0 && (s.rate < threshold || s.last === 'wrong');
  }

  function filterWeak(sets, summary, threshold) {
    return selectQuestions(sets, function (set, q) {
      return isWeak(summary[questionKey(set.id, q.id)], threshold);
    });
  }

  /**
   * 最後の回答が正解で、その日時から hours 時間が経っていない問題を外す（間隔をあけて復習するため）。
   * 最後が不正解の問題は残す（すぐ解き直せるように）。hours が 0 以下なら何も外さない。
   */
  function filterRecentCorrect(sets, summary, hours, nowMs) {
    if (!(hours > 0)) return sets;
    return selectQuestions(sets, function (set, q) {
      var s = summary[questionKey(set.id, q.id)];
      if (!s || s.last !== 'correct' || !s.lastAt) return true;
      return nowMs - Date.parse(s.lastAt) >= hours * 3600 * 1000;
    });
  }

  /** 苦手の並べ方: 正答率の低い順、同じなら不正解の回数が多い順 */
  function compareWeak(a, b) {
    return a.rate - b.rate || b.wrongs - a.wrongs;
  }

  /**
   * 苦手な問題の出題順。sets は filterWeak() などで絞ったもの。
   * 正答率・不正解の回数が同じ問題どうしは無作為な順にする（先に混ぜてから安定ソートする）。
   */
  function weakOrder(sets, summary, count, rand) {
    var keys = [];
    sets.forEach(function (set) { keys = keys.concat(sequentialOrder(set)); });
    var sorted = shuffle(keys, rand).sort(function (a, b) { return compareWeak(summary[a], summary[b]); });
    return count == null ? sorted : sorted.slice(0, count);
  }

  function emptyGroup() {
    return { questions: 0, answered: 0, answers: 0, corrects: 0, rate: null, weak: 0, lucky: 0 };
  }

  function addToGroup(g, s, threshold) {
    g.questions += 1;
    if (!s) return;
    g.answered += 1;
    g.answers += s.attempts;
    g.corrects += s.corrects;
    if (isWeak(s, threshold)) g.weak += 1;
    if (s.lastLucky) g.lucky += 1;
  }

  function finishGroup(g) {
    g.rate = g.answers > 0 ? g.corrects / g.answers : null;
    return g;
  }

  /**
   * 成績の画面の中身。読み込んでいる問題集の問題だけを数える。
   * 返り値 {
   *   total: 集計, bySet: [{ id, title, ...集計 }], byCategory: [{ category, ...集計 }],
   *   weakList: [{ key, attempts, corrects, wrongs, rate }]（苦手を正答率の低い順に最大30件）
   * }。集計は { questions, answered, answers, corrects, rate（回答が無ければ null）, weak,
   * lucky（最後の回答がまぐれの問題の数） }。
   * 分類の無い問題は category: null にまとめる。分類の並びは最初に出てきた順。
   */
  function statsReport(sets, summary, threshold) {
    var total = emptyGroup();
    var bySet = [];
    var cats = {};
    var catOrder = [];
    var weak = [];
    sets.forEach(function (set) {
      var g = Object.assign({ id: set.id, title: set.title }, emptyGroup());
      var idx = indexSets([set]);
      sequentialOrder(set).forEach(function (key) {
        var q = idx[key].question;
        var s = summary[key];
        var cat = q.category !== undefined ? q.category : null;
        var ck = cat === null ? '\u0000' : 'c:' + cat;
        if (!cats[ck]) { cats[ck] = Object.assign({ category: cat }, emptyGroup()); catOrder.push(ck); }
        addToGroup(total, s, threshold);
        addToGroup(g, s, threshold);
        addToGroup(cats[ck], s, threshold);
        if (isWeak(s, threshold)) {
          weak.push({ key: key, attempts: s.attempts, corrects: s.corrects, wrongs: s.wrongs, rate: s.rate });
        }
      });
      bySet.push(finishGroup(g));
    });
    // 同点は問題集の順・問番号の順のまま（Array.prototype.sort は安定）
    weak.sort(compareWeak);
    return {
      total: finishGroup(total),
      bySet: bySet,
      byCategory: catOrder.map(function (k) { return finishGroup(cats[k]); }),
      weakList: weak.slice(0, WEAK_LIST_MAX),
    };
  }

  return {
    FORMAT: FORMAT,
    HISTORY_FORMAT: HISTORY_FORMAT,
    HISTORY_FORMAT_V1: HISTORY_FORMAT_V1,
    HISTORY_FILE_NAME: HISTORY_FILE_NAME,
    WEAK_THRESHOLDS: WEAK_THRESHOLDS,
    DEFAULT_WEAK_THRESHOLD: DEFAULT_WEAK_THRESHOLD,
    summarizeLog: summarizeLog,
    effectiveLog: effectiveLog,
    countSetAnswers: countSetAnswers,
    removeSetPositions: removeSetPositions,
    migrateStats: migrateStats,
    unionLog: unionLog,
    mergePositions: mergePositions,
    buildHistoryExport: buildHistoryExport,
    validateHistory: validateHistory,
    historyToLog: historyToLog,
    historySummary: historySummary,
    latestAnswers: latestAnswers,
    isWeak: isWeak,
    filterWeak: filterWeak,
    filterRecentCorrect: filterRecentCorrect,
    weakOrder: weakOrder,
    statsReport: statsReport,
    validateFile: validateFile,
    MOCK_LIMIT_SEC: MOCK_LIMIT_SEC,
    remainingSeconds: remainingSeconds,
    overSeconds: overSeconds,
    formatClock: formatClock,
    mockStatus: mockStatus,
    passResult: passResult,
    TEXT_FORMAT: TEXT_FORMAT,
    validateTextFile: validateTextFile,
    countTextItems: countTextItems,
    mergeSets: mergeSets,
    questionKey: questionKey,
    indexSets: indexSets,
    shuffle: shuffle,
    sequentialOrder: sequentialOrder,
    randomOrder: randomOrder,
    allRandomOrder: allRandomOrder,
    collectTags: collectTags,
    matchesFilter: matchesFilter,
    filterSets: filterSets,
    filterWrong: filterWrong,
    wrongSinceMs: wrongSinceMs,
    wrongKeysSince: wrongKeysSince,
    filterWrongKeys: filterWrongKeys,
    filterUnseen: filterUnseen,
    countQuestions: countQuestions,
    localDayKey: localDayKey,
    hashString: hashString,
    pickDaily: pickDaily,
    parseExcludedSets: parseExcludedSets,
    setExcluded: setExcluded,
    dailySets: dailySets,
    dailyQuestion: dailyQuestion,
    extraQuestion: extraQuestion,
    choiceOrder: choiceOrder,
    correctPosition: correctPosition,
    correctIndices: correctIndices,
    isCorrectOriginal: isCorrectOriginal,
    judge: judge,
    answerCorrect: answerCorrect,
    score: score,
    questionLabel: questionLabel,
    circled: circled,
    askText: askText,
    resultSummary: resultSummary,
    excerpt: excerpt,
    searchQuestions: searchQuestions,
    neighborKey: neighborKey,
    splitMath: splitMath,
    wipeConfirmText: wipeConfirmText,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = QD_QUIZ;
