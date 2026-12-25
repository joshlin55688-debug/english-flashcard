// Acceptance contract for core.js. Run: node --test tests/
process.env.TZ = 'Asia/Taipei';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');

const DAY = 86400000;
const card = (over = {}) => ({ stability: 1, difficulty: 5, due: 0, reps: 1, lapses: 0, status: 'learning', lastReview: 0, ...over });

test('localDateStr uses the local calendar day, not UTC', () => {
  assert.equal(core.localDateStr(new Date('2026-01-01T16:30:00Z')), '2026-01-02');
  assert.equal(core.localDateStr(new Date('2026-01-01T15:30:00Z')), '2026-01-01');
  assert.equal(core.localDateStr(new Date(2026, 0, 5)), '2026-01-05');
});

test('isDue excludes new cards and cards due in the future', () => {
  const now = 1000 * DAY;
  assert.equal(core.isDue(card({ status: 'new', reps: 0, due: 0 }), now), false);
  assert.equal(core.isDue(card({ due: now - 1 }), now), true);
  assert.equal(core.isDue(card({ due: now }), now), true);
  assert.equal(core.isDue(card({ due: now + 1 }), now), false);
});

test('quizRating never awards the Easy bonus', () => {
  assert.equal(core.quizRating(true), 3);
  assert.equal(core.quizRating(false), 0);
});

test('applyReview counts streak days by reviews and never mutates its input', () => {
  const start = { last: '2026-03-09', count: 4, week: { '2026-03-09': 7 } };
  const frozen = JSON.stringify(start);
  const next = core.applyReview(start, '2026-03-10');
  assert.deepEqual(next, { last: '2026-03-10', count: 5, week: { '2026-03-09': 7, '2026-03-10': 1 } });
  assert.equal(JSON.stringify(start), frozen);

  const same = core.applyReview(next, '2026-03-10');
  assert.equal(same.count, 5);
  assert.equal(same.week['2026-03-10'], 2);

  assert.equal(core.applyReview(same, '2026-03-20').count, 1);
  assert.equal(core.applyReview(undefined, '2026-03-20').count, 1);
  assert.equal(core.applyReview({ last: '2026-02-28', count: 2, week: {} }, '2026-03-01').count, 3);
  assert.equal(core.applyReview({ last: '2026-03-31', count: 2, week: {} }, '2026-04-01').count, 3);
});

test('mergeStates keeps the most recently reviewed card', () => {
  const older = card({ reps: 9, lastReview: 100 });
  const newer = card({ reps: 2, lastReview: 200 });
  assert.deepEqual(core.mergeStates({ a: older }, { a: newer }).a, newer);
  assert.deepEqual(core.mergeStates({ a: newer }, { a: older }).a, newer);
});

test('mergeStates breaks lastReview ties by reps and keeps cards from either side', () => {
  const low = card({ reps: 1, lastReview: 100 });
  const high = card({ reps: 3, lastReview: 100 });
  assert.deepEqual(core.mergeStates({ a: low }, { a: high }).a, high);
  assert.deepEqual(core.mergeStates({ a: high }, { a: low }).a, high);
  const merged = core.mergeStates({ a: low }, { b: high });
  assert.deepEqual(merged.a, low);
  assert.deepEqual(merged.b, high);
});

test('mergeStates merges streak week per day by max and takes the count of the latest day', () => {
  const local = { _streak: { last: '2026-03-10', count: 2, week: { '2026-03-09': 5, '2026-03-10': 1 } } };
  const remote = { _streak: { last: '2026-03-09', count: 8, week: { '2026-03-08': 3, '2026-03-09': 9 } } };
  assert.deepEqual(core.mergeStates(local, remote)._streak, {
    last: '2026-03-10',
    count: 2,
    week: { '2026-03-08': 3, '2026-03-09': 9, '2026-03-10': 1 },
  });
  const tie = core.mergeStates(
    { _streak: { last: '2026-03-10', count: 2, week: {} } },
    { _streak: { last: '2026-03-10', count: 6, week: {} } },
  );
  assert.equal(tie._streak.count, 6);
  assert.equal(core.mergeStates({ a: card() }, {})._streak, undefined);
});

test('mergeStates does not mutate its inputs', () => {
  const local = { a: card({ lastReview: 1 }), _streak: { last: 'x', count: 1, week: {} } };
  const remote = { a: card({ lastReview: 2 }), b: card() };
  const before = JSON.stringify([local, remote]);
  core.mergeStates(local, remote);
  assert.equal(JSON.stringify([local, remote]), before);
});

