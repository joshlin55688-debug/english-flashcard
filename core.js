(function (global) {
  'use strict';

  function localDateStr(date) {
    const d = date ? (date instanceof Date ? date : new Date(date)) : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function isDue(card, now) {
    if (!card || card.status === 'new') return false;
    const t = now !== undefined ? now : Date.now();
    return card.due <= t;
  }

  function quizRating(isCorrect) {
    return isCorrect ? 3 : 0;
  }

  function applyReview(streak, today) {
    const s = streak || {};
    const week = Object.assign({}, s.week);
    week[today] = (week[today] || 0) + 1;

    let count = 1;
    if (s.last) {
      if (s.last === today) {
        count = s.count || 1;
      } else {
        const [y1, m1, d1] = s.last.split('-').map(Number);
        const [y2, m2, d2] = today.split('-').map(Number);
        const diffDays = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
        if (diffDays === 1) {
          count = (s.count || 0) + 1;
        } else {
          count = 1;
        }
      }
    }

    return {
      last: today,
      count: count,
      week: week
    };
  }

  function mergeStates(local, remote) {
    const l = local || {};
    const r = remote || {};
    const merged = {};

    const keys = new Set([...Object.keys(l), ...Object.keys(r)]);

    for (const key of keys) {
      if (key === '_streak') {
        const ls = l._streak;
        const rs = r._streak;
        if (!ls && !rs) continue;
        if (!ls) {
          merged._streak = {
            last: rs.last || '',
            count: rs.count || 0,
            week: Object.assign({}, rs.week)
          };
          continue;
        }
        if (!rs) {
          merged._streak = {
            last: ls.last || '',
            count: ls.count || 0,
            week: Object.assign({}, ls.week)
          };
          continue;
        }

        let last = '';
        let count = 0;
        const lLast = ls.last || '';
        const rLast = rs.last || '';

        if (lLast > rLast) {
          last = lLast;
          count = ls.count || 0;
        } else if (rLast > lLast) {
          last = rLast;
          count = rs.count || 0;
        } else {
          last = lLast;
          count = Math.max(ls.count || 0, rs.count || 0);
        }

        const mergedWeek = {};
        const allDays = new Set([
          ...Object.keys(ls.week || {}),
          ...Object.keys(rs.week || {})
        ]);
        for (const day of allDays) {
          mergedWeek[day] = Math.max(
            (ls.week && ls.week[day]) || 0,
            (rs.week && rs.week[day]) || 0
          );
        }

        merged._streak = {
          last: last,
          count: count,
          week: mergedWeek
        };
      } else {
        const cardL = l[key];
        const cardR = r[key];
        if (cardL && !cardR) {
          merged[key] = Object.assign({}, cardL);
        } else if (!cardL && cardR) {
          merged[key] = Object.assign({}, cardR);
        } else if (cardL && cardR) {
          // modifiedAt 涵蓋復原評分：lastReview 會倒退，但這仍是最新的修改
          const revL = cardL.modifiedAt || cardL.lastReview || 0;
          const revR = cardR.modifiedAt || cardR.lastReview || 0;
          if (revR > revL) {
            merged[key] = Object.assign({}, cardR);
          } else if (revL > revR) {
            merged[key] = Object.assign({}, cardL);
          } else {
            const repsL = cardL.reps || 0;
            const repsR = cardR.reps || 0;
            if (repsR > repsL) {
              merged[key] = Object.assign({}, cardR);
            } else {
              merged[key] = Object.assign({}, cardL);
            }
          }
        }
      }
    }

    return merged;
  }

  // 與 Anki／py-fsrs 相同的 fuzz 區間，避免同時學的字集中在同一天到期
  const FUZZ_RANGES = [
    { start: 2.5, end: 7, factor: 0.15 },
    { start: 7, end: 20, factor: 0.1 },
    { start: 20, end: Infinity, factor: 0.05 }
  ];

  function fuzzInterval(days, rand) {
    if (days < 2.5) return days;
    let delta = 1;
    for (const r of FUZZ_RANGES) {
      delta += r.factor * Math.max(Math.min(days, r.end) - r.start, 0);
    }
    const max = Math.round(days + delta);
    const min = Math.min(Math.max(2, Math.round(days - delta)), max);
    const x = rand === undefined ? Math.random() : rand;
    return Math.floor(x * (max - min + 1)) + min;
  }

  // 由卡片狀態推算今日用量，因此多裝置與復原評分都不必另外記帳
  function dailyCounts(state, today) {
    const counts = { newCards: 0, reviews: 0 };
    const s = state || {};
    for (const key of Object.keys(s)) {
      if (key === '_streak') continue;
      const card = s[key];
      if (!card) continue;
      if (card.firstSeen === today) counts.newCards++;
      else if (card.lastReview && localDateStr(new Date(card.lastReview)) === today) counts.reviews++;
    }
    return counts;
  }

  // limit 為 0 代表不限
  function remaining(limit, used) {
    return limit === 0 ? Infinity : Math.max(0, limit - used);
  }

  function compactForSync(state) {
    const result = {};
    const s = state || {};
    for (const key of Object.keys(s)) {
      const val = s[key];
      if (key === '_streak') {
        result[key] = val;
      } else if (val && val.status === 'new' && (val.reps === 0 || !val.reps) && !val.modifiedAt) {
        continue;
      } else {
        result[key] = val;
      }
    }
    return result;
  }

  function makeBackup(state, now) {
    return {
      app: 'flashlearn',
      exportedAt: now !== undefined ? now : Date.now(),
      state: state
    };
  }

  function parseBackup(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('Invalid JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Invalid backup root');
    }
    if (data.app !== 'flashlearn') {
      throw new Error('Invalid app');
    }
    if (!data.state || typeof data.state !== 'object' || Array.isArray(data.state)) {
      throw new Error('Invalid state');
    }
    for (const key of Object.keys(data.state)) {
      const val = data.state[key];
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        throw new Error(`Invalid state value for ${key}`);
      }
    }
    return data.state;
  }

  // ---------- 影片收藏：從雙語字幕（擴充功能／雙語 YT 網頁版）帶過來的字 ----------
  // 網址 #import=<base64url(JSON {v:1, items:[{w, zh, lv, term, ex, exTr, src, at}]})>。
  // 網址誰都能做，內容一律當不可信：拿掉會破壞 HTML／屬性的字元、限制長度。
  function cleanText(s, max) {
    return String(s == null ? '' : s).replace(/[<>"`\\\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function wordId(w) {
    return String(w).toLowerCase().replace(/[^a-z0-9]/g, '_');
  }
  function videoId(w) {
    return 'v_' + String(w).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  }
  // 一筆收藏（雙語字幕那邊的格式）：{w, zh, lv, seen（在幾部影片遇到）, first, last, at（最後修改）, removed?,
  //   exs: [{vid, ex, exTr, src, at}]（最多 EX_MAX 部影片的例句，新的在前）}。舊格式（單一 ex/exTr/src）也收
  const EX_MAX = 3;
  const YT_SRC = /^https:\/\/(www\.)?youtube\.com\/watch\?v=[\w-]{11}(&t=\d+s)?$/;
  const num = (x) => (Number.isFinite(x) && x >= 0 ? x : 0);
  function cleanExs(x) {
    const list = Array.isArray(x.exs) ? x.exs : x.ex ? [{ vid: '', ex: x.ex, exTr: x.exTr, src: x.src, at: x.at }] : [];
    const out = [];
    for (const e of list.slice(0, 10)) {
      if (!e || typeof e !== 'object') continue;
      const src = cleanText(e.src, 300);
      const ex = cleanText(e.ex, 300);
      if (!ex) continue;
      out.push({ vid: cleanText(e.vid, 300), ex, exTr: cleanText(e.exTr, 300), src: YT_SRC.test(src) ? src : '', at: num(e.at) });
    }
    return out.slice(0, EX_MAX);
  }
  function cleanItems(data) {
    if (!data || data.v !== 1 || !Array.isArray(data.items)) return null;
    const out = [];
    const seen = new Set();
    for (const x of data.items.slice(0, 2000)) {
      if (!x || typeof x !== 'object') continue;
      const w = cleanText(x.w, 60);
      const zh = cleanText(x.zh, 40);
      if (!w || !zh || !/[a-z]/i.test(w) || seen.has(w.toLowerCase())) continue;
      seen.add(w.toLowerCase());
      const exs = cleanExs(x);
      const at = num(x.at);
      out.push({ w, zh, lv: num(x.lv), seen: Math.max(1, num(x.seen)), first: num(x.first) || at, last: num(x.last) || at, at, removed: x.removed === true, exs });
    }
    return out;
  }
  // 網址 #import=<base64url(JSON {v:1, items})>
  function decodeImport(hash) {
    const m = /(?:^|[#&])import=([A-Za-z0-9_-]+)/.exec(String(hash || ''));
    if (!m) return null;
    try {
      const bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return cleanItems(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (e) {
      return null;
    }
  }
  // 收件匣：localStorage 的 flVideoInbox（雙語 YT 網頁版直接寫、擴充功能在這個網頁上寫），內容一樣是 {v:1, items}
  function parseInbox(text) {
    try {
      return cleanItems(JSON.parse(text));
    } catch (e) {
      return null;
    }
  }
  // 匯入計畫：學測字庫有的字（原形和字庫的字一樣）只記下參照；其他的建成新卡片（topic: video）
  function planImport(items, words, now) {
    const byId = new Map(words.map((w) => [w.id, w]));
    const entries = [];
    for (const x of items) {
      const ceec = byId.get(wordId(x.w));
      const common = { exs: x.exs, seen: x.seen, first: x.first, last: x.last, at: x.at || now, removed: x.removed };
      if (ceec && ceec.topic !== 'video') entries.push(Object.assign({ id: ceec.id, ref: true, w: ceec.w }, common));
      else entries.push(Object.assign({ id: videoId(x.w), w: x.w, zh: x.zh, ph: '', pos: /\s/.test(x.w) ? '片語' : '', topic: 'video' }, common));
    }
    return entries;
  }
  // 同一個字兩份紀錄合併：欄位以比較新的（at 大）為準，例句取聯集（同一部影片只留一句，新的在前，最多 EX_MAX 句），
  // 次數取大、第一次取早、最近一次取晚。重複合併結果不變
  function mergeEntry(a, b) {
    if (!a) return b;
    if (!b) return a;
    const [older, newer] = (a.at || 0) > (b.at || 0) ? [b, a] : [a, b];
    const exs = [];
    const keyOf = (e) => e.vid || e.src || e.ex;
    for (const e of [...(newer.exs || []), ...(older.exs || [])].sort((x, y) => (y.at || 0) - (x.at || 0))) {
      if (!exs.some((x) => keyOf(x) === keyOf(e))) exs.push(e);
    }
    const out = Object.assign({}, older, newer, { exs: exs.slice(0, EX_MAX), seen: Math.max(older.seen || 0, newer.seen || 0) });
    const firsts = [older.first, newer.first].filter((x) => x > 0);
    out.first = firsts.length ? Math.min(...firsts) : 0;
    out.last = Math.max(older.last || 0, newer.last || 0);
    return out;
  }
  function mergeVideo(local, remote) {
    const m = new Map();
    for (const e of [...(Array.isArray(remote) ? remote : []), ...(Array.isArray(local) ? local : [])]) {
      if (!e || typeof e.id !== 'string') continue;
      m.set(e.id, mergeEntry(m.get(e.id), e));
    }
    return [...m.values()].sort((a, b) => (a.first || a.at || 0) - (b.first || b.at || 0));
  }

  const FlashCore = {
    cleanText: cleanText,
    wordId: wordId,
    videoId: videoId,
    decodeImport: decodeImport,
    parseInbox: parseInbox,
    planImport: planImport,
    mergeEntry: mergeEntry,
    mergeVideo: mergeVideo,
    localDateStr: localDateStr,
    isDue: isDue,
    quizRating: quizRating,
    applyReview: applyReview,
    mergeStates: mergeStates,
    compactForSync: compactForSync,
    fuzzInterval: fuzzInterval,
    dailyCounts: dailyCounts,
    remaining: remaining,
    makeBackup: makeBackup,
    parseBackup: parseBackup
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FlashCore;
  }
  if (typeof global !== 'undefined') {
    global.FlashCore = FlashCore;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
