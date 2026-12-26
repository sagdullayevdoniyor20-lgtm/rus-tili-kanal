// Rus tili kanali boti — GitHub Actions uchun.
//
//   node run.js words  → navbatdagi mavzu rasmi + so'zlar ro'yxati (ertalab)
//   node run.js quiz   → shu mavzu bo'yicha testlar (kechqurun)
//   node run.js russia → Rossiya haqida rasm (10:00, Wikimedia Commons'dan)
//   node run.js auto   → Toshkent vaqtiga qarab hozir kerakli postni o'zi tanlaydi (jadval shu bilan ishlaydi)
//
// Mavzular: content/topics.json, rasmlar: images/<id>.png
// Holat (qaysi mavzu navbatda): data.json
// Qo'shimcha kutubxona kerak emas (Node.js 18+).

const fs = require("fs");
const path = require("path");

const BOT_TOKEN = (process.env.BOT_TOKEN || "").trim();
const CHANNEL = (process.env.CHANNEL || "").trim();
const TG = `https://api.telegram.org/bot${BOT_TOKEN}`;

const ROOT = __dirname;
const DATA_PATH = path.join(ROOT, "data.json");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const topics = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "topics.json"), "utf8"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Toshkent vaqti (UTC+5). RUS_NOW faqat sinov uchun: soxta vaqt berish mumkin.
function tashkentNow() {
  const ms = process.env.RUS_NOW ? Date.parse(process.env.RUS_NOW) : Date.now();
  return new Date(ms + 5 * 3600 * 1000);
}
// Toshkent vaqti bo'yicha bugungi sana (YYYY-MM-DD)
function today() {
  return tashkentNow().toISOString().slice(0, 10);
}
// Toshkent vaqti bo'yicha hozirgi daqiqa (kun boshidan): 09:00 → 540
function minutesNow() {
  const d = tashkentNow();
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  } catch {
    return {};
  }
}
const data = Object.assign({ next: 1, current: null, lastWordsDate: null, lastQuizDate: null }, loadData());
const saveData = () => fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + "\n");

// Tarmoq bir zum uzilsa (masalan "Connection reset by peer"), 4 martagacha qayta urinamiz
async function tarmoqQaytaUrin(method, sorov) {
  for (let urinish = 1; ; urinish++) {
    try {
      return await sorov();
    } catch (e) {
      if (urinish >= 4) throw e;
      console.warn(`::warning::${method}: tarmoq xatosi, ${5 * urinish} soniyadan keyin qayta urinish: ${e.message}`);
      await new Promise((r) => setTimeout(r, 5000 * urinish));
    }
  }
}

