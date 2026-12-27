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
  // Qidiruv band bo'lsa ham javob 200 keladi, xato esa ichida bo'ladi ("Search is currently too busy")
  if (j.error) throw new Error(`Commons qidiruvi: ${j.error.info || j.error.code}`);
  return Object.values(j.query?.pages || {})
    .sort((a, b) => a.index - b.index)
    .map((pg) => pg.imageinfo?.[0])
    .filter((ii) => ii && ii.mime === "image/jpeg" && ii.width >= 1400 && ii.width >= ii.height * 1.2 && ii.thumburl)
    .slice(0, top);
}

// Zaxira: Commons qidiruvi ishlamasa, joy haqidagi ruscha Vikipediya maqolasining bosh rasmi
// (qidiruv kerak emas). Maqola nomi joy nomidan farq qilsa, russia.json da "maqola" maydoni bor.
async function wikipediaImage(joy) {
  const a = await getJson(`https://ru.wikipedia.org/w/api.php?${new URLSearchParams({
    action: "query", format: "json", redirects: "1", titles: joy.maqola || joy.ru, prop: "pageimages", piprop: "name",
  })}`);
  const nomi = Object.values(a.query?.pages || {})[0]?.pageimage;
  if (!nomi) return [];
  const j = await getJson(`https://commons.wikimedia.org/w/api.php?${new URLSearchParams({
    action: "query", format: "json", titles: `File:${nomi}`, prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "1600",
  })}`);
  const ii = Object.values(j.query?.pages || {})[0]?.imageinfo?.[0];
  return ii && ii.mime === "image/jpeg" && ii.width >= 1400 && ii.width >= ii.height * 1.2 && ii.thumburl ? [ii] : [];
}

// Commons qidiruvi ba'zan bir zumga bo'sh javob qaytaradi (17-dekabrda shunday bo'lgan,
// ertasi kuni xuddi shu so'z bilan rasm topildi). Shuning uchun 3 marta urinib ko'ramiz.
async function findCommonsImage(joy, urinishlar = 3) {
  const query = joy.q;
  let good = [];
  for (let i = 1; i <= urinishlar && !good.length; i++) {
    if (i > 1) {
      console.warn(`::warning::Commons'da rasm topilmadi (${query}), ${20 * (i - 1)} soniyadan keyin qayta qidiraman.`);
      await sleep(20000 * (i - 1));
    }
    try {
      good = await searchCommons(`${query} filetype:bitmap incategory:"Quality_images"`, 5);
      if (!good.length) good = await searchCommons(`${query} filetype:bitmap`, 3);
    } catch (e) {
      console.warn(`::warning::${e.message}`);
    }
  }
  if (!good.length) good = await wikipediaImage(joy);
  if (!good.length) throw new Error(`Commons'da rasm topilmadi: ${query}`);
  const ii = good[Math.floor(Math.random() * good.length)];
  const m = ii.extmetadata || {};
  return {
    url: ii.thumburl,
    page: ii.descriptionurl,
    author: stripHtml(m.Artist?.value).slice(0, 80),
    license: stripHtml(m.LicenseShortName?.value),
  };
}

async function postRussia() {
  if (data.lastRussiaDate === today()) return console.log("Bugungi Rossiya rasmi allaqaçon joylangan.");
  const places = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "russia.json"), "utf8"));
  // Rasm topilmasa, bot shu joyda qotib qolmasin: keyingi joyga o'tadi (ko'pi bilan 4 ta joy).
  // Har bir to'liq aylanishda (hozir 60 kun) boshqa matn: 1-aylanish — 1-matn, 2-si — 2-matn, ...
  let i = Math.max(0, places.findIndex((x) => x.id === data.russiaNext));
  let round = data.russiaRound || 0;
  let img;
  for (let n = 1; ; n++) {
    try {
      img = await findCommonsImage(places[i], n === 1 ? 3 : 1);
      break;
    } catch (e) {
      if (n >= 4) throw e;
      console.warn(`::warning::№${places[i].id} o'tkazib yuborildi: ${e.message}`);
      if (++i >= places.length) { i = 0; round++; }
    }
  }
  const p = places[i];
  const m = p.matnlar[round % p.matnlar.length];

  const imgRes = await fetch(img.url, { headers: { "User-Agent": UA } });
  if (!imgRes.ok) throw new Error(`Rasm yuklanmadi: ${imgRes.status}`);
  const bytes = await imgRes.arrayBuffer();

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
  data.russiaRound = p.id >= places.length ? round + 1 : round; // ro'yxat tugasa — keyingi aylanishda keyingi matn
  saveData();
  console.log(`Rossiya rasmi №${p.id} (${p.ru}), ${(round % p.matnlar.length) + 1}-matn joylandi: ${img.page}`);
}

// ---------- Avtomatik rejim (jadval bo'yicha) ----------
// GitHub jadvali (cron) ba'zan soatlab kechikadi: dekabrda ertalabki post kechasi 23:00–05:00
// da chiqqan, bir kuni test ikki marta chiqib, ertasi kungi test tushib qolgan.
// Shuning uchun workflow har 15 daqiqada ishga tushadi, bu yerda esa hozir nima
// joylanishi kerakligi Toshkent vaqti bo'yicha hal qilinadi. GitHub kuniga atigi 2–3 marta ishga
// tushirishi mumkin, shuning uchun vaqti kelgan hamma post bir yo'la joylanadi va bittasidagi xato
// boshqalarini to'xtatmaydi (19–27-dekabrda rasm xatosi va navbat sabab testlar chiqmay qolgan).
const VAQT = { boshlanish: 8 * 60, sozlar: 9 * 60, russia: 10 * 60, test: 18 * 60, tugash: 23 * 60 };

async function postAuto() {
  const m = minutesNow();
  const soat = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  if (m < VAQT.boshlanish || m >= VAQT.tugash) return console.log(`Hozir ${soat} (Toshkent): tunda post joylanmaydi.`);
  const bugun = today();
  const ishlar = [
    ["Mavzu", postWords, () => m >= VAQT.sozlar && data.lastWordsDate !== bugun],
    ["Rossiya rasmi", postRussia, () => m >= VAQT.russia && data.lastRussiaDate !== bugun],
    // Test faqat bugun mavzu joylangan bo'lsa chiqadi (aks holda kechagi mavzu testi takrorlanardi)
    ["Test", postQuiz, () => m >= VAQT.test && data.lastWordsDate === bugun && data.lastQuizDate !== bugun],
  ];
  let soni = 0;
  for (const [nomi, joyla, vaqtiKeldi] of ishlar) {
    if (!vaqtiKeldi()) continue;
    if (soni++) await sleep(3000);
    try {
      await joyla();
    } catch (e) {
      console.error(`::error::${nomi} joylanmadi: ${e.message}`);
      process.exitCode = 1;
    }
  }
  if (!soni) console.log(`Hozir ${soat} (Toshkent): joylanadigan post yo'q.`);
}

(async () => {
  if (process.argv[2] === "russia-test") {
    // Kanalga yubormasdan, faqat rasm topilishini tekshiradi
    const places = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "russia.json"), "utf8"));
    for (const p of places) {
      try {
        const img = await findCommonsImage(p, 1);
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
