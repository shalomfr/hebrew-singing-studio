/* ייצוא ושמירה נוחה: תווים להדפסה, MusicXML, MIDI, וידאו קריוקי,
   ספריית שירים ותבניות, גרסאות קודמות ואזהרות לפני מחיקה או החלפה. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song;
const MARK_KEY = "shir-saved-mark";            // טביעת אצבע של מה שנשמר לאחרונה לקובץ או לספרייה
const LAST_KEY = "shir-tool-before-replace";   // עותק אחרון בדפדפן לפני מחיקה/החלפה (גם בלי שרת)
const AUTO_DELAY = 20000;


// ---------- שם השיר (נשמר עם הפרויקט) ----------
let info = { title: "", credit: "" };
S.project.registerSection("export", {
  save: () => info.title || info.credit ? Object.assign({}, info) : undefined,
  load: d => { info = { title: String((d && d.title) || ""), credit: String((d && d.credit) || "") }; },
  reset: () => { info = { title: "", credit: "" }; },
});
function setInfo(title, credit) {
  const next = { title: title.trim(), credit: credit === undefined ? info.credit : credit.trim() };
  if (next.title === info.title && next.credit === info.credit) return;
  info = next;
  S.history.commit();
}
const fileName = ext => (info.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").trim().slice(0, 80) || "שיר") + "." + ext;

// ---------- האם יש עבודה שלא נשמרה ----------
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16) + ":" + text.length;
}
function fingerprint(p) {
  const { settings, bulkFlags, activeTrack, bars, ...content } = p;
  return hash(JSON.stringify(content));
}
const hasContent = () => song.tracks.some(t => t.notes.length || t.tray.length) || !!$("bulk").value.trim();
const isSample = p => {
  const sample = S.lego.sampleSong();
  // כולל תיקוני הגייה וכל שדה נוסף: גם שינוי בהם הוא עבודה שלא נשמרה
  const brief = list => JSON.stringify(list.map(n => S.notes.out(n)));
  return !p.tracks && brief(p.notes) === brief(sample.notes) && (p.bulk || "") === sample.bulk;
};
function dirty() {
  if (!hasContent()) return false;
  const p = S.project.serialize();
  return fingerprint(p) !== S.store.get(MARK_KEY) && !isSample(p);
}
const markSaved = () => S.store.set(MARK_KEY, fingerprint(S.project.serialize()));

// ---------- שרת ----------
const RESTART = "הספרייה והייצוא עוד לא פעילים בשרת: לסגור את חלון השרת ולהריץ שוב את start.bat";
let serverMissing = false;
async function call(url, body, method) {
  try {
    if (body === undefined) return await S.api.fetch(url);
    return await S.api.fetch(url, { method: method || "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) {
    if (e.message === "הכתובת לא נמצאה") { serverMissing = true; throw new Error(RESTART); }
    throw e;
  }
}

// ---------- גרסאות קודמות (שמירה אוטומטית בשרת) ----------
let autoTimer = 0, lastSent = "";
async function snapshot(reason, project) {
  const p = project || S.project.serialize();
  const mark = fingerprint(p);
  if (reason === "auto" && (mark === lastSent || serverMissing)) return false;
  await call("/api/library/history", { project: p, name: (p.ext && p.ext.export && p.ext.export.title) || "", reason });
  lastSent = mark;
  return true;
}
function autoSave() {
  autoTimer = 0;
  if (!hasContent() || isSample(S.project.serialize())) return;
  if (S.drag.busy()) { schedule(); return; }
  snapshot("auto").catch(e => console.warn("גרסה אוטומטית לא נשמרה", e));
}
// לא מאפסים את השעון בכל שינוי, כדי שגם בעבודה רצופה תישמר גרסה
const schedule = () => { if (!autoTimer && !serverMissing) autoTimer = setTimeout(autoSave, AUTO_DELAY); };
S.on("commit", () => { if (S.ready) schedule(); });

// עותק של המצב הנוכחי לפני שמוחקים או מחליפים אותו
function keepCopy(reason) {
  if (!S.ready || !hasContent()) return;
  const p = S.project.serialize();
  if (isSample(p)) return;
  S.store.set(LAST_KEY, JSON.stringify({ saved: new Date().toISOString(), reason, project: p }));
  snapshot(reason, p).catch(e => console.warn("עותק הגיבוי לא נשמר בשרת", e));
}
let loadingReason = "";
// כל החלפה של השיר (קובץ, MIDI, הקלטה, ספרייה) עוברת כאן לפני ההחלפה
S.on("beforeload", () => keepCopy(loadingReason || "replace"));

// ---------- אזהרות לפני מחיקה והחלפה ----------
function okToReplace() {
  return !dirty() || confirm("יש בשיר שינויים שלא נשמרו לקובץ או לספרייה.\nלהחליף בכל זאת? (עותק יישמר ב'גרסאות קודמות', ואפשר לבטל עם Ctrl+Z)");
}
function openProject(data, reason) {
  S.emit("beforeaction");
  loadingReason = reason || "replace";
  try { S.project.load(data); }
  finally { loadingReason = ""; }
  S.history.commit();
  markSaved();
}

S.actions.register(Object.assign({}, S.actions.get("project.clear"), {
  run() {
    if (!song.notes.length && !song.tray.length) return;
    const unsaved = dirty() ? "\nשימו לב: השיר לא נשמר לקובץ או לספרייה." : "";
    if (!confirm("למחוק את כל התווים?" + unsaved + "\nאפשר לבטל מיד עם Ctrl+Z, ועותק יישמר ב'גרסאות קודמות'.")) return;
    keepCopy("clear");
    S.transport.stop(); song.notes = []; song.tray = []; S.selection.clear(); S.history.commit();
  },
}));

// טעינת קובץ: מזהירים לפני שדורסים עבודה שלא נשמרה
$("fileIn").onchange = e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  f.text().then(t => {
    const data = JSON.parse(t);
    if (!data || !Array.isArray(data.notes)) throw new Error("קובץ לא תקין");
    if (okToReplace()) openProject(data);
  }).catch(err => { console.warn(err); alert("קובץ לא תקין"); });
};

S.actions.register(Object.assign({}, S.actions.get("project.save"), {
  run() {
    S.files.download(fileName("json"), new Blob([JSON.stringify(S.project.serialize(), null, 1)], { type: "application/json" }));
    markSaved();
  },
}));
S.actions.register(Object.assign({}, S.actions.get("midi.export"), {
  help: "קובץ תווים עם המילים, לתוכנות מוזיקה",
  run: () => S.files.download(fileName("mid"), new Blob([S.files.buildMidi()], { type: "audio/midi" })),
}));

// ---------- חלונות ----------
function makeDialog(id, title, wide) {
  const d = el("dialog", "ex" + (wide ? " wide" : ""));
  d.id = id;
  d.setAttribute("aria-label", title);
  const body = el("div"), msg = el("div", "ex-msg"), foot = el("div", "ex-foot");
  msg.setAttribute("role", "status");
  const close = S.btn("סגור", () => d.close());
  foot.append(close);
  d.append(el("h2", "", title), body, msg, foot);
  // קיצורי העריכה (Delete, Ctrl+Z, רווח) לא פועלים על השיר כשהחלון פתוח
  d.addEventListener("keydown", e => e.stopPropagation());
  document.body.append(d);
  return {
    el: d, body, foot, close,
    say: text => { msg.textContent = text || ""; },
    button(text, run, cls) { const b = S.btn(text, run, cls); foot.insertBefore(b, close); return b; },
    open() { if (!d.open) d.showModal(); },
  };
}
function field(label, input) {
  const l = el("label", "", label);
  l.append(input);
  return l;
}
function textInput(id) {
  const i = el("input"); i.type = "text"; i.id = id; i.maxLength = 120; i.dir = "auto";
  return i;
}
function select(id, options) {
  const s = el("select"); s.id = id;
  for (const [value, text] of options) s.add(new Option(text, value));
  return s;
}

// ---------- ספרייה ----------
const BUILTIN = [
  { name: "דף ריק", about: "בלי תווים, קצב 100, משקל 4/4", project: () => ({ version: 2, tempo: 100, bars: 8, notes: [], tray: [], bulk: "" }) },
  { name: "ואלס (3/4)", about: "דף ריק במשקל שלושה רבעים", project: () => ({ version: 2, tempo: 90, bars: 16, notes: [], tray: [], bulk: "", timeSigs: [{ bar: 0, num: 3, den: 4 }] }) },
  { name: "ניגון (6/8)", about: "דף ריק במשקל שש שמיניות", project: () => ({ version: 2, tempo: 90, bars: 16, notes: [], tray: [], bulk: "", timeSigs: [{ bar: 0, num: 6, den: 8 }] }) },
  { name: "תרגול הגייה", about: "סולם עולה ויורד על ההברה לָ — להחליף להברה שרוצים", project: () => ({
    version: 2, tempo: 80, bars: 8, tray: [], bulk: "",
    notes: [57, 59, 61, 62, 64, 62, 61, 59, 57].map((pitch, i) => ({ start: i, len: i === 8 ? 3 : 1, pitch, lyric: "לָ", wordEnd: true })),
  }) },
  { name: "שיר הדוגמה", about: "שלום עליכם", project: () => S.lego.sampleSong() },
];
const REASONS = { auto: "שמירה אוטומטית", clear: "לפני 'נקה הכול'", replace: "לפני טעינת שיר אחר", restore: "לפני שחזור גרסה", overwrite: "גרסה שנדרסה בספרייה" };
const when = iso => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("he-IL", { day: "numeric", month: "numeric", year: "2-digit", hour: "2-digit", minute: "2-digit" }); };

let lib = null, libTab = "songs", libName = null, libSeq = 0;
function libraryDialog() {
  if (lib) return lib;
  lib = makeDialog("libraryDialog", "הספרייה שלי");
  const tabs = el("div", "ex-tabs");
  for (const [key, text] of [["songs", "השירים שלי"], ["templates", "תבניות"], ["history", "גרסאות קודמות"]]) {
    const b = S.btn(text, () => showTab(key));
    b.dataset.tab = key;
    tabs.append(b);
  }
  const top = el("div", "ex-fields");
  libName = textInput("libName");
  const save = S.btn("", saveToLibrary, "primary");
  save.id = "libSave";
  top.append(field("שם", libName), save);
  const list = el("div", "ex-list");
  list.id = "libList";
  lib.body.append(tabs, top, list);
  Object.assign(lib, { tabs, top, save, list });
  return lib;
}
function row(title, sub, buttons) {
  const r = el("div", "ex-item"), text = el("div", "ex-info");
  text.append(el("b", "", title), el("small", "", sub));
  r.append(text, ...buttons);
  return r;
}
async function showTab(tab) {
  libTab = tab;
  const d = libraryDialog(), seq = ++libSeq;
  for (const b of d.tabs.children) b.classList.toggle("on", b.dataset.tab === tab);
  d.top.hidden = tab === "history";
  d.save.textContent = tab === "templates" ? "שמור את השיר כתבנית" : "שמור את השיר בספרייה";
  d.say("");
  d.list.replaceChildren();
  const builtin = () => tab !== "templates" ? [] : BUILTIN.map(t => row(t.name, t.about, [S.btn("פתח", () => openBuiltin(t), "primary")]));
  d.list.append(...builtin());
  let items;
  try { items = (await call("/api/library/" + tab)).items; }
  catch (e) { if (seq === libSeq) d.say(e.message); items = null; }
  if (seq !== libSeq) return;
  const rows = (items || []).map(item => {
    const sub = [when(item.saved), tab === "history" ? REASONS[item.reason] : "", `${item.notes} תווים`, item.preview].filter(Boolean).join(" · ");
    const buttons = [S.btn(tab === "history" ? "שחזר" : "פתח", () => openItem(tab, item), "primary")];
    if (tab !== "history") buttons.push(S.btn("להסיר", () => removeItem(tab, item), "danger", "הסרה מהספרייה"));
    const r = row(item.name || item.preview || "בלי שם", sub, buttons);
    r.dataset.id = item.id;
    return r;
  });
  d.list.replaceChildren(...builtin(), ...rows);
  if (tab === "history" && S.store.get(LAST_KEY)) {
    d.list.append(row("עותק אחרון בדפדפן", "המצב שלפני המחיקה או ההחלפה האחרונה", [S.btn("שחזר", restoreLocal)]));
  }
  if (items && !d.list.children.length) d.say(tab === "history" ? "עוד אין גרסאות קודמות. הן נשמרות לבד תוך כדי עבודה." : "עוד אין כאן שירים.");
}
async function saveToLibrary() {
  const d = lib, kind = libTab === "templates" ? "templates" : "songs", name = libName.value.trim();
  if (!name) { d.say("כתבו שם לשיר"); libName.focus(); return; }
  if (!hasContent()) { d.say("אין עדיין מה לשמור"); return; }
  d.save.disabled = true;
  try {
    S.emit("beforeaction");
    if (kind === "songs") setInfo(name);
    const same = (await call("/api/library/" + kind)).items.find(i => i.name === name);
    if (same && !confirm(`כבר יש בספרייה "${name}". להחליף אותו? (הגרסה הקודמת תישמר ב'גרסאות קודמות')`)) return;
    await call("/api/library/" + kind, { name, project: S.project.serialize(), id: same ? same.id : undefined });
    if (kind === "songs") markSaved();
    await showTab(kind);
    d.say("נשמר");
  } catch (e) {
    d.say("השמירה נכשלה: " + e.message);
  } finally {
    d.save.disabled = false;
  }
}
async function openItem(kind, item) {
  const d = lib;
  try {
    const data = await call(`/api/library/${kind}/${encodeURIComponent(item.id)}`);
    if (!okToReplace()) return;
    openProject(data.project, kind === "history" ? "restore" : "replace");
    // שחזור גרסה אינו "שמור": מזהירים שוב לפני שדורסים אותו
    if (kind !== "songs") S.store.set(MARK_KEY, "");
    d.el.close();
    S.say(kind === "history" ? "הגרסה שוחזרה (Ctrl+Z מחזיר)" : "השיר נפתח מהספרייה");
  } catch (e) {
    d.say("הפתיחה נכשלה: " + e.message);
  }
}
function openBuiltin(t) {
  if (!okToReplace()) return;
  openProject(t.project());
  lib.el.close();
  S.say("נפתחה התבנית: " + t.name);
}
function restoreLocal() {
  try {
    const data = JSON.parse(S.store.get(LAST_KEY)).project;
    if (!okToReplace()) return;
    openProject(data, "restore");
    lib.el.close();
    S.say("העותק שוחזר (Ctrl+Z מחזיר)");
  } catch (e) {
    lib.say("השחזור נכשל: " + e.message);
  }
}
async function removeItem(kind, item) {
  if (!confirm(`להסיר את "${item.name}" מהספרייה?`)) return;
  try {
    await call(`/api/library/${kind}/${encodeURIComponent(item.id)}`, {}, "DELETE");
    await showTab(kind);
  } catch (e) {
    lib.say(e.message);
  }
}
function openLibrary(tab) {
  const d = libraryDialog();
  libName.value = info.title;
  d.open();
  return showTab(tab || "songs");
}

// ---------- תווים להדפסה ו-MusicXML ----------
let sheet = null;
const KEYS = [["auto", "אוטומטי"], ["0", "בלי סימנים"], ...[1, 2, 3, 4, 5, 6].flatMap(n => [[String(n), `${n} ♯`], [String(-n), `${n} ♭`]])];
function sheetDialog() {
  if (sheet) return sheet;
  sheet = makeDialog("sheetDialog", "תווים עם מילים", true);
  const fields = el("div", "ex-fields");
  const title = textInput("sheetTitle"), credit = textInput("sheetCredit");
  const niqqud = el("input"); niqqud.type = "checkbox"; niqqud.checked = true; niqqud.id = "sheetNiqqud";
  const clef = select("sheetClef", [["auto", "אוטומטי"], ["treble", "סול"], ["treble8", "סול (קול גבר)"], ["bass", "פה"]]);
  const key = select("sheetKey", KEYS);
  const adv = el("span", "adv ex-fields");
  adv.append(field("מפתח", clef), field("סימני היתק", key));
  fields.append(field("שם השיר", title), field("מילים / לחן", credit), field("עם ניקוד", niqqud), adv);
  const frame = el("iframe"); frame.id = "sheetFrame"; frame.title = "תצוגה לפני הדפסה";
  sheet.body.append(fields, frame);
  const print = sheet.button("הדפס / שמור כ-PDF", () => { frame.contentWindow.focus(); frame.contentWindow.print(); }, "primary");
  const page = sheet.button("שמור את הדף", () => S.files.download(fileName("html"), new Blob([frame.srcdoc], { type: "text/html" })));
  const xml = sheet.button("MusicXML (לתוכנות תווים)", exportXml);
  Object.assign(sheet, { title, credit, niqqud, clef, key, frame, print, page, xml });
  for (const c of [title, credit, niqqud, clef, key]) c.onchange = refreshSheet;
  return sheet;
}
const sheetPayload = () => ({
  project: S.project.serialize(), title: info.title, credit: info.credit,
  niqqud: sheet ? sheet.niqqud.checked : true, clef: sheet ? sheet.clef.value : "auto", key: sheet ? sheet.key.value : "auto",
});
let sheetSeq = 0;
async function refreshSheet() {
  const d = sheet, seq = ++sheetSeq;
  setInfo(d.title.value, d.credit.value);
  d.print.disabled = d.page.disabled = true;
  d.say("מכין את הדף…");
  try {
    const res = await call("/api/export/sheet", sheetPayload());
    if (seq !== sheetSeq) return;
    d.frame.srcdoc = res.html;
    d.print.disabled = d.page.disabled = false;
    d.say((res.warnings || []).join(" · ") || "בחלון ההדפסה בוחרים 'שמור כ-PDF' כדי לקבל קובץ.");
  } catch (e) {
    if (seq === sheetSeq) { d.frame.srcdoc = ""; d.say(e.message); }
  }
}
async function exportXml() {
  const say = text => { if (sheet && sheet.el.open) sheet.say(text); else S.say(text); };
  try {
    const res = await call("/api/export/musicxml", sheetPayload());
    S.files.download(fileName("musicxml"), new Blob([res.xml], { type: "application/vnd.recordare.musicxml+xml" }));
    say(["קובץ MusicXML ירד", ...(res.warnings || [])].join(" · "));
  } catch (e) {
    say("הייצוא נכשל: " + e.message);
  }
}
function openSheet() {
  const d = sheetDialog();
  d.title.value = info.title; d.credit.value = info.credit;
  d.frame.srcdoc = "";
  d.open();
  return refreshSheet();
}

// ---------- וידאו קריוקי ----------
const renders = new Map();      // שם קובץ -> {label, offsetBeats, mark}
const noteMark = () => hash(JSON.stringify([song.notes.map(n => [n.start, n.len, n.pitch, n.lyric, n.ph]), song.tempoMap]));
// כל קובץ שירה שנוסף לרשימת התוצאות (גם מיקס) זמין לקריוקי
S.on("output", ({ file, meta, label }) => renders.set(file, { label, offsetBeats: (meta && meta.offsetBeats) || 0, mark: noteMark() }));

let karaoke = null;
function karaokeDialog() {
  if (karaoke) return karaoke;
  karaoke = makeDialog("karaokeDialog", "וידאו קריוקי");
  const title = textInput("karaokeTitle");
  const sound = select("karaokeAudio", []);
  const niqqud = el("input"); niqqud.type = "checkbox"; niqqud.checked = true; niqqud.id = "karaokeNiqqud";
  const fields = el("div", "ex-fields");
  fields.append(field("שם השיר", title), field("מה שומעים", sound), field("עם ניקוד", niqqud));
  const result = el("div"); result.id = "karaokeResult";
  karaoke.body.append(el("div", "hint", "המילים מופיעות שורה אחר שורה ונצבעות לפי השירה."), fields, result);
  const make = karaoke.button("צור וידאו", makeVideo, "primary");
  title.onchange = () => setInfo(title.value);
  Object.assign(karaoke, { title, sound, niqqud, result, make, busy: false });
  return karaoke;
}
async function openKaraoke() {
  const d = karaokeDialog();
  d.title.value = info.title;
  const now = noteMark(), previous = d.sound.value;
  const items = [...renders].reverse().map(([file, r]) =>
    new Option(`${r.label}${r.mark === now ? "" : " (השיר השתנה מאז)"} — ${file}`, file));
  d.sound.replaceChildren(...items, new Option("מנגינה בצלילים פשוטים (בלי שירה)", ""));
  if ([...d.sound.options].some(o => o.value === previous && previous)) d.sound.value = previous;
  d.open();
  if (d.busy) return;
  d.say(items.length ? "" : "לווידאו עם שירה: קודם לוחצים 'ליצור שירה'.");
  try {
    const st = await call("/api/export/info");
    d.make.disabled = !st.ffmpeg;
    if (!st.ffmpeg) d.say("כדי ליצור וידאו צריך להתקין במחשב את התוכנה החינמית ffmpeg.");
  } catch (e) {
    d.say(e.message);
  }
}
async function makeVideo() {
  const d = karaoke;
  if (d.busy) return;
  S.emit("beforeaction");
  setInfo(d.title.value);
  const file = d.sound.value, used = renders.get(file);
  d.busy = true; d.make.disabled = true;
  d.result.replaceChildren();
  d.say("מתחיל…");
  try {
    const started = await call("/api/export/karaoke", {
      project: S.project.serialize(), title: info.title, niqqud: d.niqqud.checked,
      audio: file || undefined, offsetBeats: used ? used.offsetBeats : 0,
    });
    const job = await S.api.waitJob(started.job, d.say);
    const url = `${S.api.base}/out/${encodeURIComponent(job.file)}`;
    const video = el("video"); video.controls = true; video.src = url;
    const link = el("a", "download", "הורד את הווידאו"); link.href = url; link.download = fileName("mp4");
    d.result.append(video, link);
    d.say("הווידאו מוכן");
    S.say("וידאו הקריוקי מוכן");
  } catch (e) {
    d.say("יצירת הווידאו נכשלה: " + e.message);
  } finally {
    d.busy = false; d.make.disabled = false;
  }
}

// ---------- פעולות וכפתורים ----------
const A = S.actions.register;
A({ id: "library.open", label: "הספרייה שלי", help: "שירים שמורים, תבניות וגרסאות קודמות", run: () => openLibrary("songs") });
A({ id: "library.history", label: "גרסאות קודמות", help: "חוזרים למצב שהיה קודם", run: () => openLibrary("history") });
A({ id: "library.templates", label: "תבניות", help: "מתחילים שיר חדש מתבנית", run: () => openLibrary("templates") });
A({ id: "export.sheet", label: "תווים להדפסה", help: "דף תווים עם המילים: להדפסה או לקובץ PDF", run: openSheet });
A({ id: "export.musicxml", label: "ייצוא MusicXML", help: "קובץ תווים לתוכנות כמו MuseScore", run: exportXml });
A({ id: "export.karaoke", label: "וידאו קריוקי", help: "סרטון שבו המילים נצבעות עם השירה", run: openKaraoke });

S.toolbar.add({ id: "btnLibrary", action: "library.open", group: "save", order: 5, cls: "big" });
S.toolbar.add({ id: "btnSheet", action: "export.sheet", group: "save", order: 24, cls: "big" });
S.toolbar.add({ id: "btnKaraoke", action: "export.karaoke", group: "save", order: 26, cls: "big" });
S.toolbar.add({ id: "btnXml", action: "export.musicxml", group: "save", order: 35, level: "advanced" });
for (const [id, action, order] of [["btnLibraryMenu", "library.open", 12], ["btnTemplates", "library.templates", 14],
  ["btnHistory", "library.history", 16], ["btnSheetMenu", "export.sheet", 42], ["btnXmlMenu", "export.musicxml", 44]]) {
  S.menu.add({ id, action, order, menu: "file", menuLabel: "סטודיו", group: "nav" });
}

S.exports = { dirty, markSaved, okToReplace, openProject, snapshot, openLibrary, openSheet, openKaraoke, setInfo, info: () => Object.assign({}, info), fileName };
})();
