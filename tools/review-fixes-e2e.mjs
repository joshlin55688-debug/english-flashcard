// 2026-12-25 審查修正的瀏覽器測試：本機伺服器＋假的 Firebase（不登入、不碰雲端）。
// 用法：node tools/review-fixes-e2e.mjs [專案資料夾]（puppeteer 借 bilingual-yt-web 裝好的）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire("C:/Users/z2398/Documents/Claude code/bilingual-yt-web/package.json");
const puppeteer = require("puppeteer");
const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const types = { ".js": "text/javascript", ".html": "text/html; charset=utf-8" };
let online = true;
const server = http.createServer((req, res) => {
  if (!online) return req.socket.destroy();
  const name = new URL(req.url, "http://x").pathname;
  if (name === "/blank.html") return res.writeHead(200, { "content-type": "text/html" }).end("blank");
  const p = path.join(root, name === "/" ? "index.html" : decodeURIComponent(name));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(p)] || "application/octet-stream" }).end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;
const app = base + "flashcard_system.html";
const browser = await puppeteer.launch({ headless: true });
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}  — ${JSON.stringify(detail)}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

// 假的已登入 Firebase：雲端文件放在 localStorage.__cloud，讀取延遲 400ms
function fakeFirebase() {
  const ref = { collection: () => ({ doc: () => ref }) };
  const firestore = () => ({
    collection: () => ({ doc: () => ref }),
    runTransaction: async (fn) => {
      await new Promise((r) => setTimeout(r, 400));
      return fn({
        get: async () => { const d = JSON.parse(localStorage.getItem("__cloud") || "null"); return { exists: !!d, data: () => d }; },
        set: (_, d) => localStorage.setItem("__cloud", JSON.stringify(d)),
      });
    },
  });
  firestore.FieldValue = { serverTimestamp: () => 0 };
  window.firebase = { initializeApp() {}, auth: () => ({ onAuthStateChanged: (cb) => setTimeout(() => cb({ uid: "u", displayName: "<b>t</b>", email: "t" }), 200) }), firestore };
}
async function scenario(name, fn, { signedIn = false } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  await page.setRequestInterception(true);
  page.on("request", (q) => (q.url().includes("gstatic.com") ? q.abort() : q.continue()));
  if (signedIn) await page.evaluateOnNewDocument(fakeFirebase);
  // 攔下 obsidian:// 連結
  await page.evaluateOnNewDocument(() => {
    window.__uris = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.href.startsWith("obsidian:")) window.__uris.push(this.href); else click.call(this); };
  });
  try { await fn(page); } catch (e) { check(name, false, e.message.slice(0, 200)); } finally { await ctx.close(); }
}
const weakState = (n) => `(() => { const S = {}; WORDS.slice(0, ${n}).forEach(w => S[w.id] = { stability: 3, difficulty: 7.2, due: Date.now() + 5 * 864e5, reps: 3, lapses: 2, status: 'learning', lastReview: Date.now() - 2 * 864e5, modifiedAt: Date.now() - 2 * 864e5 }); return S; })()`;
// 先算好內容，到空白頁再寫入：在 App 頁面上直接寫，會被它自己的登入同步蓋掉
async function put(p, expr) {
  const data = await p.evaluate(expr);
  await p.goto(base + "blank.html");
  await p.evaluate((d) => { localStorage.clear(); for (const k in d) localStorage.setItem(k, JSON.stringify(d[k])); }, data);
}
const seed = (p, n) => put(p, `({ flState: ${weakState(n)} })`);
const link = (items) => "#import=" + Buffer.from(JSON.stringify({ v: 1, items })).toString("base64url");