async function tg(method, body, isForm = false) {
  const res = await tarmoqQaytaUrin(method, () => fetch(`${TG}/${method}`, {
    method: "POST",
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  }));
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description}`);
  return json.result;
}

function footer() {
  return (cfg.HASHTAGS ? `\n\n${cfg.HASHTAGS}` : "") + (CHANNEL ? `\n👉 ${esc(CHANNEL)}` : "");
}

// Variantlarni aralashtirish (har safar bir xil tartib chiqishi uchun "seed" bilan)
function shuffle(arr, seed) {
  const a = arr.map((v, i) => [v, i]);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Ertalab: rasm + so'zlar ----------
async function postWords() {
  if (data.lastWordsDate === today()) return console.log("Bugungi mavzu allaqaçon joylangan.");
  const t = topics.find((x) => x.id === data.next) || topics[0];

  const lines = [`📚 <b>Mavzu №${t.id}: ${esc(t.ru.toUpperCase())}</b> — ${esc(t.uz)}`, ""];
  for (const [em, ru, uz] of t.words) lines.push(`${/^[0-9]+$/.test(em) ? `<b>${em}</b>` : em} <b>${esc(ru)}</b> — ${esc(uz)}`);
  lines.push("", `💡 Bugun soat ${cfg.QUIZ_TIME_TEXT} da şu sözlar böyiça test böladi!`);
  const caption = (lines.join("\n") + footer()).slice(0, 1024);

  const form = new FormData();
  form.append("chat_id", CHANNEL);
  form.append("caption", caption);
  form.append("parse_mode", "HTML");
  const file = fs.readFileSync(path.join(ROOT, "images", `${t.id}.png`));
  form.append("photo", new Blob([file], { type: "image/png" }), `${t.id}.png`);
  await tg("sendPhoto", form, true);

  data.current = t.id;
  data.lastWordsDate = today();
  data.next = t.id >= topics.length ? 1 : t.id + 1; // oxirgi mavzudan keyin boshidan boshlanadi
  saveData();
  console.log(`Mavzu №${t.id} joylandi.`);
}

// ---------- Kechqurun: testlar ----------
async function postQuiz() {
  if (data.lastQuizDate === today()) return console.log("Bugungi test allaqaçon joylangan.");
  if (!data.current) return console.log("Hali birorta mavzu joylanmagan — test yöq.");
  const t = topics.find((x) => x.id === data.current);

  // Test yarmida xato bo'lsa, keyingi urinish boshidan emas, to'xtagan joyidan davom etadi
  // (aks holda savollar kanalda ikki marta chiqardi).
  const p = data.quizProgress && data.quizProgress.date === today() && data.quizProgress.topic === t.id
    ? data.quizProgress : { date: today(), topic: t.id, sent: -1 };
  const belgila = (n) => { p.sent = n; data.quizProgress = p; saveData(); };

  if (p.sent < 0) await tg("sendMessage", {
    chat_id: CHANNEL,
    parse_mode: "HTML",
    text: `📝 <b>Test vaqti!</b>\n\nMavzu №${t.id}: <b>${esc(t.ru.toUpperCase())}</b> — ${esc(t.uz)}\n${t.quiz.length} ta savol. Qani, neçtasiga töğri javob berasiz? 👇`,
  });

  if (p.sent < 0) belgila(0);

  for (let i = p.sent; i < t.quiz.length; i++) {
    const q = t.quiz[i];
    const mixed = shuffle(q.o, t.id * 100 + i + 7);
    await tg("sendPoll", {
      chat_id: CHANNEL,
      question: `${i + 1}/${t.quiz.length}. ${q.q}`.slice(0, 300),
      options: mixed.map(([text]) => ({ text })),
      type: "quiz",
      is_anonymous: true,
      correct_option_id: mixed.findIndex(([, idx]) => idx === 0), // 0-variant — to'g'ri javob
      explanation: q.e ? `💡 ${q.e}`.slice(0, 200) : undefined,
    });
    belgila(i + 1);
    await sleep(1500);
  }

  await tg("sendMessage", {
    chat_id: CHANNEL,
    parse_mode: "HTML",
    text: `✅ Test tugadi! Natijangizni izohlarda yozing.\nErtaga ertalab — yangi mavzu 📚${footer()}`,
  });

  data.lastQuizDate = today();
  delete data.quizProgress;
  saveData();
  console.log(`Mavzu №${t.id} testi joylandi.`);
}

// ---------- 10:00: Rossiya haqida rasm (Wikimedia Commons'dan) ----------
const UA = "rus-tili-kanal-bot/1.0 (https://github.com/sagdullayevdoniyor20-lgtm/rus-tili-kanal)";
const stripHtml = (s) => String(s ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

async function getJson(url) {
  const res = await tarmoqQaytaUrin("Commons", () => fetch(url, { headers: { "User-Agent": UA } }));
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

// Commons'dan shu joy bo'yicha sifatli (gorizontal, katta) rasm topadi.
// Avval "Quality images" (Commons tekshirgan sifatli fotolar) ichidan qidiradi,
// topilmasa — oddiy qidiruvning eng mos 3 ta natijasidan oladi.
async function searchCommons(search, top) {
  const p = new URLSearchParams({
    action: "query", format: "json", generator: "search", gsrnamespace: "6",
    gsrsearch: search, gsrlimit: "30",
    prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "1600",
  });
  const j = await getJson(`https://commons.wikimedia.org/w/api.php?${p}`);
  return Object.values(j.query?.pages || {})
    .sort((a, b) => a.index - b.index)
    .map((pg) => pg.imageinfo?.[0])
    .filter((ii) => ii && ii.mime === "image/jpeg" && ii.width >= 1400 && ii.width >= ii.height * 1.2 && ii.thumburl)
    .slice(0, top);
}

