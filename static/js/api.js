/* תקשורת עם השרת המקומי ומטמון "איך זה נשמע" (פונמות). */
(() => {
"use strict";
const S = window.Shira, $ = S.$;
const BASE = location.protocol === "file:" ? "http://127.0.0.1:8765" : "";
const NO_SERVER = location.protocol === "file:"
  ? "יש לפתוח את הכלי דרך http://127.0.0.1:8765 (פתיחה כקובץ נחסמת בשרת)"
  : "אין חיבור לשרת. להריץ start.bat";
async function readJson(response) {
  let data;
  try { data = await response.json(); }
  catch (e) { throw new Error(`תשובה לא תקינה מהשרת (${response.status})`); }
  if (data.error) throw new Error(data.error);
  if (!response.ok) throw new Error(`שגיאת שרת ${response.status}`);
  return data;
}
async function fetchJson(url, options) {
  let response;
  try { response = await fetch(BASE + url, options); }
  catch (e) { throw new Error(NO_SERVER); }
  return readJson(response);
}
const post = (url, body) => fetchJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function waitJob(id, onProgress) {
  let failures = 0;
  for (;;) {
    await new Promise(res => setTimeout(res, 1000));
    let j;
    try {
      const response = await fetch(`${BASE}/api/job/${encodeURIComponent(id)}`);
      j = await response.json();
      failures = 0;
    } catch (e) {
      if (++failures >= 5) throw new Error(NO_SERVER);
      continue;
    }
    if (j.status === "running") { onProgress(`${j.msg} (${Math.round((j.p || 0) * 100)}%)`); continue; }
    if (j.status !== "done") throw new Error(j.msg || j.error || "המשימה נכשלה");
    return j;
  }
}
S.api = { base: BASE, fetch: fetchJson, post, waitJob, NO_SERVER };

// ---------- פונמות ----------
const cache = new Map(), pending = new Set();
let timer = 0;
const options = () => ({ rStyle: $("rStyle").value, havara: $("havara").value, holamLita: $("holamLita").value });
// הקשר מילה (pron.js): הטקסט שנשלח לשרת עשוי להיות תלוי בהברה הקודמת
let context = { textFor: n => n.lyric, list: texts => texts };
const keyOf = (text, final) => { const o = options(); return [o.rStyle, o.havara, o.holamLita, final ? 1 : 0, text].join("|"); };
async function fetchMissing() {
  const want = new Map();
  for (const n of S.song.notes) {
    if (!S.lyrics.isHead(n)) continue;
    const text = context.textFor(n), key = keyOf(text, n.wordEnd === true);
    if (!cache.has(key) && !pending.has(key)) want.set(key, { text: text.trim(), final: n.wordEnd === true });
  }
  const entries = [...want].filter(([, v]) => v.text && v.text !== "-");
  if (!entries.length) return;
  entries.forEach(([k]) => pending.add(k));
  try {
    for (let at = 0; at < entries.length; at += 2000) {
      const part = entries.slice(at, at + 2000);
      const res = await post("/api/phonemes", {
        syllables: part.map(([, v]) => v.text), wordFinal: part.map(([, v]) => v.final), ...options(),
      });
      part.forEach(([k], i) => { if (res.items && res.items[i]) cache.set(k, res.items[i]); });
    }
    S.emit("phonemes");
  } catch (e) {
    // אין שרת: הלבנים מוצגות בלי פונמות, וננסה שוב בשינוי הבא
  } finally {
    entries.forEach(([k]) => pending.delete(k));
  }
}

// פונמות -> כתיב עברי פשוט ("איך זה נשמע")
const CONS = { b: "בּ", v: "ב", g: "ג", d: "ד", hh: "ה", z: "ז", hx: "ח", t: "ט", y: "י", k: "ק", l: "ל", m: "מ", n: "נ",
  s: "ס", p: "פּ", f: "פ", ts: "צ", dx: "ר", rx: "ר", r: "ר", sh: "ש", ch: "צ׳", jh: "ג׳", zh: "ז׳", w: "וו" };
const VOW = { a: "ַ", aa: "ַ", ah: "ַ", eh: "ֶ", ee: "ֵ", e: "ֶ", iy: "ִ", ih: "ִ", ey: "ֵי", ay: "ַי", aw: "ַאוּ" };
const VAV = { oh: "וֹ", oo: "וֹ", ow: "וֹ", uw: "וּ", uu: "וּ", uh: "וּ", oy: "וֹי" };
const FINALS = { "מ": "ם", "נ": "ן", "פ": "ף", "צ": "ץ" };
function plain(phonemes) {
  const list = Array.isArray(phonemes) ? phonemes : String(phonemes || "").trim().split(/\s+/);
  const out = [];
  let open = false;     // יש עיצור שמחכה לתנועה
  for (const p of list) {
    const ph = p.replace(/^.*\//, "");
    if (CONS[ph]) { out.push(CONS[ph]); open = true; }
    else if (VOW[ph] !== undefined || VAV[ph] !== undefined) {
      if (!open) out.push("א");
      out.push(VOW[ph] !== undefined ? VOW[ph] : VAV[ph]);
      open = false;
    } else if (ph) out.push(ph);
  }
  const last = out.length - 1;
  if (last > 0 && FINALS[out[last]]) out[last] = FINALS[out[last]];
  return out.join("");
}
S.phonemes = {
  options, plain,
  vowels: new Set([...Object.keys(VOW), ...Object.keys(VAV)]),
  schedule() { clearTimeout(timer); timer = setTimeout(fetchMissing, 250); },
  // {phonemes, warnings} מהמטמון, או undefined
  info: n => cache.get(keyOf(context.textFor(n), n.wordEnd === true)),
  setContext(hooks) { context = Object.assign({}, context, hooks); },
  async lookup(texts, finals) {
    const res = await post("/api/phonemes", { syllables: context.list(texts, finals), wordFinal: finals, ...options() });
    return res.items;
  },
};
S.on("change", () => S.phonemes.schedule());
})();