test('compactForSync drops only untouched cards', () => {
  const untouched = card({ status: 'new', reps: 0 });
  const learned = card({ reps: 2 });
  const streak = { last: 'x', count: 1, week: {} };
  assert.deepEqual(core.compactForSync({ a: untouched, b: learned, _streak: streak }), { b: learned, _streak: streak });
});

test('an undone rating survives merge and sync even though lastReview moved back', () => {
  const rated = card({ reps: 1, lastReview: 500, modifiedAt: 500 });
  const undone = card({ status: 'new', reps: 0, lastReview: 0, modifiedAt: 600 });
  assert.deepEqual(core.mergeStates({ a: undone }, { a: rated }).a, undone);
  assert.deepEqual(core.mergeStates({ a: rated }, { a: undone }).a, undone);
  assert.deepEqual(core.compactForSync({ a: undone }), { a: undone });
  const legacy = card({ reps: 4, lastReview: 700 });
  assert.deepEqual(core.mergeStates({ a: undone }, { a: legacy }).a, legacy);
});

test('fuzzInterval matches the Anki fuzz ranges', () => {
  assert.equal(core.fuzzInterval(1, 0.5), 1);
  assert.equal(core.fuzzInterval(2, 0.99), 2);
  assert.equal(core.fuzzInterval(3, 0), 2);
  assert.equal(core.fuzzInterval(3, 0.999), 4);
  assert.equal(core.fuzzInterval(30, 0), 27);
  assert.equal(core.fuzzInterval(30, 0.999), 33);
  assert.equal(core.fuzzInterval(100, 0), 93);
  assert.equal(core.fuzzInterval(100, 0.999), 107);
  for (let i = 0; i < 200; i++) {
    const v = core.fuzzInterval(10);
    assert.ok(Number.isInteger(v) && v >= 8 && v <= 12, `out of range: ${v}`);
  }
});

test('dailyCounts derives usage from card state', () => {
  const today = '2026-03-10';
  const noon = new Date(2026, 2, 10, 12).getTime();
  const yesterday = new Date(2026, 2, 9, 23).getTime();
  const state = {
    a: card({ firstSeen: today, lastReview: noon }),
    b: card({ firstSeen: '2026-03-01', lastReview: noon }),
    c: card({ lastReview: noon }),
    d: card({ firstSeen: '2026-03-01', lastReview: yesterday }),
    e: card({ status: 'new', reps: 0, lastReview: 0 }),
    _streak: { last: today, count: 1, week: {} },
  };
  assert.deepEqual(core.dailyCounts(state, today), { newCards: 1, reviews: 2 });
});

test('remaining treats 0 as unlimited and never goes negative', () => {
  assert.equal(core.remaining(20, 5), 15);
  assert.equal(core.remaining(20, 25), 0);
  assert.equal(core.remaining(0, 999), Infinity);
});

test('parseBackup accepts valid backups and rejects anything else', () => {
  const state = { a: card(), _streak: { last: 'x', count: 1, week: {} } };
  assert.deepEqual(core.parseBackup(JSON.stringify(core.makeBackup(state, 1234))), state);
  assert.equal(core.makeBackup(state, 1234).app, 'flashlearn');
  assert.equal(core.makeBackup(state, 1234).exportedAt, 1234);
  for (const bad of ['not json', 'null', '[]', '{}', '{"app":"other","state":{}}', '{"app":"flashlearn","state":[]}', '{"app":"flashlearn","state":{"a":5}}']) {
    assert.throws(() => core.parseBackup(bad), `should reject ${bad}`);
  }
});


