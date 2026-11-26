// 閃卡 App「影片收藏」的瀏覽器測試（本機伺服器、不登入、不碰雲端）。用法：node tools/video-import-e2e.mjs（puppeteer 借 bilingual-yt-web 裝好的）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire("C:/Users/z2398/Documents/Claude code/bilingual-yt-web/package.json");
const puppeteer = require("puppeteer");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const p = path.join(root, decodeURIComponent(u.pathname));
  if (!p.startsWith(path.normalize(root)) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.writeHead(404).end();
  const type = p.endsWith(".js") ? "text/javascript" : p.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
  res.writeHead(200, { "content-type": type }).end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(8797, "127.0.0.1", r));
const results = [];
const check = (name, ok, detail = "") => (results.push(ok), console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`));
const b64url = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const payload = {
  v: 1,
  items: [
    { w: "psychology", zh: "心理學", lv: 4, term: "psychology", ex: "It's about the psychology of it.", exTr: "這跟心理有關。", src: "https://www.youtube.com/watch?v=AAAAAAAAAAA&t=12s", at: 1 },
    { w: "truth be told", zh: "說實話", lv: 0, seen: 2, first: 1, last: 1795700000000, at: 2, exs: [
      { vid: "AAAAAAAAAAA", ex: "Truth be told, it was hard.", exTr: "說實話，那很難。", src: "https://www.youtube.com/watch?v=AAAAAAAAAAA&t=30s", at: 2 },
      { vid: "BBBBBBBBBBB", ex: "Truth be told, I forgot.", exTr: "老實說我忘了。", src: "https://www.youtube.com/watch?v=BBBBBBBBBBB&t=5s", at: 1 },
    ] },
    { w: "x<img src=x onerror=alert(1)>", zh: "攻擊", ex: "<script>alert(1)</script>", at: 3 },
  ],
};
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
let dialogs = 0;
page.on("dialog", (d) => (dialogs++, d.dismiss()));
page.on("pageerror", (e) => errors.push(e.message));
const URL0 = "http://127.0.0.1:8797/flashcard_system.html";
await page.goto(URL0 + "#import=" + b64url(payload), { waitUntil: "networkidle2" });
await new Promise((r) => setTimeout(r, 800));
const v1 = await page.evaluate(() => ({
  note: document.getElementById("import-note").textContent,
  noteShown: document.getElementById("import-note").style.display !== "none",
  hash: location.hash,
  topic: document.getElementById("fc-topic").value,
  deck: FC.deck.map((w) => w.w),
  video: JSON.parse(localStorage.getItem("flVideo")).map((e) => e.id + (e.ref ? "(ref)" : "")),
  words: WORDS.length,
  card: document.querySelector(".card-word")?.textContent,
  imgs: document.querySelectorAll("img[src='x']").length,
}));
check("F1 匯入：顯示說明、網址的 #import 拿掉、切到影片收藏、學測字只記參照、片語變新卡片", v1.noteShown && /加入 3 個字（學測字庫 1 個、新卡片 2 個）/.test(v1.note) && v1.hash === "" && v1.topic === "video" && v1.video.includes("psychology(ref)") && v1.video.includes("v_truth_be_told") && v1.deck.length >= 1, JSON.stringify(v1));
check("F2 惡意內容被清掉：沒有插入圖片、沒有跳出對話框", v1.imgs === 0 && dialogs === 0, JSON.stringify({ imgs: v1.imgs, dialogs }));
// 翻到片語那張的背面：例句、譯文、影片出處
const back = await page.evaluate(() => {
  const i = FC.deck.findIndex((w) => w.id === "v_truth_be_told");
  if (i < 0) return null;
  FC.idx = i;
  renderFC();
  const b = document.querySelector(".card-back");
  return {
    badge: b.querySelector(".card-topic-badge").textContent, zh: b.querySelector(".card-meaning").textContent, pos: b.querySelector(".card-pos").textContent,
    head: b.querySelector(".card-video-head")?.textContent,
    exs: [...b.querySelectorAll(".card-video-ex")].map((x) => ({ ex: x.firstElementChild.textContent, tr: x.querySelector(".card-example-tr")?.textContent, src: x.querySelector(".card-src")?.getAttribute("href") })),
  };
});
check(
  "F3 新卡片背面：影片收藏標籤、意思、在幾部影片遇到、每部影片的原句＋譯文＋出處",
  back?.badge === "影片收藏" && back.zh === "說實話" && back.pos === "片語" && /在 2 部影片遇到・最近 \d{4}-\d\d-\d\d/.test(back.head) && back.exs.length === 2 &&
    back.exs[0].ex === "Truth be told, it was hard." && back.exs[0].tr === "說實話，那很難。" && back.exs[1].src === "https://www.youtube.com/watch?v=BBBBBBBBBBB&t=5s",
  JSON.stringify(back),
);
// 單字庫篩選、進度頁
const lists = await page.evaluate(() => {
  setVocabFilter("video");
  const rows = [...document.querySelectorAll("#vocab-tbody tr")].map((r) => r.querySelector("strong")?.textContent);
  renderProgress();
  const bars = document.getElementById("topic-bars").textContent;
  return { rows, bars: /影片收藏\s*0\/3/.test(bars.replace(/\s+/g, " ")) };
});
check("F4 單字庫「影片收藏」篩選列出 3 個字（含學測字）；進度頁有影片收藏", lists.rows.length === 3 && lists.rows.includes("psychology") && lists.bars, JSON.stringify(lists));
// 重新整理：還在；再匯入同一份：不重複
await page.goto(URL0 + "#import=" + b64url(payload), { waitUntil: "networkidle2" });
await new Promise((r) => setTimeout(r, 800));
const v5 = await page.evaluate(() => ({ note: document.getElementById("import-note").textContent, n: JSON.parse(localStorage.getItem("flVideo")).length, words: WORDS.length, dup: WORDS.filter((w) => w.id === "v_truth_be_told").length }));
check("F5 同一份再匯入：不重複、說明寫之前加過", v5.n === 3 && v5.dup === 1 && /加入 0 個字.*3 個之前加過/.test(v5.note) && v5.words === v1.words, JSON.stringify(v5));
// 測驗選「影片收藏」
const quiz = await page.evaluate(() => { document.getElementById("q-topic").value = "video"; startQuiz(); return QZ.deck.map((w) => w.w); });
check("F6 測驗可以只考影片收藏", quiz.length === 3, JSON.stringify(quiz));
// F8 收件匣：頁面開著時收到通知自動收；新字加進來、取消收藏且沒背過的卡片拿掉；照遇到次數排前面
const inbox = (items) => JSON.stringify({ v: 1, items });
const f8 = await page.evaluate((text) => {
  localStorage.setItem("flVideoInbox", text);
  window.postMessage({ type: "flashlearn-inbox" }, "*");
  return new Promise((r) => setTimeout(() => r({
    inboxLeft: localStorage.getItem("flVideoInbox"),
    note: document.getElementById("import-note").textContent,
    ids: WORDS.filter((w) => w.topic === "video").map((w) => w.id),
    order: getFilteredWords("video", "all").map((w) => w.w),
  }), 300));
}, inbox([
  { w: "come on", zh: "亮起", seen: 5, first: 9, last: 9, at: 9, exs: [{ vid: "CCCCCCCCCCC", ex: "The lights came on.", exTr: "燈亮了。", src: "", at: 9 }] },
  { w: "truth be told", zh: "說實話", removed: true, at: 99 },
]));
check("F8 收件匣：自動收、清掉收件匣、新字加入、取消收藏的未背卡片拿掉、遇到次數多的排前面", f8.inboxLeft === null && /同步了 1 個新字/.test(f8.note) && f8.ids.includes("v_come_on") && !f8.ids.includes("v_truth_be_told") && f8.order[0] === "come on", JSON.stringify(f8));
// F9 重新整理：收件匣寫在頁面打開之前（擴充功能在 document_start 寫）也會收；取消收藏的不會回來
await page.evaluate((text) => localStorage.setItem("flVideoInbox", text), inbox([{ w: "dusk", zh: "黃昏", seen: 1, at: 5, exs: [{ vid: "D", ex: "at dusk", at: 5 }] }]));
await page.reload({ waitUntil: "networkidle2" });
const f9 = await page.evaluate(() => ({ ids: [...VIDEO_INFO.keys()], inbox: localStorage.getItem("flVideoInbox") }));
check("F9 打開 App 時收件匣已經有東西：一樣收進來；取消收藏的不會回來", f9.ids.includes("dusk") && f9.ids.includes("v_come_on") && !f9.ids.includes("v_truth_be_told") && f9.inbox === null, JSON.stringify(f9));
check("F7 沒有 JavaScript 錯誤", errors.length === 0, errors.join(" | "));
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
server.close();
