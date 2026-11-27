/* "כמו לגו": פעולות על לבנה, שלב המילים, שורת העזרה, שיר הדוגמה וההדרכה הראשונה. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song, L = S.lyrics;
const bulk = $("bulk");

// ---------- פעולות על לבנים ----------
// מזיז את כל מה שמתחיל מ-from והלאה כדי לפנות מקום להכנסה
function makeRoom(from, len) {
  const overlap = song.notes.some(n => n.start < from + len - 1e-9 && n.start + n.len > from + 1e-9);
  if (!overlap) return;
  for (const n of song.notes) if (n.start >= from - 1e-9) n.start += len;
  S.notes.fitBars();
}
function addBrick() {
  const list = S.notes.sorted(), after = S.selection.primary || list[list.length - 1];
  const len = S.grid.lastLen;
  const start = after ? after.start + after.len : 0;
  makeRoom(start, len);
  const n = S.notes.add({ start, len, pitch: after ? after.pitch : 62 });
  S.selection.set(n);
  S.history.commit();
  S.card.open(n);
  S.transport.ping(n.pitch);
}
const selected = () => {
  const n = S.selection.primary;
  if (!n) S.say("יש לבחור תו קודם");
  return n;
};
function splitBrickInTwo() {
  const n = selected(); if (!n) return;
  if (!L.halveNote(n)) { S.say("התו קצר מדי לפיצול"); return; }
  S.history.commit();
}
function duplicateBrick() {
  const n = selected(); if (!n) return;
  const start = n.start + n.len;
  makeRoom(start, n.len);
  const copy = Object.assign({}, n, { start });
  delete copy.lineStart;
  const added = S.notes.add(copy);
  S.selection.set(added);
  S.history.commit();
}
function extendSyllable() {
  const n = selected(); if (!n || !n.lyric) return;
  const end = n.start + n.len;
  const free = !song.notes.some(x => x !== n && x.start < end + n.len - 1e-9 && x.start + x.len > end + 1e-9);
  const added = free ? S.notes.add({ start: end, len: n.len, pitch: n.pitch, lyric: "-" }) : L.halveNote(n);
  if (!added) { S.say("התו קצר מדי לפיצול"); return; }
  added.lyric = "-";
  S.history.commit();
}
function deleteBrick() { const n = selected(); if (n) L.deleteNote(n); }

const A = S.actions.register;
A({ id: "brick.add", label: "תו חדש", help: "מוסיף תו אחרי התו הנבחר", run: addBrick });
A({ id: "brick.split", label: "לפצל", help: "מפצל את התו לשניים; החצי השני ממשיך את ההברה", run: splitBrickInTwo });
A({ id: "brick.duplicate", label: "להכפיל", help: "משכפל את התו", run: duplicateBrick });
A({ id: "brick.delete", label: "למחוק", help: "מוחק את התו (אפשר לבטל)", run: deleteBrick });
A({ id: "brick.extend", label: "עוד צליל", help: "אותה הברה על עוד צליל", run: extendSyllable });
$("toolSplit").onclick = () => S.actions.run("brick.split");
$("toolDup").onclick = () => S.actions.run("brick.duplicate");
$("boxDel").onclick = () => S.actions.run("brick.delete");
$("toolPron").onclick = () => S.actions.run("brick.pron");
$("brickTools").addEventListener("mousedown", e => e.preventDefault());

// ---------- שלב המילים ----------
let making = false;
async function makeFromWords() {
  if (making) return;
  if (!bulk.value.trim()) { S.say("קודם הדביקו או הקלידו מילים בתיבה"); bulk.focus(); return; }
  if (song.notes.some(L.isHead) && !confirm("להחליף את המילים שעל התווים במילים שבתיבה? (אפשר לבטל)")) return;
  making = true; $("btnMake").disabled = true;
  try {
    let text = bulk.value, note = "";
    if (window.ShiraNakdan && window.ShiraNakdan.buildText) {
      try { text = await window.ShiraNakdan.buildText(); }
      catch (e) { note = " · בלי ניקוד וחלוקה אוטומטיים: " + e.message; }
    }
    if (!L.makeBricks(text)) { S.say("לא נמצאו מילים"); return; }
    S.steps.set(2);
    S.say(`נוצרו ${song.notes.filter(L.isHead).length} תווים עם מילים${note}`);
  } finally {
    making = false; $("btnMake").disabled = false;
  }
}
A({ id: "words.make", label: "לשים את המילים על התווים", help: "מנקד, מחלק להברות ויוצר תו לכל הברה", run: makeFromWords });
$("btnMake").onclick = () => S.actions.run("words.make");

// מקלדות לתיבת המילים: אותיות, וניקוד למילה שבה נמצא הסמן
function wordsKeyboards() {
  const host = $("wordsKb");
  host.append(S.keyboard.create({ target: () => bulk }).root);
  const N = window.ShiraNakdan;
  if (!N || !N.createKeyboard) return;
  const WORD = /[א-ת֑-ׇֽֿׁׂׅׄ'׳"״]/;
  const range = () => {
    let a = bulk.selectionStart, b = a;
    while (a > 0 && WORD.test(bulk.value[a - 1])) a--;
    while (b < bulk.value.length && WORD.test(bulk.value[b])) b++;
    return [a, b];
  };
  const model = {
    idx: 0,
    get: () => { const [a, b] = range(); return bulk.value.slice(a, b); },
    set(text) {
      const [a, b] = range();
      bulk.value = bulk.value.slice(0, a) + text + bulk.value.slice(b);
      model.picked(model.idx);
      bulk.dispatchEvent(new Event("input", { bubbles: true }));
    },
    // הסמן עובר אל אחרי האות שנבחרה
    picked(idx) {
      const [a, b] = range();
      let count = -1, at = a;
      for (; at < b; at++) if (/[א-ת]/.test(bulk.value[at]) && ++count > idx) break;
      bulk.setSelectionRange(at, at);
    },
  };
  const board = N.createKeyboard(model, true);
  const fold = el("details", "words-niqqud");
  fold.open = S.store.get("shir-kb-niqqud") !== "0";
  fold.addEventListener("toggle", () => S.store.set("shir-kb-niqqud", fold.open ? "1" : "0"));
  fold.append(el("summary", "", "ניקוד לאות שליד הסמן"), board.root);
  host.append(fold);
  const update = () => {
    const [a] = range();
    const before = bulk.value.slice(a, bulk.selectionStart).replace(/[^א-ת]/g, "").length;
    model.idx = Math.max(0, before - 1);
    board.refresh();
  };
  for (const name of ["keyup", "mouseup", "input", "focus"]) bulk.addEventListener(name, update);
  bulk.addEventListener("keydown", e => board.onKey(e, true));
  board.refresh();
}

// ---------- שורת העזרה ----------
function contextHelp() {
  const step = S.steps.current, n = S.selection.primary;
  if (S.transport.playing) return "השיר מתנגן. רווח עוצר.";
  if (step === 1) return "כתבו מילים, לחצו 'לנקד' ואז 'לשים את המילים על התווים'. מילה מסומנת אפשר ללחוץ ולבחור ניקוד אחר.";
  if (step === 3) return "בחרו קול ולחצו 'ליצור שירה'. כל שירה מחכה בלשונית 'גרסאות'.";
  if (step === 4) return "מוסיפים קול שני או כלי מלווה, ואז 'ליצור שירה' מכין הכול יחד.";
  if (!song.notes.length) return "אין עדיין תווים: לחצו 'תו חדש', שירו למיקרופון, או התחילו מהלשונית 'מילים'.";
  if (n) return "גררו את התו למעלה או למטה לשינוי הצליל, ומשכו את הקצה כדי להאריך. את ההברה מתקנים בלשונית 'מנגינה'.";
  return "לחצו על תו כדי לתקן את המילה, או על מקום ריק כדי להוסיף תו." + (S.mode.advanced ? "" : " לחיצה ימנית מוחקת.");
}
const updateHelp = () => S.help.set(contextHelp());
let wasPlaying = false;
for (const name of ["step", "select", "change", "mode"]) S.on(name, updateHelp);
S.on("transport", t => { if (t.playing !== wasPlaying) { wasPlaying = t.playing; updateHelp(); } });
S.on("dragmove", () => S.help.set("שחררו כדי להניח את התו. Esc מבטל את הגרירה."));

// ---------- שיר דוגמה ----------
function sampleSong() {
  const N = (start, len, pitch, lyric, wordEnd, lineStart) =>
    Object.assign({ start, len, pitch, lyric, wordEnd }, lineStart ? { lineStart: true } : {});
  return {
    version: 2, tempo: 90, bars: 8, tray: [],
    notes: [
      N(0, 1, 62, "שָׁ", false), N(1, 2, 67, "לוֹם", true), N(3, 1, 65, "עֲ", false), N(4, 1, 64, "לֵי", false), N(5, 2, 62, "כֶם", true),
      N(8, 1, 62, "מַלְ", false, true), N(9, 1, 65, "אֲ", false), N(10, 2, 69, "כֵי", true), N(12, 1, 67, "הַ", false), N(13, 1, 65, "שָּׁ", false), N(14, 2, 62, "רֵת", true),
    ],
    bulk: "שָׁלוֹם עֲלֵיכֶם\nמַלְאֲכֵי הַשָּׁרֵת",
  };
}

// ---------- הדרכה ראשונה: שלושה צעדים ----------
const TOUR_KEY = "shir-tour-done";
const TOUR = [
  [1, "מילים", "כאן כותבים או מדביקים את המילים, מנקדים ושמים אותן על התווים."],
  [2, "מנגינה", "כל תו נושא הברה. גוררים למעלה ולמטה לשינוי הצליל, ולוחצים כדי לתקן מילה, ניקוד והגייה."],
  [3, "קול", "בוחרים מי שר, לוחצים 'ליצור שירה' ומורידים את הקובץ."],
];
let tourAt = -1;
function tourShow(i) {
  tourAt = i;
  for (const b of document.querySelectorAll("[data-step-tab]")) b.classList.remove("tour-target");
  const box = $("tour");
  if (i < 0 || i >= TOUR.length) {
    box.hidden = true; tourAt = -1;
    S.store.set(TOUR_KEY, "1");
    return;
  }
  const [step, name, text] = TOUR[i];
  S.steps.set(step);
  document.querySelector(`[data-step-tab="${step}"]`).classList.add("tour-target");
  $("tourTitle").textContent = `${name} (${i + 1} מתוך ${TOUR.length})`;
  $("tourText").textContent = text;
  $("tourNext").textContent = i === TOUR.length - 1 ? "בואו נתחיל" : "הבא";
  box.hidden = false;
}
function tourEnd() { tourShow(-1); S.steps.set(1); }
$("tourNext").onclick = () => { if (tourAt === TOUR.length - 1) tourEnd(); else tourShow(tourAt + 1); };
$("tourSkip").onclick = tourEnd;

A({ id: "help.open", label: "עזרה", help: "קיצורים והדרכה", run: () => $("helpDialog").showModal() });
$("helpClose").onclick = () => $("helpDialog").close();
$("helpTour").onclick = () => { $("helpDialog").close(); tourShow(0); };

S.lego = { sampleSong, makeFromWords, wordsKeyboards, updateHelp, tour: { start: () => tourShow(0), end: tourEnd, done: () => S.store.get(TOUR_KEY) === "1" } };
})();