// ---------- 影片收藏 ----------
const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const SRC = 'https://www.youtube.com/watch?v=AAAAAAAAAAA&t=3s';
test('decodeImport reads #import=, keeps examples per video, drops unsafe characters', () => {
  const hash = '#import=' + b64url({ v: 1, items: [
    { w: 'truth be told', zh: '說實話', lv: 0, seen: 2, first: 10, last: 20, at: 20, exs: [{ vid: 'AAAAAAAAAAA', ex: 'Truth be told, I <b>was</b> "tired".', exTr: '說實話，我很累。', src: SRC, at: 20 }] },
    { w: 'Truth Be Told', zh: '重複' },
    { w: 'x" onmouseover="alert(1)', zh: '攻擊', exs: [{ ex: 'a', src: 'javascript:alert(1)' }] },
    { w: 'psychology', zh: '心理學', ex: 'old format line', exTr: '舊格式', src: SRC, at: 5 },
    { w: '', zh: '空的' },
  ] });
  const items = core.decodeImport(hash);
  assert.equal(items.length, 3);
  assert.equal(items[0].exs[0].ex, 'Truth be told, I b was /b tired .');
  assert.equal(items[0].exs[0].src, SRC);
  assert.equal(items[0].seen, 2);
  assert.ok(!/["<>]/.test(items[1].w));
  assert.equal(items[1].exs[0].src, '');
  assert.deepEqual(items[2].exs, [{ vid: '', ex: 'old format line', exTr: '舊格式', src: SRC, at: 5 }]);
  assert.equal(items[2].seen, 1);
  assert.equal(core.decodeImport('#import=!!!'), null);
  assert.equal(core.decodeImport('#other=1'), null);
  assert.equal(core.decodeImport('#import=' + b64url({ v: 2, items: [] })), null);
  assert.equal(core.parseInbox(JSON.stringify({ v: 1, items: [{ w: 'dusk', zh: '黃昏', removed: true }] }))[0].removed, true);
  assert.equal(core.parseInbox('not json'), null);
});
test('planImport links CEEC words and makes new cards for the rest', () => {
  const words = [{ id: 'psychology', w: 'psychology', topic: 'level4' }];
  const exs = [{ vid: 'A', ex: 'e', exTr: 't', src: '', at: 1 }];
  const plan = core.planImport([{ w: 'Psychology', zh: 'x', exs, seen: 2, first: 1, last: 2, at: 2 }, { w: 'turn into sth', zh: '變成', exs, seen: 1, first: 1, last: 1, at: 1 }], words, 100);
  assert.deepEqual(plan[0], { id: 'psychology', ref: true, w: 'psychology', exs, seen: 2, first: 1, last: 2, at: 2, removed: undefined });
  assert.equal(plan[1].id, 'v_turn_into_sth');
  assert.equal(plan[1].topic, 'video');
  assert.equal(plan[1].pos, '片語');
});
test('mergeEntry: newer fields win, examples union per video (max 3, newest first), counts never go down, idempotent', () => {
  const a = { id: 'x', zh: 'old', at: 1, seen: 3, first: 1, last: 5, exs: [{ vid: 'A', ex: 'a', at: 1 }, { vid: 'B', ex: 'b', at: 2 }] };
  const b = { id: 'x', zh: 'new', at: 9, seen: 2, first: 4, last: 9, exs: [{ vid: 'C', ex: 'c', at: 9 }, { vid: 'A', ex: 'a2', at: 8 }, { vid: 'D', ex: 'd', at: 3 }] };
  const m = core.mergeEntry(a, b);
  assert.equal(m.zh, 'new');
  assert.equal(m.seen, 3);
  assert.equal(m.first, 1);
  assert.equal(m.last, 9);
  assert.deepEqual(m.exs.map((e) => e.ex), ['c', 'a2', 'd']);
  assert.deepEqual(core.mergeEntry(m, b), m);
  assert.deepEqual(core.mergeEntry(b, a), m);
  const v = core.mergeVideo([{ id: 'a', at: 2, zh: 'new' }, { id: 'b', at: 1 }], [{ id: 'a', at: 1, zh: 'old' }, { id: 'c', at: 3 }, null]);
  assert.deepEqual(v.map((e) => e.id + (e.zh || '')), ['b', 'anew', 'c']);
});

// ---------- 2026-12-25 審查後的修正 ----------

const fullCard = (o) => Object.assign({ stability: 3.7145, difficulty: 5.1618, due: 1795700000000, reps: 2, lapses: 0, status: 'learning', lastReview: 1795600000000, modifiedAt: 1795600000000, firstSeen: '2026-11-20' }, o);

test('packState/unpackState keep every field, streak and legacy cards', () => {
  const state = {
    a: fullCard(), b: fullCard({ status: 'mastered', stability: 30.5 }),
    undone: { stability: 0, difficulty: 5, due: 0, reps: 0, lapses: 0, status: 'new', lastReview: 0, modifiedAt: 5 },
    noModified: { stability: 1, difficulty: 5, due: 9, reps: 1, lapses: 0, status: 'learning', lastReview: 3 },
    legacy: { ef: 2.5, interval: 4, due: 9, reps: 1, status: 'learning' },
    _streak: { last: '2026-12-25', count: 3, week: { '2026-12-25': 7 } }
  };
  assert.deepEqual(core.unpackState(core.packState(state)), state);
});

test('whole vocabulary fits in one Firestore document', () => {
  const state = {};
  for (let i = 0; i < 6500; i++) state['some_long_word_' + i] = fullCard({ stability: 12.34567891, difficulty: 5.12345678 });
  assert.ok(Buffer.byteLength(core.packState(state)) < 900000);
});

test('readCloud reads old and new formats, merges both, refuses unknown data', () => {
  assert.deepEqual(core.readCloud(null), {});
  assert.deepEqual(core.readCloud({ state: { a: fullCard() } }), { a: fullCard() });
  const both = core.readCloud({ packed: core.packState({ a: fullCard(), b: fullCard() }), state: { a: fullCard({ modifiedAt: 1795600000001, reps: 3 }) } });
  assert.equal(both.a.reps, 3);
  assert.ok(both.b);
  assert.throws(() => core.readCloud({ packed: '{"v":99}' }));
  assert.throws(() => core.readCloud({ packed: 'broken' }));
});

test('migrateIds moves progress of the glued words, keeps newer progress, is idempotent', () => {
  const once = core.migrateIds({ acknowledge_ment__adopt: fullCard({ reps: 4 }), congressman__consumption: fullCard(), spokesman__stance: { status: 'new', reps: 0 }, x: fullCard() });
  assert.equal(once.acknowledge_ment_.reps, 4);
  assert.equal(once.adopt.reps, 4);
  assert.notEqual(once.adopt, once.acknowledge_ment_);
  assert.ok(once.consumption && !once.congressman && !once.stance);
  assert.deepEqual(Object.keys(once).filter((k) => k.includes('__')), []);
  assert.deepEqual(core.migrateIds(once), once);
  const merged = core.mergeStates({ adopt: fullCard({ reps: 9, modifiedAt: 1795600000009 }) }, { acknowledge_ment__adopt: fullCard({ reps: 4 }) });
  assert.equal(merged.adopt.reps, 9);
});

test('mergeStates: equal reviews take the earlier due, from either side', () => {
  const early = fullCard({ due: 5 });
  assert.equal(core.mergeStates({ a: early }, { a: fullCard() }).a.due, 5);
  assert.equal(core.mergeStates({ a: fullCard() }, { a: early }).a.due, 5);
});

test('isWeak drops mastered words and takes them back when forgotten', () => {
  assert.ok(core.isWeak(fullCard({ lapses: 1 })));
  assert.ok(core.isWeak(fullCard({ difficulty: 7 })));
  assert.ok(!core.isWeak(fullCard()));
  assert.ok(!core.isWeak(fullCard({ lapses: 3, status: 'mastered' })));
  assert.ok(!core.isWeak(undefined));
});

test('pruneDeck removes only upcoming cards reviewed elsewhere', () => {
  const deck = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const out = core.pruneDeck(deck, 1, { a: 1, b: 1, c: 1 }, { a: { lastReview: 2 }, b: { lastReview: 2 }, c: { lastReview: 2 }, d: {} });
  assert.deepEqual(out.map((w) => w.id), ['a', 'b', 'd']);
});

test('escapeHtml neutralises markup and quotes', () => {
  assert.equal(core.escapeHtml(`<a b="c">'&#39;`), '&lt;a b=&quot;c&quot;&gt;&#39;&amp;#39;');
});

test('vocabulary: ids unique, no glued or leftover rows', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'words.js'), 'utf8');
  const words = new Function(src + ';return WORDS')();
  assert.equal(new Set(words.map((w) => w.id)).size, words.length);
  assert.deepEqual(words.filter((w) => /\s|\/$/.test(w.w.replace(/\s*\([^)]*\)/g, '')) || w.w === 'n').map((w) => w.w), []);
  for (const w of ['acknowledge(ment)', 'adopt', 'allergic', 'congressman', 'consumption', 'spokesman', 'stance', 'starvation']) assert.ok(words.some((x) => x.w === w), w);
});