// Commons qidiruvi ba'zan bo'sh javob qaytaradi: 17-dekabrda bir martalik, 25–26-dekabrda esa
// "Olkhon Island Baikal" so'zi bilan ikki kun ketma-ket. Shuning uchun bir nechta so'z bilan
// (inglizcha, ruscha nom, qisqa variant) va bir necha marta qidiramiz.
async function findCommonsImage(queries, urinishlar = 2) {
  const list = [...new Set((Array.isArray(queries) ? queries : [queries]).filter(Boolean))];
  let good = [];
  for (let i = 1; i <= urinishlar && !good.length; i++) {
    if (i > 1) {
      console.warn(`::warning::Commons'da rasm topilmadi (${list.join(" / ")}), 20 soniyadan keyin qayta qidiraman.`);
      await sleep(20000);
    }
    for (const query of list) {
      good = await searchCommons(`${query} filetype:bitmap incategory:"Quality_images"`, 5);
      if (!good.length) good = await searchCommons(`${query} filetype:bitmap`, 3);
      if (good.length) break;
    }
  }
  if (!good.length) throw new Error(`Commons'da rasm topilmadi: ${list.join(" / ")}`);
  const ii = good[Math.floor(Math.random() * good.length)];
  const m = ii.extmetadata || {};
  return {
    url: ii.thumburl,
    page: ii.descriptionurl,
    author: stripHtml(m.Artist?.value).slice(0, 80),
    license: stripHtml(m.LicenseShortName?.value),
  };
}

// Joy uchun qidiruv so'zlari: asosiy so'z, ruscha nom va so'zning birinchi ikki so'zi
const placeQueries = (p) => [p.q, p.ru, String(p.q || "").split(/\s+/).slice(0, 2).join(" ")];

async function postRussia() {
  if (data.lastRussiaDate === today()) return console.log("Bugungi Rossiya rasmi allaqaçon joylangan.");
  const places = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "russia.json"), "utf8"));
  const p0 = places.find((x) => x.id === data.russiaNext) || places[0];

  // Rasm topilmasa, kun bo'sh qolmasin: shu joyni o'tkazib, keyingi joyni olamiz (ko'pi bilan bitta joy o'tkaziladi)
  let img;
  let p = p0;
  for (let k = 0; k < 2; k++) {
    try {
      img = await findCommonsImage(placeQueries(p));
      break;
    } catch (e) {
      if (k === 1) throw e;
      console.warn(`::warning::${e.message}. №${p.id} (${p.ru}) o'tkazib yuborildi, keyingi joy olinadi.`);
      if (p.id >= places.length) data.russiaRound = (data.russiaRound || 0) + 1;
      data.russiaNext = p.id >= places.length ? 1 : p.id + 1;
      saveData();
      p = places.find((x) => x.id === data.russiaNext) || places[0];
    }
  }
  const imgRes = await fetch(img.url, { headers: { "User-Agent": UA } });
  if (!imgRes.ok) throw new Error(`Rasm yuklanmadi: ${imgRes.status}`);
  const bytes = await imgRes.arrayBuffer();

  // Har bir to'liq aylanishda (hozir 60 kun) boshqa matn: 1-aylanish — 1-matn, 2-si — 2-matn, ...
  const round = data.russiaRound || 0;
  const m = p.matnlar[round % p.matnlar.length];

  const credit = [img.author, img.license].filter(Boolean).join(", ");
  const caption = (
    `🇷🇺 <b>${esc(p.ru)}</b>\n${esc(m.ru)}\n\n` +
    `🇺🇿 <b>${esc(p.uz)}</b>\n${esc(m.uz)}\n\n` +
    `📷 <a href="${esc(img.page)}">${esc(credit || "Wikimedia Commons")}</a> / Wikimedia Commons` +
    footer()
  ).slice(0, 1024);

  const form = new FormData();
  form.append("chat_id", CHANNEL);
  form.append("caption", caption);
  form.append("parse_mode", "HTML");
  form.append("photo", new Blob([bytes], { type: "image/jpeg" }), "russia.jpg");
  await tg("sendPhoto", form, true);

  data.lastRussiaDate = today();
  data.russiaNext = p.id >= places.length ? 1 : p.id + 1;
  if (p.id >= places.length) data.russiaRound = round + 1; // ro'yxat tugadi — keyingi aylanishda keyingi matn
  saveData();
  console.log(`Rossiya rasmi №${p.id} (${p.ru}), ${(round % p.matnlar.length) + 1}-matn joylandi: ${img.page}`);
}

