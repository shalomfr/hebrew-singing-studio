/* נקדן חכם: תגי מילים, אפשרויות ניקוד, נעילה, מילון אישי, מקלדת ניקוד ופיזור על התווים.
   חושף window.ShiraNakdan (מקלדת הניקוד, טקסט מוכן לפיזור) לכרטיס התו ולשלב המילים.
   תלוי ב-window.ShiraEditor ובאלמנטים #nakdanPanel, #bulk, #nakdanGenre, #havara, #holamLita, #rStyle. */
(() => {
"use strict";

// ---------- קבועים ----------
const LETTER = /[א-ת]/;
const MARKS_G = /[֑-ׇֽֿׁׂׅׄ]/g;
const VOWEL = /^[ְ-ׇֻ]$/;
const DAGESH = "ּ", SHIN = "ׁ", SIN = "ׂ", HOLAM = "ֹ";
// מילה: אות עברית ואחריה אותיות, ניקוד, גרשיים, ומקף פנימי (רק לפני אות)
const TOKEN = /(\[[^\]]*\])|([א-ת](?:[א-ת֑-ׇֽֿׁׂׅׄ'׳"״]|[-–]+)*)|(\n)|([^\S\n]+)|([^\s\[א-ת]+|\[)/g;

// key, תו, שם, קיצור (event.code, יחד עם Alt)
const KEYS = [
  ["qamats", "ָ", "קמץ", "Digit1"], ["patah", "ַ", "פתח", "Digit2"],
  ["tsere", "ֵ", "צירה", "Digit3"], ["segol", "ֶ", "סגול", "Digit4"],
  ["hiriq", "ִ", "חיריק", "Digit5"], ["holam", HOLAM, "חולם", "Digit6"],
  ["qubuts", "ֻ", "קובוץ", "Digit7"], ["shuruq", DAGESH, "שורוק", "Digit8"],
  ["shva", "ְ", "שווא", "Digit9"], ["dagesh", DAGESH, "דגש / מפיק", "Digit0"],
  ["hsegol", "ֱ", "חטף סגול", "KeyQ"], ["hpatah", "ֲ", "חטף פתח", "KeyW"],
  ["hqamats", "ֳ", "חטף קמץ", "KeyR"], ["qqatan", "ׇ", "קמץ קטן", "KeyA"],
  ["shin", SHIN, "שי״ן ימנית", "KeyX"], ["sin", SIN, "שי״ן שמאלית", "KeyZ"],
].map(([key, ch, name, code]) => ({ key, ch, name, code }));

// ---------- פונקציות טקסט טהורות ----------
const strip = s => s.replace(MARKS_G, "");
const bare = s => strip(s).replace(/[-–]/g, "");
const lettersKey = s => String(s).replace(/[^א-ת]/g, "");
const hasNiqqud = s => /[ְ-ׇּ]/.test(s);
const noHyphen = s => s.replace(/[-–]/g, "");
// ערך במילון: ניקוד, ואחריו (אחרי ~) תיקוני הגייה
const vocOf = v => String(v == null ? "" : v).split("~")[0];

/** צליל התנועה להצגה על המקש, לפי ההברה (הטבלה של hebrew_phonemes). */
function soundOf(key, havara, holamLita) {
  const i = havara === "litai" ? 1 : havara === "chasidi" ? 2 : 0;
  const table = {
    qamats: ["a", "o", "u / o"], qqatan: ["o", "o", "o"], patah: ["a", "a", "a"],
    tsere: ["e", "ey", "ay"], segol: ["e", "e", "e"],
    holam: ["o", holamLita === "oy" ? "oy" : "ey", "oy"],
    qubuts: ["u", "u", "i"], shuruq: ["u", "u", "i"], hiriq: ["i", "i", "i"],
    shva: ["e / –", "e / –", "e / –"], hsegol: ["e", "e", "e"], hpatah: ["a", "a", "a"], hqamats: ["o", "o", "o"],
    dagesh: ["b k p", "b k p · ת=t", "b k p · ת=t"], shin: ["sh", "sh", "sh"], sin: ["s", "s", "s"],
  };
  // בחסידי קמץ הוא u בהברה פתוחה ו-o בסגורה; בליטאי תמיד o
  return table[key] ? table[key][i] : "";
}

/** מפרק מחרוזת ליחידות {base, marks}; ניקוד שהוקלד אחרי גרש עובר לאות שלפניו. */
function units(text) {
  const out = [];
  for (const m of text.matchAll(/([\s\S])([֑-ׇֽֿׁׂׅׄ]*)/g)) {
    const u = { base: m[1], marks: [...m[2]] };
    const prev = out[out.length - 1];
    if (/['׳]/.test(u.base) && u.marks.length && prev) { prev.marks.push(...u.marks); u.marks = []; }
    out.push(u);
  }
  return out;
}
const rank = c => (c === SHIN || c === SIN) ? 0 : c === DAGESH ? 1 : VOWEL.test(c) ? 2 : 3;
const joinUnits = us => us.map(u => u.base + [...new Set(u.marks)].sort((a, b) => rank(a) - rank(b)).join("")).join("");
const letterUnits = us => us.filter(u => LETTER.test(u.base));

/** מפעיל סימן (או "remove") על האות ה-idx. מחזיר {text, idx, note}. */
function applyMark(text, idx, key) {
  const us = units(text), letters = letterUnits(us), u = letters[idx];
  let note = "";
  if (!u) return { text, idx, note: "לא נבחרה אות" };
  const has = c => u.marks.includes(c);
  const drop = test => { u.marks = u.marks.filter(c => !test(c)); };
  const isVowel = c => VOWEL.test(c);
  const def = KEYS.find(k => k.key === key);
  // אות ו' צמודה וללא ניקוד אחרי האות הנבחרת (אם קריאה אפשרית)
  const nextU = us[us.indexOf(u) + 1];
  const bareVav = nextU && nextU.base === "ו" && !nextU.marks.some(c => VOWEL.test(c) || c === DAGESH);

  if (key === "remove") drop(c => isVowel(c) || c === DAGESH || c === SHIN || c === SIN);
  else if (!def) return { text, idx, note };
  else if (key === "shin" || key === "sin") {
    if (u.base !== "ש") return { text, idx, note: "נקודת שין/שׂין רק על ש׳" };
    const on = has(def.ch);
    drop(c => c === SHIN || c === SIN);
    if (!on) u.marks.push(def.ch);
  } else if (key === "dagesh") {
    if (has(DAGESH)) drop(c => c === DAGESH); else u.marks.push(DAGESH);
  } else if (key === "shuruq") {
    if (u.base === "ו") {
      const on = has(DAGESH) && !u.marks.some(isVowel);
      drop(c => isVowel(c) || c === DAGESH);
      if (!on) u.marks.push(DAGESH);
    } else {
      drop(isVowel);
      const next = us[us.indexOf(u) + 1];
      if (next && next.base === "ו" && next.marks.includes(DAGESH)) note = "כבר יש שורוק אחרי האות";
      else if (bareVav) next.marks.push(DAGESH);
      else us.splice(us.indexOf(u) + 1, 0, { base: "ו", marks: [DAGESH] });
      note = note || "השורוק נכתב על ו׳ שאחרי האות";
    }
  } else {
    // תנועה: מחליפה כל תנועה קודמת; לחיצה חוזרת מסירה
    const on = has(def.ch);
    // שורוק הוא תנועה: תנועה אחרת מחליפה גם את הנקודה שלו
    if (u.base === "ו" && has(DAGESH) && !u.marks.some(isVowel)) drop(c => c === DAGESH);
    drop(isVowel);
    if (key === "holam" && u.base !== "ו" && bareVav) {
      if (!on) { nextU.marks.push(HOLAM); note = "חולם מלא: הנקודה על ה-ו׳ שאחרי האות"; }
    } else if (!on) u.marks.push(def.ch);
  }
  return { text: joinUnits(us), idx, note };
}

/** מיקומי המקפים הפנימיים, כמספר האותיות שלפניהם. */
function splitsOf(word) {
  const out = []; let n = 0;
  for (const ch of word) {
    if (LETTER.test(ch)) n++;
    else if ((ch === "-" || ch === "–") && n) out.push(n);
  }
  return out;
}
function withSplits(voc, splits) {
  if (!splits.length) return voc;
  let n = 0;
  const joined = units(noHyphen(voc)).map(u => {
    let pre = "";
    // מקף כפול (מליזמה) מופיע פעמיים ברשימה ונשמר ככזה
    if (LETTER.test(u.base)) { pre = "-".repeat(splits.filter(s => s === n).length); n++; }
    return pre + joinUnits([u]);
  }).join("");
  // מקף בסוף המילה (המילה ממשיכה בשורה או בתו הבא)
  return joined + "-".repeat(splits.filter(s => s >= n).length);
}

function parseText(text) {
  const out = [];
  for (const m of text.replace(/\r\n?/g, "\n").replace(/־/g, " ־ ").matchAll(TOKEN)) {
    if (m[2]) out.push({ type: "word", text: m[2], options: [], ambiguous: false, source: "", locked: false, edited: false, auto: false });
    else out.push({ type: m[1] ? "raw" : m[3] ? "nl" : m[4] ? "sp" : "lit", text: m[0] });
  }
  return out;
}
const serialize = toks => toks.map(t => t.text).join("").replace(/ ?־ ?/g, "־");
const wordsOf = toks => toks.filter(t => t.type === "word");

/** מעביר מצב (אפשרויות, נעילה) ממילים ישנות לחדשות לפי רצף משותף ארוך של אותיות. */
function carryState(oldWords, newWords) {
  const a = oldWords.map(w => lettersKey(w.text)), b = newWords.map(w => lettersKey(w.text));
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      const o = oldWords[i++], n = newWords[j++];
      Object.assign(n, { options: o.options, ambiguous: o.ambiguous, source: o.source, locked: o.locked, edited: o.edited, auto: o.auto });
      if (noHyphen(o.text) !== noHyphen(n.text)) {
        n.auto = false;
        // שינוי ניקוד ידני בתיבה מגן על המילה; הסרת כל הניקוד משחררת אותה
        n.edited = hasNiqqud(n.text);
        if (!n.edited) n.locked = false;
      }
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
}

/** משייך תוצאות שרת לתגים לפי האותיות (לא לפי אינדקס). מחזיר [[word, result]]. */
function alignResults(words, results) {
  const pairs = []; let j = 0;
  for (const r of results) {
    const key = lettersKey(r.original);
    for (let i = j; i < Math.min(words.length, j + 12); i++) {
      if (lettersKey(words[i].text) === key) { pairs.push([words[i], r]); j = i + 1; break; }
    }
  }
  return pairs;
}

const pure = { applyMark, splitsOf, withSplits, parseText, serialize, carryState, alignResults, soundOf, units, lettersKey, vocOf };
if (typeof module !== "undefined" && module.exports) { module.exports = pure; return; }

// ---------- ממשק ----------
function init() {
const panel = document.getElementById("nakdanPanel");
const ed = window.ShiraEditor;
const bulk = document.getElementById("bulk");
if (!panel || !ed || !bulk) { console.error("נקדן: חסר nakdanPanel / bulk / ShiraEditor"); return; }

const val = (id, def) => (document.getElementById(id) || {}).value || def;
const opts = () => Object.assign(
  { rStyle: val("rStyle", "rolled"), havara: val("havara", "sefaradi"), holamLita: val("holamLita", "ey") },
  ed.getPhonemeOptions ? ed.getPhonemeOptions() : {});

function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) e[k] = v;
    else if (k.startsWith("data-") || k.startsWith("aria-") || k === "dir") e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...kids.filter(k => k != null && k !== false));
  return e;
}
const btn = (text, onclick, props) => el("button", Object.assign({ type: "button", textContent: text, onclick }, props));

async function api(path, body) {
  let res;
  try {
    res = await fetch((ed.apiBase || "") + path, body === undefined ? undefined :
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error(location.protocol === "file:" ?
      "פתיחה כקובץ אינה נתמכת — להריץ start.bat ולפתוח http://127.0.0.1:8765" : "אין חיבור לשרת. להריץ start.bat");
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* תגובה שאינה JSON */ }
  if (!res.ok || !data || data.error) throw new Error((data && data.error) || `שגיאת שרת ${res.status}`);
  return data;
}

const pron = () => (window.Shira && window.Shira.pron) || null;
const plainKey = text => bare(String(text)).replace(/׳/g, "'").replace(/״/g, '"').replace(/[.,;:!?()]/g, "");

// ---------- הברות ופונמות (עם מטמון ואיחוד בקשות) ----------
const splitCache = new Map(), phCache = new Map();
let queue = [], queueTimer = 0;

function syllables(word) {
  if (/[-–]/.test(word)) return Promise.resolve(word.split(/[-–]/).filter(Boolean));
  if (!splitCache.has(word)) {
    const p = api("/api/split", { word }).then(r => (r.syllables && r.syllables.length ? r.syllables : [word]));
    p.catch(() => splitCache.delete(word));
    splitCache.set(word, p);
  }
  return splitCache.get(word);
}

function flushQueue() {
  const batch = queue; queue = []; queueTimer = 0;
  const groups = new Map();
  for (const q of batch) {
    const k = JSON.stringify(q.o);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(q);
  }
  for (const list of groups.values()) {
    const syl = list.flatMap(q => q.syl), wordFinal = list.flatMap(q => q.finals);
    api("/api/phonemes", Object.assign({ syllables: syl, wordFinal }, list[0].o)).then(r => {
      let at = 0;
      for (const q of list) {
        const items = r.items.slice(at, at += q.syl.length);
        q.resolve({
          text: items.map(i => Array.isArray(i.phonemes) ? i.phonemes.join(" ") : i.phonemes).join(" · "),
          warnings: [...new Set(items.flatMap(i => i.warnings || []))],
        });
      }
    }).catch(err => list.forEach(q => q.reject(err)));
  }
}

/** פונמות של מילה שלמה (או הברה בודדת כשמעבירים final). */
function phonemes(text, final) {
  const o = opts(), single = final !== undefined;
  const entry = single ? "" : dictionary[plainKey(text)] || "";
  const key = JSON.stringify([text, single ? !!final : null, o, entry]);
  if (!phCache.has(key)) {
    const p = (single ? Promise.resolve([text]) : syllables(text)).then(list => {
      const syl = list.filter(s => s.trim() && s.trim() !== "-");
      if (!syl.length) return { text: "", warnings: [] };
      const finals = syl.map((_, i) => single ? !!final : i === syl.length - 1);
      // הקשר מילה (שווא בהברה אמצעית) ותיקוני הגייה מהמילון
      const P = pron();
      const send = P ? P.withContext(syl, finals) : syl.slice();
      const fixed = P && !single ? P.entryPh(entry, syl, o.havara) : null;
      if (fixed) fixed.forEach((ph, i) => { if (ph) send[i] = `[${ph}]`; });
      return new Promise((resolve, reject) => {
        queue.push({ syl: send, finals, o, resolve, reject });
        if (!queueTimer) queueTimer = setTimeout(flushQueue, 60);
      });
    });
    p.catch(() => phCache.delete(key));
    phCache.set(key, p);
    if (phCache.size > 600) phCache.delete(phCache.keys().next().value);
  }
  return phCache.get(key);
}

function phSpan(text, final, warnBox) {
  const s = el("span", { className: "nk-ph", dir: "ltr", textContent: "…" });
  phonemes(text, final).then(r => {
    // במצב רגיל: כתיב עברי פשוט; במתקדם: הפונמות עצמן
    const S = window.Shira, plain = S && !S.mode.advanced;
    s.dir = plain ? "rtl" : "ltr";
    s.textContent = !r.text ? "" : plain ? "נשמע: " + r.text.split(" · ").map(S.phonemes.plain).join("־") : `[${r.text}]`;
    if (warnBox) warnBox.textContent = r.warnings.join(" · ");
  }).catch(err => { s.textContent = "—"; if (warnBox) warnBox.textContent = err.message; });
  return s;
}

// ---------- מקלדת ניקוד (משותפת) ----------
/** model: {get(), set(text, letterIdx), idx, final}. מחזיר {root, refresh, press, move, onKey}. */
function createKeyboard(model, withPreview) {
  const letters = el("div", { className: "nk-letters", dir: "rtl" });
  const preview = el("div", { className: "nk-preview" });
  const note = el("div", { className: "nk-note", "aria-live": "polite" });
  const grid = el("div", { className: "nk-keys" });
  const root = el("div", { className: "nk-kb" }, letters, withPreview ? preview : null, grid, note);
  // לחיצה על המקלדת לא גונבת מיקוד מתיבת הטקסט
  root.addEventListener("mousedown", e => e.preventDefault());

  function refresh(focusLetter) {
    const text = model.get(), raw = text.trim().startsWith("[");
    const ls = raw ? [] : letterUnits(units(text));
    model.idx = Math.max(0, Math.min(model.idx, ls.length - 1));
    letters.replaceChildren(...ls.map((u, i) => btn(joinUnits([u]), () => { model.idx = i; refresh(true); if (model.picked) model.picked(i); },
      { className: "nk-letter" + (i === model.idx ? " on" : ""), "aria-pressed": String(i === model.idx) })));
    if (focusLetter && root.contains(document.activeElement)) letters.children[model.idx]?.focus();
    const o = opts(), cur = ls[model.idx];
    grid.replaceChildren(...KEYS.map(k => {
      const glyph = k.key === "shuruq" ? "וּ" : (k.key === "shin" || k.key === "sin" ? "ש" : "◌") + k.ch;
      const shortcut = "Alt+" + k.code.replace(/Digit|Key/, "");
      const b = btn("", () => press(k.key), { className: "nk-key", title: `${k.name} (${shortcut})`, "aria-label": k.name });
      b.append(el("b", { textContent: glyph }), el("small", { textContent: soundOf(k.key, o.havara, o.holamLita), dir: "ltr" }),
        el("i", { textContent: k.name }));
      b.disabled = !cur || ((k.key === "shin" || k.key === "sin") && cur.base !== "ש");
      if (cur && k.key !== "shuruq" && cur.marks.includes(k.ch)) b.classList.add("on");
      return b;
    }), btn("הסר ניקוד", () => press("remove"), { className: "nk-key nk-remove", title: "הסרת הניקוד מהאות (Alt+Backspace)", disabled: !cur }));
    if (withPreview) {
      const warn = el("span", { className: "nk-warn" });
      preview.replaceChildren(...(text.trim() ? [phSpan(text.trim(), model.final ? model.final() : undefined, warn), warn] : []));
    }
  }
  function press(key) {
    const r = applyMark(model.get(), model.idx, key);
    if (r.text !== model.get()) model.set(r.text, r.idx);
    refresh(true);
    note.textContent = r.note;
  }
  function move(step) { model.idx += step; refresh(true); if (model.picked) model.picked(model.idx); }
  /** קיצורים: needAlt בתוך תיבת טקסט; מחוצה לה אפשר גם בלי Alt. */
  function onKey(e, needAlt) {
    if (e.ctrlKey || e.metaKey || (needAlt && !e.altKey)) return false;
    const k = KEYS.find(x => x.code === e.code);
    if (k) press(k.key);
    else if (e.code === "Backspace" || (!needAlt && e.code === "Delete")) press("remove");
    else if (!needAlt && e.code === "ArrowLeft") move(1);
    else if (!needAlt && e.code === "ArrowRight") move(-1);
    else return false;
    e.preventDefault();
    return true;
  }
  return { root, refresh, press, move, onKey };
}

/** מתאם בין מקלדת הניקוד לתיבת טקסט: האות הפעילה היא זו שלפני הסמן. */
function bindInput(input, extra, withPreview = true) {
  const model = Object.assign({
    idx: 0,
    get: () => input.value,
    set(text, idx) {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      model.picked(idx);
    },
    picked(idx) {
      let n = -1, pos = 0;
      for (const u of units(input.value)) {
        if (LETTER.test(u.base)) n++;
        if (n > idx) break;
        pos += u.base.length + u.marks.length;
      }
      input.setSelectionRange(pos, pos);
    },
  }, extra);
  const kb = createKeyboard(model, withPreview);
  const fromCaret = () => {
    const s = input.selectionStart, e = input.selectionEnd;
    const before = lettersKey(input.value.slice(0, s)).length;
    model.idx = s === e ? Math.max(0, before - 1) : before;
    kb.refresh();
  };
  const keydown = ev => kb.onKey(ev, true);
  const events = ["input", "keyup", "mouseup"];
  const update = ev => { if (ev.type !== "keyup" || /^(Arrow|Home|End)/.test(ev.code) || ev.key.length === 1) fromCaret(); };
  input.addEventListener("keydown", keydown);
  events.forEach(n => input.addEventListener(n, update));
  // בפתיחה: כשכל הטקסט מסומן מתחילים מהאות הראשונה
  fromCaret();
  kb.sync = fromCaret;
  kb.dispose = () => { input.removeEventListener("keydown", keydown); events.forEach(n => input.removeEventListener(n, update)); };
  return kb;
}

// ---------- מצב ----------
let tokens = [], lastText = null, selected = null, busy = false, dictionary = {};

function sync() {
  const restore = !!bulk.dataset.restore;
  if (bulk.value === lastText && !restore) return false;
  const next = parseText(bulk.value);
  carryState(wordsOf(tokens), wordsOf(next));
  const at = selected ? wordsOf(tokens).indexOf(selected) : -1;
  tokens = next; lastText = bulk.value;
  if (restore) loadFlags();
  const w = wordsOf(tokens);
  selected = at >= 0 ? w[Math.min(at, w.length - 1)] || null : null;
  render();
  return true;
}
// מצב המילים (נעולה / ערוכה / ניקוד אוטומטי) נשמר על התיבה, והעורך שומר אותו עם הפרויקט
function saveFlags() {
  const flags = JSON.stringify(wordsOf(tokens).map(w => (w.locked ? 1 : 0) | (w.edited ? 2 : 0) | (w.auto ? 4 : 0)));
  if (bulk.dataset.flags === flags) return;
  bulk.dataset.flags = flags;
  bulk.dispatchEvent(new Event("nk-state"));
}
function loadFlags() {
  delete bulk.dataset.restore;
  let flags = [];
  try { flags = JSON.parse(bulk.dataset.flags || "[]"); } catch (e) { /* מצב פגום */ }
  wordsOf(tokens).forEach((w, i) => { w.locked = !!(flags[i] & 1); w.edited = !!(flags[i] & 2); w.auto = !!(flags[i] & 4); });
}
function writeBulk() {
  bulk.value = lastText = serialize(tokens);
  bulk.dispatchEvent(new Event("input", { bubbles: true }));
}

// ---------- מבנה הלוח ----------
const status = el("div", { className: "nk-status", role: "status" });
const say = (msg, isError) => { status.textContent = msg; status.classList.toggle("error", !!isError); };
const btnVoc = btn("לנקד", () => vocalize(), { className: "primary" });
const btnDist = btn("לפזר על התווים", () => distribute(), { className: "adv" });
const btnNext = btn("בדיקת מילים מסופקות", () => startReview(), { className: "nk-next", title: "עוברים אחת-אחת על המילים שיש להן כמה אפשרויות ניקוד" });
const chips = el("div", { className: "nk-chips" });
const editor = el("div", { className: "nk-editor" });
const dictList = el("div", { className: "nk-dictlist" });
const dictCount = el("span", { textContent: "" });
const dictWord = el("input", { type: "text", dir: "rtl", placeholder: "מילה בלי ניקוד", "aria-label": "מילה בלי ניקוד" });
const dictVoc = el("input", { type: "text", dir: "rtl", placeholder: "אותה מילה מנוקדת", "aria-label": "מילה מנוקדת" });
const dictKbHost = el("div");
let dictKb = null;
const dictBox = el("details", { className: "nk-dict" },
  el("summary", {}, "המילון שלי ", dictCount),
  el("div", { className: "nk-row" }, dictWord, dictVoc, btn("הוסף / עדכן", () => addToDictionary())),
  dictKbHost, dictList);

panel.classList.add("nk-panel");
panel.replaceChildren(
  el("div", { className: "nk-row" }, btnVoc,
    btnNext, btnDist),
  status, chips, editor, dictBox);

// מקשים בתוך הלוח לא מפעילים את קיצורי העורך (ניגון / מחיקת תו)
panel.addEventListener("keydown", e => {
  const undoKey = (e.ctrlKey || e.metaKey) && (e.code === "KeyZ" || e.code === "KeyY");
  if (!undoKey || e.target.matches("textarea, input:not([type=checkbox])")) e.stopPropagation();
});

// ---------- תגי מילים ----------
function chipClass(w) {
  return "nk-chip" + (w.ambiguous ? " ambiguous" : "") + (w.locked || w.edited ? " protected" : "") +
    (w === selected ? " on" : "") + (w.source === "dict" ? " dict" : "");
}
function render(focus) {
  saveFlags();
  const doubts = wordsOf(tokens).filter(doubtful).length;
  btnNext.textContent = "בדיקת מילים מסופקות" + (doubts ? ` (${doubts})` : "");
  const lines = [el("div", { className: "nk-line" })];
  for (const t of tokens) {
    const line = lines[lines.length - 1];
    if (t.type === "nl") lines.push(el("div", { className: "nk-line" }));
    else if (t.type === "word") {
      const title = [t.ambiguous && "יש כמה אפשרויות ניקוד", t.locked && "נעולה", t.edited && "נערכה ידנית",
        t.source === "dict" && "מהמילון שלי"].filter(Boolean).join(" · ");
      line.append(btn((t.locked ? "" : t.edited ? "✎ " : "") + t.text, () => { selected = t; render("chip"); },
        { className: chipClass(t), title, "aria-pressed": String(t === selected) }));
    } else if (t.type === "raw" || (t.type === "lit" && /^[-–—]+$/.test(t.text))) {
      line.append(el("span", { className: "nk-lit", textContent: t.text, dir: "ltr" }));
    }
  }
  chips.replaceChildren(...lines.filter(l => l.childElementCount));
  renderEditor();
  if (focus === "chip") chips.querySelector(".nk-chip.on")?.focus();
}

// ---------- עורך המילה הנבחרת ----------
let wordKb = null, lockBtn = null;
function setWord(w, text) {
  w.text = text; w.edited = true;
  writeBulk(); render();
}
function renderEditor() {
  const w = selected;
  if (!w || !tokens.includes(w)) { editor.replaceChildren(); wordKb = null; return; }
  const model = {
    idx: wordKb && wordKb.word === w ? wordKb.model.idx : 0,
    get: () => w.text,
    set(text) {
      w.text = text; w.edited = true;
      writeBulk(); saveFlags();
      // עדכון חי בלי לבנות מחדש את המקלדת
      const chip = chips.querySelector(".nk-chip.on");
      if (chip) { chip.textContent = (w.locked ? "" : "✎ ") + w.text; chip.className = chipClass(w); }
      lockBtn.textContent = "שחרר";
      editor.querySelectorAll(".nk-option").forEach((b, i) => b.classList.toggle("on", noHyphen(w.options[i]) === noHyphen(w.text)));
      showPh();
    },
  };
  wordKb = createKeyboard(model, false);
  wordKb.word = w; wordKb.model = model;

  const warn = el("div", { className: "nk-warn" });
  const phLine = el("div", { className: "nk-current" });
  const showPh = () => phLine.replaceChildren(el("b", { textContent: w.text }), phSpan(w.text, undefined, warn));
  showPh();

  const options = el("div", { className: "nk-options" }, ...w.options.map(o =>
    el("button", { type: "button", className: "nk-option" + (noHyphen(w.text) === noHyphen(o) ? " on" : ""),
      onclick: () => setWord(w, withSplits(o, splitsOf(w.text))) },
      el("b", { textContent: o }), phSpan(withSplits(o, splitsOf(w.text))))));

  lockBtn = btn(w.locked || w.edited ? "שחרר" : "נעל", () => {
    if (w.locked || w.edited) { w.locked = false; w.edited = false; } else w.locked = true;
    render();
  }, { title: "מילה נעולה או ערוכה לא משתנה בניקוד חוזר" });
  const hear = btn("השמע את המילה", () => hearWord(w), { className: "nk-hear", title: "המחשב שר את המילה בקול הנבחר" });
  const sylBox = el("div", { className: "nk-syls" });
  renderSyllables(w, sylBox);
  const actions = el("div", { className: "nk-row" }, hear, lockBtn,
    btn("שמור במילון שלי", () => saveWord(bare(w.text), noHyphen(w.text), w)),
    btn("ניקוד אוטומטי", () => { if (w.options.length) { w.text = withSplits(w.options[0], splitsOf(w.text)); w.locked = w.edited = false; w.auto = true; writeBulk(); render(); } },
      { disabled: !w.options.length, title: "חזרה לאפשרות הראשונה" }),
    btn("סגור", () => { selected = null; render(); }));

  const bar = reviewBar(w);
  editor.replaceChildren(
    ...(bar ? [bar] : []),
    phLine, warn,
    w.options.length ? options : el("div", { className: "nk-note", textContent: "אין עדיין אפשרויות — ללחוץ 'נקד'" }),
    sylBox,
    el("div", { className: "nk-note", textContent: "בוחרים אות ולוחצים על סימן (מקשים: 1–0, Q W R A X Z, חצים, Backspace)" }),
    wordKb.root, actions);
  wordKb.refresh();
}
// קיצורי ניקוד כשהמיקוד על תג מילה או בתוך עורך המילה
for (const box of [chips, editor]) box.addEventListener("keydown", e => { if (wordKb) wordKb.onKey(e, e.altKey); });

// ---------- הברות המילה: פיצול, איחוד, השמעה ותיקון צליל ----------
let fixing = null;     // {word, index}: ההברה שעורכים את הצליל שלה
const sylList = text => text.split(/[-–]/).filter(Boolean);
const wordSyllables = w => syllables(w.text.replace(/[.,;:!?()]/g, ""));

function resplit(w, splits) {
  if (!splits.length) { say("מילה שלמה על תו אחד: מאחדים בכרטיס התו, בלשונית המנגינה", true); return; }
  fixing = null;
  w.text = withSplits(noHyphen(w.text), splits.sort((a, b) => a - b));
  writeBulk(); render();
}
async function hearWord(w, only) {
  const P = pron();
  if (!P) return;
  try {
    const list = await wordSyllables(w);
    const fixed = P.entryPh(dictionary[plainKey(w.text)], list, opts().havara) || [];
    await P.hear(list, fixed, only);
  } catch (err) { say("לא הצלחתי להשמיע: " + err.message, true); }
}
async function renderSyllables(w, box) {
  if (!LETTER.test(w.text)) return;
  let base;
  try { base = /[-–]/.test(w.text) ? w.text : (await wordSyllables(w)).join("-"); }
  catch (err) { box.replaceChildren(el("span", { className: "nk-note", textContent: err.message })); return; }
  const list = sylList(base), splits = splitsOf(base);
  const row = el("div", { className: "nk-sylrow", dir: "rtl" });
  let before = 0;
  list.forEach((syl, i) => {
    const at = before;
    if (i) row.append(btn("+", () => resplit(w, splits.filter(s => s !== at)), { className: "nk-merge", title: "איחוד שתי ההברות", "aria-label": "איחוד הברות" }));
    const letters = [];
    for (const u of units(syl)) {
      if (LETTER.test(u.base) || !letters.length) letters.push(joinUnits([u]));
      else letters[letters.length - 1] += joinUnits([u]);
    }
    const text = el("span", { className: "nk-syltext" });
    letters.forEach((c, k) => {
      if (k) text.append(btn("✂", () => resplit(w, splits.concat(at + k)), { className: "nk-cut", title: "פיצול כאן", "aria-label": "פיצול הברה" }));
      text.append(el("b", { textContent: c }));
    });
    const on = !!fixing && fixing.word === w && fixing.index === i;
    row.append(el("span", { className: "nk-syl" + (on ? " on" : "") }, text, el("span", { className: "nk-sylacts" },
      btn("לשמוע", () => hearWord(w, i), { className: "nk-hearsyl", title: "השמעת ההברה", "aria-label": "השמעת ההברה" }),
      btn("תקן צליל", () => { fixing = on ? null : { word: w, index: i }; renderEditor(); }, { className: "nk-fix" }))));
    before += lettersKey(syl).length;
  });
  const host = el("div");
  box.replaceChildren(el("div", { className: "nk-note", textContent: "הברות (תו לכל אחת): ✂ מפצל, + מאחד" }), row, host);
  if (fixing && fixing.word === w && list[fixing.index] !== undefined) renderFixer(w, list, fixing.index, host);
}
async function renderFixer(w, list, i, host) {
  const P = pron();
  if (!P) return;
  try {
    const havara = opts().havara;
    const items = await P.lookup(list, list.map((_, k) => k === list.length - 1));
    const auto = ((items[i] && items[i].phonemes) || "").split(/\s+/).filter(Boolean);
    const fixed = (P.entryPh(dictionary[plainKey(w.text)], list, havara) || [])[i];
    const now = fixed ? fixed.split(/\s+/) : auto;
    const save = async phon => {
      const key = plainKey(w.text);
      const ph = phon.join(" ") === auto.join(" ") ? "" : phon.join(" ");
      const value = P.buildValue(list, i, ph, havara, dictionary[key]);
      w.text = list.join("-"); w.edited = true;
      writeBulk();
      await saveWord(key, value, w);
    };
    host.replaceChildren(
      el("div", { className: "nk-note", textContent: "התיקון נשמר במילון שלי ויחול כשתשימו את המילה על התווים" }),
      P.soundEditor({ syllable: list[i], phonemes: now, auto, onChange: save }));
  } catch (err) { host.replaceChildren(el("div", { className: "nk-note", textContent: err.message })); }
}

// ---------- בדיקת המילים המסופקות אחת-אחת ----------
let review = null;     // {words, at}
const doubtful = w => w.ambiguous && !w.locked && !w.edited;
function reviewGo(at, step = 1) {
  if (!review) return;
  fixing = null;
  const words = wordsOf(tokens);
  while (review.words[at] && !words.includes(review.words[at])) at += step;     // מילה שנמחקה מהטקסט
  if (!review.words[at]) { review = null; selected = null; render(); say("עברתם על כל המילים המסופקות"); return; }
  review.at = at;
  selected = review.words[at];
  render("chip");
}
function startReview() {
  sync();
  const list = wordsOf(tokens).filter(doubtful);
  if (!list.length) { review = null; say("אין מילים מסופקות (ללחוץ 'נקד' כדי לבדוק)"); return; }
  review = { words: list, at: 0 };
  reviewGo(0);
}
function reviewBar(w) {
  if (!review || review.words[review.at] !== w) return null;
  return el("div", { className: "nk-review" },
    el("b", { textContent: `מילה ${review.at + 1} מתוך ${review.words.length} — בחרו ניקוד ואשרו` }),
    btn("נכון, הבאה", () => { w.locked = true; reviewGo(review.at + 1); }, { className: "primary nk-ok" }),
    btn("הקודמת", () => reviewGo(review.at - 1, -1), { disabled: !review.at }),
    btn("דלג", () => reviewGo(review.at + 1)),
    btn("סיום", () => { review = null; render(); }));
}

// ---------- ניקוד ----------
async function vocalize() {
  if (busy) return;
  sync();
  const words = wordsOf(tokens);
  if (!words.length) { say("אין טקסט בתיבה לניקוד", true); return; }
  // ניקוד אוטומטי קודם מוסר ומנוקד מחדש; ניקוד שהמשתמש כתב נשלח כמו שהוא כדי להישמר
  const text = tokens.map(t => t.type === "nl" ? "\n" : t.type === "word" ? (t.auto ? bare(t.text) : noHyphen(t.text)) + " " : "")
    .join("").split("\n").map(l => l.trim()).filter(Boolean).join("\n");
  busy = true; btnVoc.disabled = btnDist.disabled = true;
  say("מנקד…");
  try {
    const r = await api("/api/nakdan/words", { text, genre: val("nakdanGenre", "rabbinic") });
    sync(); // ייתכן שהטקסט נערך בזמן ההמתנה
    const now = wordsOf(tokens), pairs = alignResults(now, r.words || []);
    let kept = 0;
    review = null; fixing = null;
    for (const [w, res] of pairs) {
      res.best = vocOf(res.best);
      res.options = [...new Set((res.options || []).map(vocOf))];
      w.options = res.options; w.ambiguous = !!res.ambiguous;
      if (w.locked || w.edited) { kept++; continue; }
      w.source = res.source || "";
      const mine = hasNiqqud(w.text) && !w.auto;
      if (res.best) {
        const next = withSplits(res.best, splitsOf(w.text));
        w.auto = !mine;
        w.text = next;
      }
    }
    writeBulk(); render();
    const amb = pairs.filter(([w]) => w.ambiguous && !w.locked && !w.edited).length;
    say([`נוקדו ${pairs.length - kept} מילים`, kept && `${kept} נעולות נשמרו`, amb && `${amb} עם כמה אפשרויות (מסומנות)`,
      now.length > pairs.length && `${now.length - pairs.length} מילים לא זוהו בתשובה`, ...(r.warnings || [])].filter(Boolean).join(" · "));
  } catch (err) {
    say("שגיאת ניקוד: " + err.message, true);
    return err; // buildText מדווח הלאה, כדי שהמשתמש יראה גם אחרי המעבר ללשונית אחרת
  } finally {
    busy = false; btnVoc.disabled = btnDist.disabled = false;
  }
}

// ---------- פיזור על התווים ----------
async function distribute() {
  if (busy) return;
  sync();
  if (!tokens.some(t => t.type === "word" || t.type === "raw")) { say("אין מילים לפיזור", true); return; }
  if (typeof ed.distributeText !== "function") { say("העורך אינו תומך בפיזור (חסר distributeText)", true); return; }
  busy = true; btnVoc.disabled = btnDist.disabled = true;
  say("מפצל להברות…");
  const snapshot = tokens.slice();
  try {
    const text = await splitText(snapshot);
    ed.distributeText(text);
    const bareCount = wordsOf(snapshot).filter(w => !hasNiqqud(w.text)).length;
    say("המילים פוזרו על התווים" + (bareCount ? ` · שים לב: ${bareCount} מילים בלי ניקוד` : ""));
  } catch (err) {
    say("שגיאה בפיזור: " + err.message, true);
  } finally {
    busy = false; btnVoc.disabled = btnDist.disabled = false;
  }
}

// ---------- מילון אישי ----------
function renderDictionary() {
  const entries = Object.entries(dictionary).sort((a, b) => a[0].localeCompare(b[0], "he"));
  dictCount.textContent = `(${entries.length})`;
  dictList.replaceChildren(...entries.map(([plain, value]) => {
    const voc = vocOf(value), fixed = value.length > voc.length + 1;
    return el("div", { className: "nk-entry" },
      el("span", { textContent: plain }),
      el("b", { textContent: voc + (fixed ? " •" : ""), title: fixed ? "כולל תיקון הגייה" : "" }),
      btn("ערוך", () => { dictWord.value = plain; dictVoc.value = voc; dictVoc.focus(); dictKb?.refresh(); }),
      fixed ? btn("בטל הגייה", () => saveWord(plain, voc + "~"), { title: "הניקוד נשאר, תיקון ההגייה נמחק" }) : el("span"),
      btn("מחק", () => saveWord(plain, "")));
  }));
  if (!entries.length) dictList.append(el("div", { className: "nk-note", textContent: "המילון ריק" }));
}
async function loadDictionary() {
  try { dictionary = (await api("/api/dictionary")).words || {}; renderDictionary(); }
  catch (err) { dictCount.textContent = "(לא נטען)"; }
}
async function saveWord(plain, vocalized, word) {
  if (!plain) return false;
  if (word && !hasNiqqud(vocalized)) { say("אין ניקוד לשמור — לנקד קודם", true); return false; }
  try {
    await api("/api/dictionary", { word: plain, vocalized });
    // השרת עשוי לשמור תיקון הגייה קיים, ולכן קוראים את הערך השמור
    await loadDictionary();
    if (vocalized && word) word.source = "dict";
    render();
    say(vocalized ? `'${vocOf(vocalized)}' נשמר במילון` : `'${plain}' נמחק מהמילון`);
    return true;
  } catch (err) {
    say("שגיאת מילון: " + err.message, true);
    return false;
  }
}
async function addToDictionary() {
  const voc = noHyphen(dictVoc.value.trim()), plain = bare(dictWord.value.trim() || voc);
  if (!voc || lettersKey(plain) !== lettersKey(voc)) { say("המילה המנוקדת צריכה להכיל את אותן אותיות", true); return; }
  if (await saveWord(plain, voc)) { dictWord.value = dictVoc.value = ""; dictKb?.refresh(); }
}
dictVoc.addEventListener("focus", () => {
  if (dictKb) return;
  dictKb = bindInput(dictVoc);
  dictKbHost.replaceChildren(dictKb.root);
});

// ---------- טקסט מוכן ללבנים ----------
// מנקד את מה שעוד לא נוקד ומחזיר טקסט מפוצל להברות
async function buildText() {
  sync();
  const failed = wordsOf(tokens).some(w => !hasNiqqud(w.text)) && await vocalize();
  if (failed) throw failed;
  sync();
  return splitText(tokens.slice());
}
async function splitText(list) {
  const parts = await Promise.all(list.map(t => {
    // מילה שפוצלה ידנית נשלחת כמו שהיא, כדי שמקף כפול (מליזמה) לא יאבד
    if (t.type === "word") return /[-–]/.test(t.text) ? t.text : syllables(t.text).then(s => s.join("-"));
    if (t.type === "nl") return "\n";
    if (t.type === "raw") return t.text;
    if (t.type === "lit" && /^([-–—]+|·)$/.test(t.text)) return t.text === "·" ? "·" : "-";
    return null; // רווחים ופיסוק
  }));
  return parts.filter(p => p !== null).join(" ").replace(/ *\n */g, "\n").trim();
}
// בוחר את המילה המסופקת הבאה (אחרי הנבחרת, בסיבוב)
function nextDoubtful() {
  sync();
  const words = wordsOf(tokens), from = words.indexOf(selected) + 1;
  const order = words.slice(from).concat(words.slice(0, from));
  const next = order.find(w => w.ambiguous && !w.locked && !w.edited);
  if (!next) { say("אין מילים מסופקות (ללחוץ 'נקד' כדי לבדוק)"); return; }
  selected = next;
  render("chip");
}

// ---------- אירועים כלליים ----------
// טעינת פרויקט מעדכנת את התגים מיד
if (ed.on) {
  ed.on("load", () => sync());
  ed.on("mode", () => { renderEditor(); });
}
let inputTimer = 0;
bulk.addEventListener("input", () => { clearTimeout(inputTimer); inputTimer = setTimeout(sync, 250); });
// התיבה משתנה גם מקוד (למשל 'שלוף מילים מהתווים') בלי אירוע input
setInterval(() => { if (!busy && document.activeElement !== bulk) sync(); }, 700);
for (const id of ["havara", "holamLita", "rStyle"]) {
  // setTimeout: לאפשר למטפלים של העורך לעדכן קודם את getPhonemeOptions
  document.getElementById(id)?.addEventListener("change", () => setTimeout(() => {
    renderEditor(); dictKb?.refresh();
  }));
}

window.ShiraNakdan = Object.assign({ createKeyboard, bindInput, buildText, vocalize, nextDoubtful, startReview,
  reloadDictionary: loadDictionary, getDictionary: () => dictionary }, pure);
sync();
loadDictionary();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
})();
