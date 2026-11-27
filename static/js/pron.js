/* pron.js — הגייה: הקשר מילה לשווא, עורך צלילים (שווא נע/נח, קמץ, כל צליל), תיקוני הגייה
   במילון האישי, השמעת מילה/הברה, ומעבר אחת-אחת על המילים המסופקות שעל הלבנים.
   נרשם דרך window.Shira בלבד (ראו static/ARCH.md); הקוד רץ לפני ההפעלה. */
(() => {
"use strict";
const S = window.Shira;
if (!S) return;
const $ = S.$, el = S.el, song = S.song, L = S.lyrics;
const SHVA = "ְ";
const N = () => window.ShiraNakdan;
const strip = s => String(s).replace(/[֑-ׇֽֿׁׂׅׄ]/g, "");
const nfd = s => String(s).normalize("NFD");
const plainKey = s => strip(s).replace(/[-–.,;:!?()]/g, "").replace(/׳/g, "'").replace(/״/g, '"');
const split = s => String(s || "").trim().split(/\s+/).filter(Boolean);
const havaraNow = () => S.phonemes.options().havara;

// ---------- הקשר מילה: "{ההברה הקודמת}ההברה" ----------
// רק הברה שמתחילה בשווא ואינה ראשונה במילה נשמעת אחרת בגלל מקומה
const startsWithShva = s => /^[א-ת][֑-ׇ'׳]*/.test(s) && s.match(/^[א-ת][֑-ׇ'׳]*/)[0].includes(SHVA);
// שרת ישן (לפני הפעלה מחדש) לא מבין את הסימון, ולכן בודקים פעם אחת
let contextOk = false;
const withContext = (texts, finals) => texts.map((t, i) =>
  contextOk && i && !(finals && finals[i - 1]) && startsWithShva(t) && !/[\[{]/.test(texts[i - 1]) ? `{${texts[i - 1]}}${t}` : t);
const lookup = (texts, finals) => S.phonemes.lookup(texts, finals);
// ההברה שלפני התו באותה מילה; source = רשימה שאינה על הלבנים (למשל בית לא פעיל)
function previousHead(note, i, source) {
  const word = L.wordOf(note), at = word.indexOf(note);
  if (at >= 0) return at ? word.slice(0, at).reverse().find(L.isHead) : null;
  for (let k = (i || 0) - 1; source && k >= 0; k--) if (L.isHead(source[k])) return source[k];
  return null;
}
function contextText(text, note, i, source) {
  if (!contextOk || !text || !startsWithShva(text)) return text;
  const prev = previousHead(note, i, source);
  return prev && prev.wordEnd === false && !/[\[{]/.test(prev.lyric) ? `{${prev.lyric}}${text}` : text;
}
S.phonemes.setContext({ list: withContext, textFor: n => contextText(n.lyric, n) });
async function probeServer() {
  try {
    const items = await S.phonemes.lookup(["{תִּכְ}תְּבוּ"], [true]);
    contextOk = !!items[0] && items[0].phonemes === "t eh v uw";
  } catch (e) { contextOk = false; }
}
S.project.addRenderFilter((out, note, i, source) => { out.lyric = contextText(out.lyric, note, i, source); });

// ---------- תיקוני הגייה במילון ----------
// ערך: "שָׁ-לוֹם~sefaradi:sh+a;~chasidi:;l+oy+m"
function parseValue(value) {
  const [voc = "", ...parts] = String(value || "").split("~");
  const pron = {};
  for (const p of parts) {
    const at = p.indexOf(":");
    if (at > 0) pron[p.slice(0, at)] = p.slice(at + 1).split(";").map(x => x.replace(/\+/g, " ").trim());
  }
  return { voc, syllables: voc.split(/[-–]/).filter(Boolean), pron };
}
const sameSyllables = (a, b) => a.length === b.length && a.every((s, i) => nfd(s) === nfd(b[i]));
// התיקונים להברות האלה בדיוק (אותו ניקוד ואותה חלוקה), או null
function entryPh(value, syllables, havara) {
  if (!value) return null;
  const p = parseValue(value);
  return p.pron[havara] && sameSyllables(p.syllables, syllables) ? p.pron[havara] : null;
}
// ערך מעודכן אחרי קביעת ההגייה של הברה אחת (ph ריק = אוטומטי). '~' בסוף = אין תיקונים
function buildValue(syllables, index, ph, havara, oldValue) {
  const old = parseValue(oldValue);
  const pron = sameSyllables(old.syllables, syllables) ? old.pron : {};
  const list = syllables.map((_, i) => (pron[havara] && pron[havara][i]) || "");
  list[index] = ph;
  pron[havara] = list;
  const parts = Object.entries(pron).filter(([, l]) => l.some(Boolean))
    .map(([h, l]) => `${h}:${l.map(x => x.replace(/\s+/g, "+")).join(";")}`);
  return syllables.join("-") + "~" + parts.join("~");
}
const dictionary = () => (N() && N().getDictionary ? N().getDictionary() : {});

// תיקונים מהמילון חלים על הברה כשהטקסט שלה חדש; "אוטומטי" שנבחר ביד לא נדרס
let seen = new Map();
const remember = () => { seen = new Map(song.tracks.flatMap(t => t.notes).map(n => [n.id, n.lyric])); };
function applyDictionary() {
  const dict = dictionary();
  if (!Object.keys(dict).length) return;
  const havara = havaraNow(), done = new Set();
  for (const n of song.notes) {
    if (done.has(n.id) || !L.isHead(n) || seen.get(n.id) === n.lyric) continue;
    const heads = L.wordOf(n).filter(L.isHead);
    heads.forEach(h => done.add(h.id));
    const list = heads.map(h => h.lyric);
    const fixed = entryPh(dict[plainKey(list.join(""))], list, havara);
    if (fixed) heads.forEach((h, i) => { if (fixed[i] && !h.ph && seen.get(h.id) !== h.lyric) h.ph = fixed[i]; });
  }
}
// לפני הצילום להיסטוריה, כדי שהתיקון יהיה באותו צעד ביטול
S.history.beforeCommit(() => { try { applyDictionary(); } finally { remember(); } });
for (const name of ["load", "restore", "ready"]) S.on(name, remember);
// פיזור מילים מהתיבה כותב את ההברות מחדש, ולכן התיקונים מהמילון חלים שוב על כולן
S.on("beforefill", () => { seen = new Map(); });

// ---------- השמעת מילה או הברה (רינדור מקומי) ----------
function hear(syllables, fixed, only) {
  const finals = syllables.map((_, i) => i === syllables.length - 1);
  const texts = withContext(syllables, finals);
  const choice = $("octaveShift").value;
  const shift = choice === "auto" ? S.sing.songOctaveShift() : parseInt(choice, 10) || 0;
  const notes = texts.map((lyric, i) => Object.assign(
    { start: i * 0.75, len: only === undefined ? 0.75 : 1.5, pitch: 57 - shift, lyric, wordEnd: finals[i] },
    fixed && fixed[i] ? { ph: fixed[i] } : {}));
  return S.sing.preview(only === undefined ? notes : [Object.assign(notes[only], { start: 0 })]);
}

// ---------- עורך הצלילים ----------
const SOUNDS = [
  ["תנועות", ["a", "eh", "iy", "oh", "uw", "ey", "ay", "oy"]],
  ["עיצורים", ["b", "v", "g", "d", "hh", "z", "hx", "t", "y", "k", "l", "m", "n", "s", "p", "f", "ts", "dx", "rx", "sh", "ch", "jh", "zh"]],
];
const label = p => (p === "rx" ? "ר גרונית" : p === "dx" ? "ר" : S.phonemes.plain([p]));
const isVowel = p => S.phonemes.vowels.has(p);
// לכל אות עם שווא: מיקום העיצור שלה ברשימת הפונמות
function shvaPlaces(syllable, list) {
  if (!N() || !N().units) return [];
  const letters = N().units(syllable).filter(u => /[א-ת]/.test(u.base));
  const consonants = list.map((p, i) => (isVowel(p) ? -1 : i)).filter(i => i >= 0);
  const has = (u, re) => !!u && u.marks.some(m => re.test(m));
  const out = [];
  let count = 0;
  letters.forEach((u, i) => {
    const prev = letters[i - 1], bare = !u.marks.length;
    const silent = u.base === "א" || u.base === "ע" ||
      (u.base === "ו" && !has(u, /[ְ-ֻ]/) && (has(u, /ּ/) || has(u, /ֹ/)) && !has(prev, /[ְ-ֻ]/)) ||
      (u.base === "י" && bare && has(prev, /[ִֵֶ]/)) ||
      (u.base === "ה" && bare && i === letters.length - 1);
    if (silent) return;
    const at = consonants[count++];
    if (u.marks.includes(SHVA) && at !== undefined) out.push({ letter: u.base, at, na: list[at + 1] === "eh" });
  });
  return out;
}
/** {syllable, phonemes, auto, onChange(list)} -> אלמנט. הבחירה נשלחת מיד ל-onChange. */
function soundEditor({ syllable, phonemes, auto, onChange }) {
  const box = el("div", "pr-box");
  const list = phonemes.slice();
  const change = next => { if (next.length) onChange(next); };
  const quick = el("div", "pr-row");
  for (const s of shvaPlaces(syllable, list)) {
    const na = S.btn(`${s.letter}: שווא נע (נשמע "אֶ")`, () => { if (!s.na) { const n = list.slice(); n.splice(s.at + 1, 0, "eh"); change(n); } }, "pr-na" + (s.na ? " on" : ""));
    const nach = S.btn("שווא נח (בלי תנועה)", () => { if (s.na) { const n = list.slice(); n.splice(s.at + 1, 1); change(n); } }, "pr-nach" + (s.na ? "" : " on"));
    nach.disabled = s.na && list.filter(isVowel).length < 2;
    quick.append(na, nach);
  }
  const vowelAt = list.findIndex(isVowel);
  if (/[ָׇ]/.test(syllable) && vowelAt >= 0) {
    for (const [v, name] of [["a", 'קמץ נשמע "a" (אַ)'], ["oh", 'קמץ נשמע "o" (אוֹ)']]) {
      quick.append(S.btn(name, () => { const n = list.slice(); n[vowelAt] = v; change(n); }, "pr-qamats" + (list[vowelAt] === v ? " on" : "")));
    }
  }
  if (quick.childElementCount) box.append(quick);

  const all = el("details");
  all.open = S.store.get("shir-pron-any") === "1";
  all.addEventListener("toggle", () => S.store.set("shir-pron-any", all.open ? "1" : "0"));
  const chips = el("div", "pr-row");
  chips.dir = "rtl";
  const palette = el("div", "pr-box");
  let picked = -1;
  function showPalette(i) {
    picked = i;
    [...chips.querySelectorAll(".pr-have")].forEach((b, k) => b.classList.toggle("on", k === i));
    const tools = el("div", "pr-row");
    const mode = el("input"); mode.type = "checkbox";
    const modeLabel = el("label");
    modeLabel.append(mode, document.createTextNode("להוסיף אחרי הצליל במקום להחליף"));
    const remove = S.btn("מחק את הצליל", () => change(list.filter((_, k) => k !== picked)), "pr-remove");
    remove.disabled = list.length < 2;
    tools.append(modeLabel, remove);
    const groups = SOUNDS.map(([name, sounds]) => {
      const row = el("div", "pr-row");
      row.append(el("span", "hint", name));
      for (const p of sounds) {
        const b = S.btn(label(p), () => {
          const n = list.slice();
          if (mode.checked) n.splice(picked + 1, 0, p); else n[picked] = p;
          change(n);
        }, "pr-sound pr-pick");
        b.dataset.ph = p;
        row.append(b);
      }
      return row;
    });
    palette.replaceChildren(tools, ...groups);
  }
  list.forEach((p, i) => chips.append(S.btn(label(p), () => showPalette(i), "pr-sound pr-have", "לחצו להחלפת הצליל")));
  const reset = S.btn("חזרה לאוטומטי", () => onChange(auto.slice()), "pr-reset");
  reset.disabled = list.join(" ") === auto.join(" ");
  all.append(el("summary", "", "החלפת כל צליל"), el("div", "hint", "לוחצים על צליל בהברה ובוחרים צליל אחר"), chips, palette, reset);
  box.append(all);
  return box;
}

// ---------- תוספות לכרטיס הלבנה ----------
let cardBox = null, walkBox = null, timer = 0, seq = 0;
const schedule = () => { clearTimeout(timer); timer = setTimeout(renderCard, 200); };
function setPh(n, ph) {
  S.card.flush(true);
  if (ph) n.ph = ph; else delete n.ph;
  S.history.commit();
}
async function rememberWord(n, forget) {
  S.card.flush(true);
  const heads = L.wordOf(n).filter(L.isHead), list = heads.map(h => h.lyric);
  const key = plainKey(list.join("")), havara = havaraNow();
  let value = dictionary()[key];
  heads.forEach((h, i) => { value = buildValue(list, i, forget ? "" : h.ph || "", havara, value); });
  if (value.length > 200) { S.say("המילה ארוכה מדי לשמירה במילון"); return; }
  try {
    await S.api.post("/api/dictionary", { word: key, vocalized: value });
    if (N() && N().reloadDictionary) await N().reloadDictionary();
  } catch (e) { S.say("שגיאת מילון: " + e.message); return; }
  // אותה מילה במקומות אחרים בשיר
  let others = 0;
  if (!forget) {
    for (const m of song.notes) {
      if (!L.isHead(m) || heads.includes(m)) continue;
      const word = L.wordOf(m).filter(L.isHead);
      if (word[0] !== m || !sameSyllables(word.map(h => h.lyric), list)) continue;
      word.forEach((h, i) => { if (heads[i].ph) h.ph = heads[i].ph; else delete h.ph; });
      others++;
    }
    S.history.commit();
  }
  S.say(forget ? "ההגייה של המילה נמחקה מהמילון" : "ההגייה נשמרה במילון שלי" + (others ? ` והוחלה על עוד ${others} מקומות בשיר` : ""));
  schedule();
}
async function renderCard() {
  const n = S.selection.primary, mine = ++seq;
  if (!cardBox) return;
  if (!n || !L.isHead(n) || n.lyric.startsWith("[")) { cardBox.replaceChildren(); return; }
  const heads = L.wordOf(n).filter(L.isHead), at = heads.indexOf(n);
  let items;
  try { items = await lookup(heads.map(h => h.lyric), heads.map(h => h.wordEnd === true)); }
  catch (e) { if (mine === seq) cardBox.replaceChildren(); return; }
  if (mine !== seq || S.selection.primary !== n || at < 0) return;
  const auto = split(items[at] && items[at].phonemes);
  const editor = soundEditor({
    syllable: n.lyric, auto, phonemes: n.ph ? split(n.ph) : auto,
    onChange: next => setPh(n, next.join(" ") === auto.join(" ") ? "" : next.join(" ")),
  });
  const key = plainKey(heads.map(h => h.lyric).join(""));
  const stored = entryPh(dictionary()[key], heads.map(h => h.lyric), havaraNow());
  const row = el("div", "pr-row");
  const save = S.btn("זכור את ההגייה של המילה", () => rememberWord(n, false), "pr-save", "נשמר במילון שלי, ויחול גם בשירים הבאים");
  save.disabled = !heads.some(h => h.ph);
  row.append(save);
  if (stored) row.append(S.btn("שכח את ההגייה השמורה", () => rememberWord(n, true), "pr-forget"));
  cardBox.replaceChildren(editor, row);
}

// ---------- המילים המסופקות שעל הלבנים, אחת-אחת ----------
let walk = null;     // {ids, at}
async function startWalk() {
  S.card.flush(true);
  const words = [];
  for (const n of S.notes.sorted()) {
    if (!L.isHead(n)) continue;
    const heads = L.wordOf(n).filter(L.isHead);
    if (heads[0] === n && !n.lyric.startsWith("[")) words.push({ id: n.id, plain: plainKey(heads.map(h => h.lyric).join("")) });
  }
  const usable = words.filter(w => /^[א-ת'"]+$/.test(w.plain));
  if (!usable.length) { S.say("אין מילים על התווים"); return; }
  walkBox.replaceChildren(el("span", "hint", "בודק את המילים…"));
  try {
    const r = await S.api.post("/api/nakdan/words", { text: usable.map(w => w.plain).join(" "), genre: $("nakdanGenre").value });
    const result = r.words || [];
    const ids = usable.filter((w, i) => result[i] && result[i].ambiguous).map(w => w.id);
    if (!ids.length) { walk = null; walkBar(); S.say("לא נמצאו מילים מסופקות בשיר"); return; }
    walk = { ids, at: 0 };
    walkGo(0);
  } catch (e) { walk = null; walkBar(); S.say("שגיאת ניקוד: " + e.message); }
}
function walkGo(at) {
  const n = walk && S.notes.byId(walk.ids[at]);
  if (!n) { walk = null; walkBar(); S.say("עברתם על כל המילים המסופקות"); return; }
  walk.at = at;
  S.card.open(n);
  S.card.flush(false);
  walkBar();
  const suggest = $("altSuggest");
  if (suggest && !suggest.disabled) suggest.click();
}
function walkBar() {
  if (!walkBox) return;
  if (!walk) {
    walkBox.replaceChildren(S.btn("עבור על המילים המסופקות בשיר", startWalk, "pr-start", "עוברים אחת-אחת על מילים שאפשר לנקד בכמה דרכים"));
    return;
  }
  const back = S.btn("הקודמת", () => walkGo(walk.at - 1), "pr-prev");
  back.disabled = !walk.at;
  walkBox.replaceChildren(
    el("b", "", `מילה ${walk.at + 1} מתוך ${walk.ids.length}`),
    S.btn("הבאה", () => walkGo(walk.at + 1), "primary pr-next"), back,
    S.btn("סיום", () => { walk = null; walkBar(); }, "pr-end"));
}

function mount() {
  const sections = S.card && S.card.sections;
  if (!sections || cardBox) return;
  cardBox = el("div", "pr-box");
  cardBox.id = "pronMore";
  sections.sound.parentNode.append(cardBox);
  walkBox = el("div", "pr-walk");
  walkBox.id = "pronWalk";
  sections.alternatives.parentNode.append(walkBox);
  walkBar();
}
for (const name of ["select", "change", "settings"]) S.on(name, schedule);
S.on("load", () => { walk = null; walkBar(); });
S.on("ready", async () => { mount(); await probeServer(); schedule(); });

S.pron = { withContext, lookup, parseValue, entryPh, buildValue, shvaPlaces, soundEditor, hear, applyDictionary, get contextOk() { return contextOk; } };
})();