await Promise.all([
  scenario("登入：練到一半不重來", async (p) => {
    await p.goto(app);
    await p.evaluate("flipCard();rate(3);flipCard();rate(3)");
    await wait(1200);
    const r = await p.evaluate("({ idx: FC.idx, synced: !!localStorage.getItem('__cloud'), name: document.querySelector('.auth-name').textContent })");
    check("登入：練到一半不重來，名稱有轉義", r.idx === 2 && r.synced && r.name === "<b>t</b>", r);
  }, { signedIn: true }),
  scenario("登入：弱點複習", async (p) => {
    await p.goto(app);
    await seed(p, 8);
    await p.goto(app + "?review=weak");
    const before = await p.evaluate("FC.deck.length");
    await wait(1200);
    const r = await p.evaluate("({ deck: FC.deck.length, weak: FC.deck.every(w => STATE[w.id].lapses > 0), search: location.search })");
    check("登入：弱點牌組不會變成一般牌組，網址參數拿掉", before === 8 && r.deck === 8 && r.weak && r.search === "", { before, ...r });
  }, { signedIn: true }),
  scenario("登入：新裝置", async (p) => {
    await p.goto(app);
    await put(p, `({ __cloud: { state: ${weakState(6)} } })`);
    await p.goto(app + "?review=weak");
    await wait(1200);
    const r = await p.evaluate("({ deck: FC.deck.length, cloudKeys: Object.keys(JSON.parse(localStorage.getItem('__cloud'))).sort() })");
    check("登入：新裝置讀舊格式雲端進度後開始弱點複習，並改寫成新格式", r.deck === 6 && r.cloudKeys.includes("packed") && !r.cloudKeys.includes("state"), r);
  }, { signedIn: true }),
  scenario("登入：別台複習過的牌", async (p) => {
    await p.goto(app);
    await put(p, `(() => { const S = ${weakState(5)}; for (const k in S) S[k].due = 1; const C = JSON.parse(JSON.stringify(S)); for (const k of Object.keys(C).slice(0, 5)) { C[k].lastReview = C[k].modifiedAt = Date.now() - 1000; C[k].reps++; C[k].due = Date.now() + 9 * 864e5; } return { flState: S, __cloud: { state: C } }; })()`);
    await p.goto(app);
    const before = await p.evaluate("(() => { flipCard(); return FC.deck.length; })()");
    await wait(1200);
    const r = await p.evaluate("({ deck: FC.deck.length, due: FC.deck.filter(w => STATE[w.id].status !== 'new').length, flipped: FC.flipped })");
    check("登入：正在看的牌留著，別台剛複習過的牌拿掉", before === 25 && r.due === 1 && r.flipped, { before, ...r });
  }, { signedIn: true }),
  scenario("弱點複習不打亂排程", async (p) => {
    await p.goto(app);
    await seed(p, 5);
    await p.goto(app + "?review=weak");
    await p.evaluate("for (let i = 0; i < 5; i++) { flipCard(); rate(5); }");
    await p.reload();
    await p.goto(app + "?review=weak");
    const r = await p.evaluate("({ days: WORDS.slice(0, 5).map(w => Math.round((STATE[w.id].due - Date.now()) / 864e5)), again: startWeakReview(), note: document.getElementById('import-note').textContent })");
    check("弱點練完後再開一次，下次複習日不變", r.days.every((d) => d >= 5) && r.again === 0, r);
  }),
  scenario("惡意連結", async (p) => {
    const bad = ["a&#39;);window.__xss=1;(&#39;", "b');window.__xss=1;('", "c&lt;img src=x onerror=window.__xss=1&gt;"];
    await p.goto(app + link(bad.map((w) => ({ w, zh: "測&lt;b&gt;", ex: "it's " + w, at: 1 }))));
    await wait(300);
    const r = await p.evaluate(`(async () => {
      const spoken = []; window.speak = t => spoken.push(t);
      const press = () => document.querySelectorAll('.speak-btn,.ex-speak,.qr-speak').forEach(b => b.click());
      for (let i = 0; i < 3; i++) { press(); flipCard(); press(); rate(3); }
      document.getElementById('q-topic').value = 'video'; startQuiz();
      for (let i = 0; i < 3; i++) { document.querySelector('.quiz-option').click(); press(); nextQuiz(); }
      renderVocab(); await new Promise(r => setTimeout(r, 300));
      return { ran: !!window.__xss, spoken: [...new Set(spoken)].length, imgs: document.querySelectorAll('main img').length };
    })()`);
    check("惡意連結：按遍所有朗讀鍵、測驗、單字庫都不會執行程式", !r.ran && r.imgs === 0 && r.spoken >= 3, r);
  }),
  scenario("Obsidian 連結", async (p) => {
    await p.goto(app);
    await seed(p, 100);
    await p.goto(app);
    const r = await p.evaluate(`(async () => {
      let clip = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { clip = t; } }, configurable: true });
      document.getElementById('obs-vault').value = 'notes'; obsSaveCfg();
      obsWriteDaily(); await obsWriteDashboard(); await obsWriteWeakness();
      const ok = document.getElementById('obs-status').textContent;
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw 1; } }, configurable: true });
      await obsWriteWeakness();
      return { uris: __uris.map(u => u.slice(0, 60)), lens: __uris.map(u => u.length), clipIsWeak: /弱點清單/.test(clip), ok, denied: document.getElementById('obs-status').textContent };
    })()`);
    check("Obsidian：用內建連結、長內容走剪貼簿、不再謊報成功", r.uris.length === 3 && r.uris[0].startsWith("obsidian://daily?vault=notes") && r.uris[1].startsWith("obsidian://new?vault=notes") && r.lens.every((n) => n <= 2000) && r.clipIsWeak && r.ok.includes("已送出") && r.denied.includes("⚠️"), r);
  }),
  scenario("拆字", async (p) => {
    await p.goto(app);
    await p.evaluate(`localStorage.setItem('flState', JSON.stringify({ acknowledge_ment__adopt: ${weakState(1)}[WORDS[0].id] }))`);
    await p.reload();
    const r = await p.evaluate("({ a: STATE.acknowledge_ment_?.reps, b: STATE.adopt?.reps, both: WORDS.filter(w => ['acknowledge_ment_', 'adopt'].includes(w.id)).length, total: WORDS.length })");
    check("黏在一起的字拆開後保留進度", r.a === 3 && r.b === 3 && r.both === 2, r);
  }),
  scenario("測驗", async (p) => {
    await p.goto(app);
    const r = await p.evaluate(`(() => {
      startQuiz(); for (let i = 0; i < 20; i++) { const w = QZ.deck[QZ.idx]; answerQuiz(w.id, w.id, 0); nextQuiz(); }
      initFlashcard(); const deck = FC.deck.length; startQuiz();
      const he = WORDS.find(w => w.id === 'he'); let marks = null;
      if (he) { QZ.deck = [he]; QZ.idx = 0; renderQuiz(); document.querySelector('.quiz-option').click(); marks = [...document.querySelectorAll('.qr-ex mark')].map(m => m.textContent); QZ.deck = [he]; }
      startQuiz();
      return { deck, score: document.getElementById('q-score-text').textContent, used: FlashCore.dailyCounts(STATE, getDateStr()).newCards, marks };
    })()`);
    check("測驗不用掉新字額度；新一輪分數歸零；例句只標正確的字", r.deck === 20 && r.used === 0 && r.score === "正確：0" && String(r.marks) === "He,his,him", r);
  }),
  scenario("預估學完日", async (p) => {
    await p.goto(app);
    const r = await p.evaluate(`(() => { WORDS.slice(0, 20).forEach(w => { for (let i = 0; i < 3; i++) fsrs(w.id, 3); }); const d = obsBuildData(); return { pace: d.pacePerDay, eta: d.etaDate, days: Math.ceil(d.totals.new / (20 / 7)) }; })()`);
    check("預估學完日只看新字數", Math.abs(r.pace - 20 / 7) < 1e-9 && r.eta.includes("約 " + r.days + " 天"), r);
  }),
  scenario("備份", async (p) => {
    await p.goto(app + link([{ w: "come on", zh: "拜託", ex: "Come on!", at: 1 }]));
    await wait(200);
    const text = await p.evaluate(`(async () => {
      flipCard(); rate(3); let blob; const make = URL.createObjectURL; URL.createObjectURL = b => { blob = b; return make.call(URL, b); };
      HTMLAnchorElement.prototype.click = () => {}; exportBackup(); const t = await blob.text(); localStorage.clear(); return t;
    })()`);
    await p.goto(app + "?clean");
    const r = await p.evaluate(`(async t => { window.alert = () => {}; importBackup({ target: { files: [new Blob([t])], value: '' } }); await new Promise(r => setTimeout(r, 500));
      return { card: WORDS.some(w => w.id === 'v_come_on'), reps: STATE.v_come_on && STATE.v_come_on.reps, saved: /come on/.test(localStorage.getItem('flVideo')) }; })(${JSON.stringify(text)})`);
    check("備份還原後影片收藏的卡片和進度都在", r.card && r.reps === 1 && r.saved, r);
  }),
  scenario("影片卡片升級", async (p) => {
    await p.goto(app);
    await p.evaluate(`localStorage.setItem('flVideo', JSON.stringify([{ id: 'v_neither', w: 'neither', zh: '都不', topic: 'video', exs: [{ vid: 'a', ex: 'Me neither.', at: 1 }], seen: 1, first: 1, last: 1, at: 1 }])); localStorage.setItem('flState', JSON.stringify({ v_neither: ${weakState(1)}[WORDS[0].id] }))`);
    await p.reload();
    const r = await p.evaluate("({ cards: WORDS.filter(w => FlashCore.wordId(w.w) === 'neither').map(w => w.id), reps: STATE.neither && STATE.neither.reps, inVideo: VIDEO_INFO.has('neither') })");
    check("影片收藏過的字變成字庫的字：只有一張卡、進度保留", String(r.cards) === "neither" && r.reps === 3 && r.inVideo, r);
  }),
  scenario("長單字", async (p) => {
    await p.setViewport({ width: 360, height: 700, isMobile: true, hasTouch: true });
    await p.goto(app);
    const r = await p.evaluate(`(() => {
      const out = [];
      for (const w of [...WORDS].sort((a, b) => b.w.length - a.w.length).slice(0, 40)) for (const side of ['front', 'back']) {
        FC.deck = [w]; FC.idx = 0; renderFC();
        document.querySelector('.card-inner').style.transition = 'none';
        if (side === 'back') flipCard();
        const f = document.querySelector('.card-' + side), box = f.getBoundingClientRect();
        if (f.scrollWidth > f.clientWidth || [...f.children].some(c => { const q = c.getBoundingClientRect(); return q.left < box.left - 1 || q.right > box.right + 1 || q.top < box.top - 1 || q.bottom > box.bottom + 1; })) out.push(w.w + ' ' + side);
      }
      return out;
    })()`);
    check("手機寬度下最長的 40 個字都沒有超出卡片", r.length === 0, r);
  }),
  scenario("安裝說明", async (p) => {
    await p.goto(app);
    const show = () => p.evaluate("(() => { window._deferredPrompt = null; installApp(); return document.getElementById('ios-install').innerText; })()");
    const other = await show();
    await p.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1");
    await p.reload();
    const ios = await show();
    check("安裝說明依裝置顯示", !other.includes("Safari") && other.includes("⋮") && ios.includes("Safari") && !ios.includes("⋮"), { other: other.slice(0, 60), ios: ios.slice(0, 60) });
  }),
  (async () => { // Service Worker 不能開請求攔截，另外跑
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    p.setDefaultTimeout(15000);
    try {
      await p.goto(base + "blank.html");
      const r = await p.evaluate(async () => {
        for (const n of ["trip-planner-v6", "ft-v2.5.0", "flashlearn-v3"]) await caches.open(n);
        await navigator.serviceWorker.register("sw.js");
        await navigator.serviceWorker.ready;
        for (let i = 0; i < 40 && (await caches.has("flashlearn-v3")); i++) await new Promise((r) => setTimeout(r, 100));
        return caches.keys();
      });
      check("更新時只清自己的舊快取，其他 App 的留著", r.includes("trip-planner-v6") && r.includes("ft-v2.5.0") && !r.includes("flashlearn-v3") && r.length === 3, r);
    } catch (e) { check("更新時只清自己的舊快取", false, e.message.slice(0, 200)); } finally { await ctx.close(); }
  })(),
]);
{ // 離線：最後跑，因為要關掉伺服器回應
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  try {
    await p.goto(app);
    await p.evaluate(`(async () => { await navigator.serviceWorker.ready; for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise(r => setTimeout(r, 100)); })()`);
    await seed(p, 5);
    online = false;
    server.closeAllConnections();
    await p.goto(app + "?review=weak", { waitUntil: "domcontentloaded" });
    const r = await p.evaluate("({ deck: FC.deck.length, weak: FC.deck.every(w => STATE[w.id].lapses > 0) })");
    check("離線也能從 Obsidian 連結開始弱點複習", r.deck === 5 && r.weak, r);
  } catch (e) { check("離線也能從 Obsidian 連結開始弱點複習", false, e.message.slice(0, 120)); } finally { await ctx.close(); }
}
check("沒有 JavaScript 錯誤", errors.length === 0, errors);
await browser.close();
server.close();
server.closeAllConnections();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