// ---------- Avtomatik rejim (jadval bo'yicha) ----------
// GitHub jadvali (cron) juda ishonchsiz: har 15 daqiqaga qo'yilgan bo'lsa ham, dekabrda kuniga
// atigi 3 marta, soatlab kechikib ishga tushgan. Shuning uchun har ishga tushishda vaqti kelgan
// HAMMA postlar ketma-ket joylanadi: so'zlar → Rossiya rasmi → test. Bittasi xato bersa ham
// qolganlari joylanadi (avval Rossiya rasmi topilmasa, test ham chiqmay qolardi).
const VAQT = { boshlanish: 8 * 60, sozlar: 9 * 60, russia: 10 * 60, test: 18 * 60, tugash: 23 * 60 };

async function postAuto() {
  const m = minutesNow();
  const soat = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  if (m < VAQT.boshlanish || m >= VAQT.tugash) return console.log(`Hozir ${soat} (Toshkent): tunda post joylanmaydi.`);
  const bugun = today();
  const xatolar = [];
  const bajar = async (nomi, fn) => {
    try {
      await fn();
    } catch (e) {
      console.error(`::error::${nomi}: ${e.message}`);
      xatolar.push(nomi);
    }
  };
  let ishlandi = false;
  if (m >= VAQT.sozlar && data.lastWordsDate !== bugun) { ishlandi = true; await bajar("So'zlar", postWords); }
  if (m >= VAQT.russia && data.lastRussiaDate !== bugun) { ishlandi = true; await bajar("Rossiya rasmi", postRussia); }
  // Test faqat bugun mavzu joylangan bo'lsa chiqadi (aks holda kechagi mavzu testi takrorlanardi)
  if (m >= VAQT.test && data.lastWordsDate === bugun && data.lastQuizDate !== bugun) { ishlandi = true; await bajar("Test", postQuiz); }
  if (!ishlandi) console.log(`Hozir ${soat} (Toshkent): joylanadigan post yo'q.`);
  if (xatolar.length) throw new Error(`Joylanmadi: ${xatolar.join(", ")}`);
}

(async () => {
  if (process.argv[2] === "russia-test") {
    // Kanalga yubormasdan, faqat rasm topilishini tekshiradi
    const places = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "russia.json"), "utf8"));
    for (const p of places) {
      try {
        const img = await findCommonsImage(placeQueries(p), 1);
        console.log(`✅ ${p.id}. ${p.ru} → ${img.page}`);
        await sleep(1500);
      } catch (e) {
        console.log(`❌ ${p.id}. ${p.ru} → ${e.message}`);
      }
    }
    return;
  }
  if (!BOT_TOKEN || !CHANNEL) {
    console.error("BOT_TOKEN yoki CHANNEL topilmadi. GitHub Secrets'ni tekşiring.");
    process.exit(1);
  }
  const mode = process.argv[2];
  if (mode === "auto") await postAuto();
  else if (mode === "words") await postWords();
  else if (mode === "quiz") await postQuiz();
  else if (mode === "russia") await postRussia();
  else {
    console.error("Işlatiş: node run.js auto | words | quiz | russia");
    process.exit(1);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
