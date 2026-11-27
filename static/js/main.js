/* חיבור הפקדים, הסרגלים והקיצורים, והפעלה. נטען אחרון; מודולי ההרחבה נרשמים לפניו. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song, L = S.lyrics, view = S.view;
const A = S.actions.register;
const KEY = S.const.AUTOSAVE_KEY;

// ---------- פעולות כלליות ----------
A({ id: "transport.toggle", label: "נגן", help: "ניגון ועצירה (רווח)", run: () => S.transport.toggle() });
A({ id: "transport.stop", label: "עצור", help: "עצירה", run: () => S.transport.stop() });
A({ id: "transport.metronome", label: "מטרונום", help: "תקתוק בזמן הניגון", keepEdit: true, run: () => S.transport.setMetronome(!S.transport.metronome) });
A({ id: "history.undo", label: "↶ בטל", title: "ביטול (Ctrl+Z)", help: "מבטל את הפעולה האחרונה", keepEdit: true, run: () => S.history.undo() });
A({ id: "history.redo", label: "↷ שחזר", title: "ביצוע מחדש (Ctrl+Y)", help: "מחזיר פעולה שבוטלה", keepEdit: true, run: () => S.history.redo() });
A({ id: "view.advanced", label: "מתקדם", help: "כלים מקצועיים. נשאר פתוח עד שסוגרים", run: () => S.mode.setAdvanced(!S.mode.advanced) });

// סרגלי הכפתורים: מעל אזור העריכה, בנגן ובתפריט הצד
const add = (id, action, order, group, extra) => S.toolbar.add(Object.assign({ id, action, group, order }, extra));
add("btnAdd", "brick.add", 10, "head", { label: "תו חדש" });
add("btnUndo", "history.undo", 20, "head", { label: "לבטל" });
add("btnRedo", "history.redo", 30, "head", { label: "לשחזר" });
add("btnMetro", "transport.metronome", 40, "head", { label: "מטרונום" });
add("btnPlay", "transport.toggle", 20, "player", { label: " " });
add("btnStop", "transport.stop", 22, "player", { label: " " });
add("btnDelNote", "brick.delete", 60, "tools", { label: "למחוק תו", title: "מחיקת התו הנבחר (Delete)" });
for (const [id, action, order] of [["btnSave", "project.save", 10], ["btnLoad", "project.load", 20], ["btnMidiIn", "midi.import", 30],
  ["btnMidi", "midi.export", 40], ["btnAudioIn", "record.audioFile", 50], ["btnClear", "project.clear", 60]]) {
  S.menu.add({ id, action, order, menu: "file", menuLabel: "סטודיו", group: "nav" });
}
$("btnAdvanced").onclick = () => S.mode.setAdvanced(true);
$("btnSimple").onclick = () => S.mode.setAdvanced(false);
$("btnHelp").onclick = () => S.actions.run("help.open");
// שלב המנגינה ושלב השמירה: כפתורים גדולים
S.toolbar.add({ id: "btnRec", action: "record.toggle", group: "melody", order: 10, cls: "big" });
S.toolbar.add({ id: "btnMelodyFile", action: "record.melodyFile", group: "melody", order: 20, cls: "big" });
S.toolbar.add({ id: "btnSaveBig", action: "project.save", group: "save", order: 10, cls: "big" });
S.toolbar.add({ id: "btnLoadBig", action: "project.load", group: "save", order: 20, cls: "big" });
S.toolbar.add({ id: "btnMidiBig", action: "midi.export", group: "save", order: 30, level: "advanced" });
for (const b of document.querySelectorAll("[data-step-tab]")) b.onclick = () => S.steps.set(+b.dataset.stepTab);

// ---------- מצב הכפתורים ----------
function updateButtons() {
  $("btnUndo").disabled = !S.history.canUndo;
  $("btnRedo").disabled = !S.history.canRedo;
  if (document.activeElement !== $("tempo")) $("tempo").value = song.tempo;
  if (document.activeElement !== $("bars")) $("bars").value = song.bars;
  const sig = song.timeSigs[0], value = `${sig.num}/${sig.den}`, select = $("timeSig");
  if (![...select.options].some(o => o.value === value)) select.add(new Option(value, value));
  select.value = value;
}
S.on("change", updateButtons);
S.on("history", updateButtons);
S.on("load", updateButtons);
const metroButton = on => { $("btnMetro").classList.toggle("on", on); $("btnMetro").setAttribute("aria-pressed", String(on)); };
S.on("metronome", metroButton);
let playingLabel = false;
S.on("transport", t => {
  if (t.playing === playingLabel) return;
  playingLabel = t.playing;
  $("btnPlay").classList.toggle("playing", t.playing);
  $("btnPlay").setAttribute("aria-label", t.playing ? "לעצור" : "לנגן");
});

// ---------- פקדים ----------
$("tempo").onchange = e => {
  S.emit("beforeaction");
  song.tempo = S.clampNum(e.target.value, 30, 260, 100); e.target.value = song.tempo;
  S.history.commit();
};
$("bars").onchange = e => {
  S.emit("beforeaction");
  // שדה ריק או לא תקין משחזר את הערך הקודם; קיצור שמוחק תווים דורש אישור
  const next = Math.round(S.clampNum(e.target.value, 1, S.const.MAX_BARS, song.bars));
  const limit = S.time.barToBeat(next);
  const cut = song.tracks.flatMap(t => t.notes).filter(n => n.start + n.len > limit + 1e-9);
  if (cut.length && !confirm(`קיצור ל-${next} תיבות ימחק או יקצר ${cut.length} תווים. להמשיך? (אפשר לבטל עם Ctrl+Z)`)) {
    e.target.value = song.bars; return;
  }
  song.bars = next; e.target.value = next;
  S.notes.sorted().filter(n => n.start >= limit && L.isHead(n)).forEach(n => L.toTray(L.cellOf(n)));
  for (const t of song.tracks) {
    t.notes = t.notes.filter(n => n.start < limit);
    for (const n of t.notes) n.len = Math.min(n.len, limit - n.start);
  }
  S.history.commit();
};
$("timeSig").onchange = e => {
  S.emit("beforeaction");
  const [num, den] = e.target.value.split("/").map(Number);
  S.time.setTimeSig(0, num, den);
  S.notes.fitBars();
  S.history.commit();
};
$("snap").onchange = e => { view.snap = +e.target.value; S.grid.requestDraw(); };
$("zoom").oninput = e => { S.emit("beforeaction"); view.setZoom(+e.target.value, true); };
$("autoZoom").checked = view.auto;
$("autoZoom").onchange = e => view.setAuto(e.target.checked);

const PHONEME_SETTINGS = ["havara", "holamLita", "rStyle"];
const updateHolam = () => { $("holamWrap").hidden = $("havara").value !== "litai"; };
S.on("settings", updateHolam);
function watchSettings() {
  for (const id of S.project.SETTINGS) {
    const e = $(id);
    if (!e) continue;
    e.addEventListener("change", () => {
      updateHolam(); persist();
      if (PHONEME_SETTINGS.includes(id)) { S.emit("settings"); S.phonemes.schedule(); S.emit("draw"); S.lane.renderLane(); }
    });
  }
}

// ---------- שמירה אוטומטית ----------
let autosave = true;     // כבוי רק אם שמירה קיימת לא נטענה וגם לא הצלחנו לגבות אותה
// לא שומרים לפני שההפעלה הסתיימה, כדי שתקלה בטעינה לא תדרוס שמירה קיימת
const persist = () => { if (autosave && S.ready) S.project.persist(); };
S.on("commit", persist);
let bulkTimer = 0;
for (const name of ["input", "nk-state"]) $("bulk").addEventListener(name, () => { clearTimeout(bulkTimer); bulkTimer = setTimeout(() => { bulkTimer = 0; persist(); }, 300); });
// שמירה אחרונה רק אם הקלדה עדיין ממתינה
window.addEventListener("pagehide", () => { if (bulkTimer) { clearTimeout(bulkTimer); persist(); } });

// ---------- כפתורי טקסט מתקדמים ----------
$("btnBulk").onclick = () => {
  if (!$("bulk").value.trim()) { S.say("אין טקסט בתיבה"); return; }
  if (!song.notes.length) { S.say("אין תווים לפזר עליהם"); return; }
  L.distributeText($("bulk").value);
};
$("btnGrab").onclick = () => {
  S.emit("beforeaction");
  const text = L.grabText(), cur = $("bulk").value.trim();
  if (cur && cur !== text.trim() && !confirm("להחליף את הטקסט שבתיבה במילים שעל התווים?")) return;
  $("bulk").value = text;
  $("bulk").dispatchEvent(new Event("input", { bubbles: true }));
  S.say("המילים נשלפו מהתווים");
};
// מנקד את ההברות שעל התווים מילה-מילה, בלי לשנות את החלוקה לתווים
$("btnNakdanNotes").onclick = async () => {
  S.emit("beforeaction");
  const words = [];
  let cur = [];
  for (const line of L.getLines()) {
    for (const n of line) {
      if (!L.isHead(n) || n.lyric.startsWith("[")) continue;
      cur.push({ id: n.id, lyric: n.lyric });
      if (n.wordEnd !== false) { words.push(cur); cur = []; }
    }
    if (cur.length) { words.push(cur); cur = []; }
  }
  if (!words.length) { S.say("אין מילים על התווים לניקוד"); return; }
  $("btnNakdanNotes").disabled = true;
  S.say("מנקד תווים קיימים…");
  try {
    const res = await S.api.post("/api/nakdan", { text: words.map(w => w.map(s => s.lyric).join("-")).join(" "), genre: $("nakdanGenre").value, splitSyllables: false });
    const out = res.text.split(/\s+/).filter(Boolean);
    if (out.length !== words.length) throw new Error("הנקדן החזיר מספר מילים שונה, לא בוצע שינוי");
    let done = 0, skipped = 0;
    words.forEach((w, i) => {
      const parts = w.length === 1 ? [out[i].replace(/[-|]/g, "")] : out[i].split("-").filter(Boolean);
      if (parts.length !== w.length) { skipped++; return; }
      w.forEach((s, k) => { const n = S.notes.byId(s.id); if (n && n.lyric === s.lyric) { n.lyric = parts[k]; done++; } });
    });
    S.history.commit();
    S.say(`נוקדו ${done} הברות` + (skipped ? ` · ${skipped} מילים דולגו` : ""));
  } catch (err) {
    S.say("שגיאת ניקוד: " + err.message);
  } finally {
    $("btnNakdanNotes").disabled = false;
  }
};

// ---------- קיצורי מקלדת ----------
const K = S.shortcuts.register;
const focusedControl = () => { const a = document.activeElement; return a && ["BUTTON", "SUMMARY", "AUDIO"].includes(a.tagName); };
const dialogOpen = () => !!document.querySelector("dialog[open]");
K({ code: "KeyZ", ctrl: true, shift: false, action: "history.undo" });
K({ code: "KeyZ", ctrl: true, shift: true, action: "history.redo" });
K({ code: "KeyY", ctrl: true, action: "history.redo" });
K({ code: "Space", when: () => !focusedControl() && !dialogOpen(), action: "transport.toggle" });
for (const key of ["Delete", "Backspace"]) K({ key, when: () => !!S.selection.primary && !dialogOpen(), action: "brick.delete" });
K({ key: "Enter", when: () => !!S.selection.primary && (!document.activeElement || document.activeElement === document.body), run: () => S.card.open(S.selection.primary) });

// ---------- ממשק תואם לרכיבים חיצוניים ----------
window.ShiraEditor = {
  getNotes: () => S.notes.sorted().map(({ id, start, len, pitch, lyric, wordEnd }) => ({ id, start, len, pitch, lyric, wordEnd: wordEnd === true })),
  // עדכון מילים לפי מזהה תו; כל הקריאה היא צעד ביטול אחד
  setLyrics(updates) {
    for (const u of updates || []) {
      const n = S.notes.byId(u.id); if (!n) continue;
      const lyric = String(u.lyric ?? n.lyric).trim();
      L.writeCell(n, L.cell(lyric, typeof u.wordEnd === "boolean" ? u.wordEnd : n.wordEnd, lyric === n.lyric ? L.cellOf(n) : null));
    }
    S.history.commit();
  },
  distributeText: L.distributeText,
  distribute: L.distribute,
  getSelectedNoteId: () => S.selection.primary ? S.selection.primary.id : null,
  getPhonemeOptions: S.phonemes.options,
  apiBase: S.api.base,
  on: S.on,
};

// ---------- התחלה ----------
function start() {
  S.mode.init();
  const saved = S.store.get(KEY);
  let firstRun = false;
  if (saved !== null) {
    try { S.project.load(JSON.parse(saved)); }
    catch (e) {
      console.warn("השמירה האוטומטית לא נטענה", e);
      autosave = S.store.set(KEY + "-backup-" + Date.now(), saved);
      S.say("השמירה הקודמת לא נטענה" + (autosave ? " — נשמר ממנה עותק בדפדפן" : " — היא לא תידרס"));
    }
  } else {
    firstRun = true;
    S.project.load(S.lego.sampleSong());
  }
  updateHolam();
  watchSettings();
  S.history.reset();
  S.lego.wordsKeyboards();
  metroButton(S.transport.metronome);
  S.steps.set(firstRun ? 2 : S.steps.saved() || 2);
  S.emit("change");
  S.card.refresh();
  S.sing.renderVoices();
  S.lego.updateHelp();
  S.sing.loadServerStatus();
  if (firstRun && !S.lego.tour.done()) S.lego.tour.start();
  S.ready = true;
  S.emit("ready");
}
// nakdan.js נרשם ל-DOMContentLoaded אחרינו, ולכן רואה את התיבה אחרי טעינת הפרויקט
document.addEventListener("DOMContentLoaded", () => setTimeout(start, 0));
})();