test('dailyCounts: words first met in a quiz do not use the new-word quota', () => {
  const s = { a: card({ firstSeen: '2026-12-25' }), b: card({ firstSeen: '2026-12-25', quiz: true, lastReview: new Date(2026, 11, 25, 9).getTime() }) };
  assert.deepEqual(core.dailyCounts(s, '2026-12-25'), { newCards: 1, reviews: 0 });
  assert.deepEqual(core.unpackState(core.packState(s)), s);
});

test('newPerDay counts first-seen words of the last 7 days, not reviews', () => {
  const now = new Date(2026, 11, 25, 12).getTime();
  const s = { a: card({ firstSeen: '2026-12-25', reps: 30 }), b: card({ firstSeen: '2026-12-19' }), c: card({ firstSeen: '2026-12-18' }), d: card(), _streak: { last: '2026-12-25', count: 1, week: { '2026-12-25': 99 } } };
  assert.equal(core.newPerDay(s, now, 7), 2 / 7);
});

test('wordForms and spokenWord handle slashes and brackets', () => {
  assert.deepEqual(core.wordForms('gymnasium/gym'), ['gymnasium', 'gym']);
  assert.deepEqual(core.wordForms('accomplish(ment)'), ['accomplish']);
  assert.deepEqual(core.wordForms('he (him, his, himself)'), ['he', 'him', 'his', 'himself']);
  assert.equal(core.spokenWord('gymnasium/gym'), 'gymnasium, gym');
  assert.equal(core.spokenWord('he (him, his, himself)'), 'he');
});

