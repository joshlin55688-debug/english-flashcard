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

  // 2026-12-25：字庫有 5 筆是兩個字黏在一起，拆開後把原本的進度搬到新的 id。
  // congressman 不列：原卡片沒有它的中文，等於沒學過
  const SPLIT_IDS = {
    acknowledge_ment__adopt: ['acknowledge_ment_', 'adopt'],
    afterward_afterwards_allergic: ['afterward_afterwards', 'allergic'],
    congressman__consumption: ['consumption'],
    spokesman__stance: ['spokesman', 'stance'],
    sportsman_sportswoma_starvation: ['sportsman_sportswoman', 'starvation']
  };
  // 舊裝置、舊備份、雲端都可能還有舊 id，所以每次合併都做；重複做結果不變
  function migrateIds(state) {
    const s = state || {};
    const olds = Object.keys(SPLIT_IDS).filter((id) => s[id]);
    if (!olds.length) return s;
    const out = Object.assign({}, s);
    for (const old of olds) {
      const card = out[old];
      delete out[old];
      if (card.status === 'new' && !card.modifiedAt) continue;
      for (const id of SPLIT_IDS[old]) out[id] = Object.assign({}, out[id] ? pickCard(out[id], card) : card);
    }
    return out;
  }

  // 同一張卡兩份紀錄取哪一份：最後修改的優先，其次複習次數多的；
  // 都一樣時取比較早到期的（「加入今日複習」只動 due，不算一次複習）
  function pickCard(a, b) {
    // modifiedAt 涵蓋復原評分：lastReview 會倒退，但這仍是最新的修改
    const revA = a.modifiedAt || a.lastReview || 0;
    const revB = b.modifiedAt || b.lastReview || 0;
    if (revA !== revB) return revB > revA ? b : a;
    if ((a.reps || 0) !== (b.reps || 0)) return (b.reps || 0) > (a.reps || 0) ? b : a;
    return (b.due || 0) < (a.due || 0) ? b : a;
  }

  // 雲端存檔格式：整份進度壓成一個字串。原本每個字是一個 map，每個欄位都會被 Firestore 建索引，
  // 一個字約 20 筆，背到約 2000 字就會碰到每份文件 40000 筆的上限而無法同步
  const PACK_KEYS = ['stability', 'difficulty', 'due', 'reps', 'lapses', 'status', 'lastReview', 'modifiedAt', 'firstSeen'];
  const PACK_STATUS = ['new', 'learning', 'mastered'];
  const round4 = (x) => (typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x);
  function packState(state) {
    const cards = {};
    const other = {};
    const s = state || {};
    for (const id of Object.keys(s)) {
      const c = s[id];
      const simple = c && id !== '_streak' && PACK_STATUS.includes(c.status) && Object.keys(c).every((k) => PACK_KEYS.includes(k));
      if (!simple) { other[id] = c; continue; }  // 連續天數、舊版 SM-2 卡片等原樣保留
      const row = PACK_KEYS.map((k) => (c[k] === undefined ? null : c[k]));
      row[0] = round4(row[0]);
      row[1] = round4(row[1]);
      row[5] = PACK_STATUS.indexOf(c.status);
      while (row.length && row[row.length - 1] === null) row.pop();
      cards[id] = row;
    }
    return JSON.stringify({ v: 1, cards, other });
  }
  // 讀不懂就丟錯誤（同步會停下來提示），不可以當成空的，否則會把雲端蓋掉
  function unpackState(text) {
    const data = JSON.parse(text);
    if (!data || data.v !== 1 || !data.cards || !data.other) throw new Error('Unknown cloud format');
    const out = Object.assign({}, data.other);
    for (const id of Object.keys(data.cards)) {
      const card = {};
      data.cards[id].forEach((x, i) => { if (x !== null) card[PACK_KEYS[i]] = i === 5 ? PACK_STATUS[x] : x; });
      out[id] = card;
    }
    return out;
  }
  // 雲端文件 → 進度。舊版 App 寫的是 state（map），兩種都有就合併
  function readCloud(data) {
    const d = data || {};
    const packed = d.packed ? unpackState(d.packed) : {};
    return d.state ? mergeStates(packed, d.state) : packed;
  }

  // 雲端進度載入後，牌組裡還沒看到的牌若已在別台裝置複習過就拿掉；看過的和正在看的不動。
  // before：同步前每個 id 的 lastReview
  function pruneDeck(deck, idx, before, state) {
    return deck.filter((w, i) => i <= idx || ((state[w.id] || {}).lastReview || 0) === (before[w.id] || 0));
  }

  // 弱點：還沒熟悉，而且答錯過或難度偏高。變成「已熟悉」就離開，之後忘記了會再回來
  function isWeak(card) {
    return !!card && card.status === 'learning' && ((card.lapses || 0) > 0 || card.difficulty >= 6.5);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function mergeStates(local, remote) {
    const l = migrateIds(local);
    const r = migrateIds(remote);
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
          merged[key] = Object.assign({}, pickCard(cardL, cardR));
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
      // 測驗裡第一次遇到的字不算進每日新字額度（quiz 標記由 fsrs 寫入）
      if (card.firstSeen === today) { if (!card.quiz) counts.newCards++; }
      else if (card.lastReview && localDateStr(new Date(card.lastReview)) === today) counts.reviews++;
    }
    return counts;
  }

  // 最近 days 天（含今天）平均每天開始學幾個新字；複習次數不算
  function newPerDay(state, now, days) {
    const since = new Date(now);
    since.setDate(since.getDate() - (days - 1));
    const from = localDateStr(since);
    const to = localDateStr(new Date(now));
    let n = 0;
    for (const key of Object.keys(state || {})) {
      const c = key === '_streak' ? null : state[key];
      if (c && c.firstSeen && c.firstSeen >= from && c.firstSeen <= to) n++;
    }
    return n / days;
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

  function makeBackup(state, now, video) {
    return {
      app: 'flashlearn',
      exportedAt: now !== undefined ? now : Date.now(),
      state: state,
      video: video || []
    };
  }
  // 備份裡的影片收藏（舊備份沒有這一欄）。檔案可能被改過，內容照匯入的標準清理
  function parseBackupVideo(text) {
    const list = JSON.parse(text).video;
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const e of list) {
      if (!e || typeof e !== 'object' || typeof e.id !== 'string') continue;
      const x = { id: e.id, w: cleanText(e.w, 60), exs: cleanExs(e), seen: Math.max(1, num(e.seen)), first: num(e.first), last: num(e.last), at: num(e.at), removed: e.removed === true };
      if (e.ref === true) x.ref = true;
      else Object.assign(x, { zh: cleanText(e.zh, 40), ph: cleanText(e.ph, 60), pos: cleanText(e.pos, 20), topic: 'video' });
      if (x.w && (x.ref || x.zh)) out.push(x);
    }
    return mergeVideo([], out);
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
  // 一張卡上的各種寫法：「gymnasium/gym」→ 兩個；「accomplish(ment)」→ accomplish；「he (him, his)」→ he、him、his
  function wordForms(w) {
    const s = String(w);
    const inner = (/\(([^)]*,[^)]*)\)/.exec(s) || [])[1];
    return [...s.replace(/\s*\([^)]*\)/g, '').split('/'), ...(inner ? inner.split(',') : [])].map((x) => x.trim()).filter(Boolean);
  }
  // 朗讀用：不要把斜線和括號唸出來
  function spokenWord(w) {
    return String(w).replace(/\s*\([^)]*\)/g, '').replace(/\//g, ', ');
  }
  // 任何一種寫法的 id → 字庫的字；完全相同的 id 優先
  function wordIndex(words) {
    const list = words.filter((w) => w.topic !== 'video');
    const m = new Map(list.map((w) => [w.id, w]));
    for (const w of list) for (const f of wordForms(w.w)) if (!m.has(wordId(f))) m.set(wordId(f), w);
    return m;
  }
  // 字庫後來補上的字，如果之前從影片收藏建過卡片，就改成參照字庫那張，進度一起搬過去（重複做結果不變）
  function promoteVideo(video, state, words) {
    if (!video.some((e) => !e.ref)) return { video, state };
    const index = wordIndex(words);
    const s = Object.assign({}, state);
    let changed = false;
    const out = video.map((e) => {
      const word = e.ref ? null : index.get(wordId(e.w));
      if (!word) return e;
      changed = true;
      const old = s[e.id];
      if (old && (old.status !== 'new' || old.modifiedAt)) s[word.id] = Object.assign({}, s[word.id] ? pickCard(s[word.id], old) : old);
      return { id: word.id, ref: true, w: word.w, exs: e.exs, seen: e.seen, first: e.first, last: e.last, at: e.at, removed: e.removed };
    });
    return changed ? { video: mergeVideo([], out), state: s } : { video, state };
  }
  // 匯入計畫：學測字庫有的字（原形和字庫的字一樣）只記下參照；其他的建成新卡片（topic: video）
  function planImport(items, words, now) {
    const byId = wordIndex(words);
    const entries = [];
    for (const x of items) {
      const ceec = byId.get(wordId(x.w));
      const common = { exs: x.exs, seen: x.seen, first: x.first, last: x.last, at: x.at || now, removed: x.removed };
      if (ceec) entries.push(Object.assign({ id: ceec.id, ref: true, w: ceec.w }, common));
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
      if (!e || typeof e.id !== 'string' || !/^[a-z0-9_]+$/.test(e.id)) continue;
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
    migrateIds: migrateIds,
    packState: packState,
    unpackState: unpackState,
    readCloud: readCloud,
    pruneDeck: pruneDeck,
    isWeak: isWeak,
    escapeHtml: escapeHtml,
    compactForSync: compactForSync,
    fuzzInterval: fuzzInterval,
    dailyCounts: dailyCounts,
    newPerDay: newPerDay,
    wordForms: wordForms,
    spokenWord: spokenWord,
    promoteVideo: promoteVideo,
    parseBackupVideo: parseBackupVideo,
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