test('planImport finds the vocabulary card by any of its forms', () => {
  const words = [{ id: 'gymnasium', w: 'gymnasium/gym', topic: 'level2' }, { id: 'mine', w: 'mine', topic: 'level1' }, { id: 'i', w: 'I (me, my, mine, myself)', topic: 'level1' }];
  const ids = core.planImport([{ w: 'gym' }, { w: 'mine' }, { w: 'myself' }, { w: 'zzz', zh: 'z' }], words, 1).map((e) => e.id);
  assert.deepEqual(ids, ['gymnasium', 'mine', 'i', 'v_zzz']);
});

test('promoteVideo turns old video cards into vocabulary references and keeps progress', () => {
  const words = [{ id: 'neither', w: 'neither', topic: 'level2' }, { id: 'v_neither', w: 'neither', topic: 'video' }];
  const video = [{ id: 'v_neither', w: 'neither', zh: '都不', topic: 'video', exs: [{ vid: 'a', ex: 'x' }], seen: 2, first: 1, last: 2, at: 2 }, { id: 'v_come_on', w: 'come on', zh: '拜託', topic: 'video', exs: [], at: 1 }];
  const r = core.promoteVideo(video, { v_neither: fullCard({ reps: 5 }), neither: { status: 'new', reps: 0 } }, words);
  assert.deepEqual(r.video.map((e) => [e.id, !!e.ref]).sort(), [['neither', true], ['v_come_on', false]]);
  assert.equal(r.state.neither.reps, 5);
  assert.equal(r.video.find((e) => e.ref).exs.length, 1);
  assert.deepEqual(core.promoteVideo(r.video, r.state, words).state.neither, r.state.neither);
});

test('backup carries video collection; old backups and tampered entries are safe', () => {
  const video = [{ id: 'v_come_on', w: 'come on', zh: '拜託', ph: '', pos: '片語', topic: 'video', exs: [{ vid: 'a', ex: 'Come on!', exTr: '', src: '', at: 1 }], seen: 1, first: 1, last: 1, at: 1, removed: false }];
  const text = JSON.stringify(core.makeBackup({ a: card() }, 1, video));
  assert.deepEqual(core.parseBackupVideo(text), video);
  assert.deepEqual(core.parseBackup(text), { a: card() });
  assert.deepEqual(core.parseBackupVideo('{"app":"flashlearn","state":{}}'), []);
  const bad = core.parseBackupVideo(JSON.stringify({ video: [{ id: "x');alert(1)", w: 'a', zh: 'b' }, { id: 'v_b', w: 'b', zh: 'b', exs: [{ ex: 'e', src: 'javascript:alert(1)' }] }, null] }));
  assert.equal(bad.length, 1);
  assert.equal(bad[0].exs[0].src, '');
});

test('vocabulary: previously missing words exist, renamed cards keep their id', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'words.js'), 'utf8');
  const words = new Function(src + ';return WORDS')();
  const forms = new Set(words.flatMap((w) => core.wordForms(w.w)));
  for (const w of ['neither', 'opposite', 'advertise', 'accomplish', 'underneath', 'someone', 'himself', 'they', "o'clock", 'gym', 'exam', 'princess', 'subway']) assert.ok(forms.has(w), w);
  assert.equal(words.find((w) => w.w === 'gymnasium/gym').id, 'gymnasium');
  assert.ok(words.every((w) => w.w && w.ph && w.pos && w.zh && w.ex && /^level[1-6]$/.test(w.topic)));
});
