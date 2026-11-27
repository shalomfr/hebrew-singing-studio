/* קלט: נגינה במקלדת MIDI / מקלדת מחשב / קלידים על המסך, הקלטה בזמן אמת, הזנה צעד-צעד,
   שירה למיקרופון בלי להחליף את השיר, מבנה השיר (קטעים), כמה בתים על אותה מנגינה ומפה קטנה.
   הנתונים: note.vs = ההברות של הבתים הלא-פעילים; ext.verses ו-ext.songSections. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song, L = S.lyrics, view = S.view;
const EPS = 1e-6;
const clone = v => JSON.parse(JSON.stringify(v));
const noteEnd = n => n.start + n.len;
const songEnd = () => Math.max(0, ...song.tracks.flatMap(t => t.notes.map(noteEnd)));
const dialogOpen = () => !!document.querySelector("dialog[open]");

const css = el("style");
css.textContent = `
.in-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
.in-row:first-child{margin-top:0}
.in-piano{direction:ltr;display:flex;justify-content:safe center;position:relative;height:104px;margin-top:10px;user-select:none;max-width:100%;overflow-x:auto;touch-action:none}
.in-piano button{flex:none;border-radius:0 0 6px 6px;padding:0 0 4px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;font-size:11px;line-height:1.3}
.in-piano button.black{z-index:2}
button.in-rec{border-color:var(--bad)}
button.in-rec.on{background:var(--bad);border-color:var(--bad);color:#fff}
.in-mini{display:block;direction:ltr;width:100%;height:30px;margin-bottom:4px;flex:none;background:#0b0b0d;border:0;border-radius:8px;cursor:pointer}
.in-sec{display:flex;flex-wrap:wrap;gap:6px;align-items:center;border-top:1px solid var(--line);padding-top:6px;margin-top:6px}
.in-sec input[type=text]{width:130px}
.in-verses{display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center}
`;
document.head.append(css);

function select(id, options, value) {
  const s = el("select");
  s.id = id;
  for (const [v, text] of options) s.add(new Option(text, v));
  s.value = value;
  return s;
}
function labeled(text, control, help) {
  const l = el("label");
  l.append(document.createTextNode(text), control);
  if (help) l.dataset.help = help;
  return l;
}
function checkbox(id, on) {
  const c = el("input");
  c.type = "checkbox"; c.id = id; c.checked = on;
  return c;
}
function button(id, text, run, help, cls) {
  const b = S.btn(text, run, cls);
  b.id = id;
  if (help) b.dataset.help = help;
  return b;
}
const row = (...kids) => { const r = el("div", "in-row"); r.append(...kids); return r; };

// ====================================================================
// כמה בתים על אותה מנגינה
// הבית הפעיל נמצא על הלבנים עצמן (note.lyric), ולכן כל כלי הניקוד וההגייה פועלים עליו.
// ====================================================================
const verses = { ids: ["v1"], active: "v1", stash: {} };
let bulkVerse = "v1";           // לאיזה בית שייך הטקסט שבתיבה כרגע
let bulkCache = {};             // טקסט התיבה לפי בית, לצורך ביטול/שחזור
const bulk = $("bulk");
const resetVerses = () => { verses.ids = ["v1"]; verses.active = "v1"; verses.stash = {}; };

S.project.registerSection("verses", {
  save: () => verses.ids.length > 1 ? clone({ ids: verses.ids, active: verses.active, stash: verses.stash }) : undefined,
  load(d) {
    if (!d || !Array.isArray(d.ids) || !d.ids.length) { resetVerses(); return; }
    verses.ids = d.ids.map(String);
    verses.active = verses.ids.includes(d.active) ? d.active : verses.ids[0];
    verses.stash = d.stash && typeof d.stash === "object" ? clone(d.stash) : {};
  },
  reset: resetVerses,
});
S.project.addRenderFilter(out => { delete out.vs; });

const stashOf = id => verses.stash[id] || (verses.stash[id] = {});
function cellData(n) {
  const c = {};
  for (const k of ["lyric", ...L.SYL_KEYS]) if (n[k] !== undefined) c[k] = n[k];
  return c;
}
// note.vs מוחלף תמיד באובייקט חדש: שכפול לבנה מעתיק רק את ההפניה
function setNoteVerse(n, id, cell) {
  const vs = Object.assign({}, n.vs);
  if (cell && (cell.lyric || cell.lineStart)) vs[id] = cell; else delete vs[id];
  if (Object.keys(vs).length) n.vs = vs; else delete n.vs;
}
function writeBulkBox(text, flags) {
  bulk.value = text || "";
  bulk.dataset.flags = flags || "";
  bulk.dataset.restore = "1";
  bulk.dispatchEvent(new Event("input", { bubbles: true }));
}
// מחליף את ההברות שעל הלבנים בבית אחר (בלי commit)
function swapVerse(id) {
  const from = verses.active;
  for (const t of song.tracks) {
    for (const n of t.notes) {
      const next = n.vs && n.vs[id];
      const cur = cellData(n);
      setNoteVerse(n, from, cur);
      setNoteVerse(n, id, null);
      n.lyric = "";
      for (const k of L.SYL_KEYS) delete n[k];
      if (next) Object.assign(n, next);
    }
    const out = stashOf(from), into = stashOf(id);
    (out.trays || (out.trays = {}))[t.id] = t.tray;
    t.tray = (into.trays && into.trays[t.id]) || [];
  }
  bulkCache[from] = { bulk: bulk.value, flags: bulk.dataset.flags || "" };
  Object.assign(stashOf(from), { bulk: bulk.value, flags: bulk.dataset.flags || "" });
  const target = verses.stash[id] || {};
  delete verses.stash[id];
  verses.active = id;
  bulkVerse = id;
  writeBulkBox(target.bulk, target.flags);
}
function switchVerse(id) {
  if (!verses.ids.includes(id) || id === verses.active) return;
  S.emit("beforeaction");
  swapVerse(id);
  S.history.commit();
  S.phonemes.schedule();
  S.say(`עכשיו עורכים את בית ${verses.ids.indexOf(id) + 1}. המנגינה זהה, המילים שונות`);
}
function addVerse() {
  S.emit("beforeaction");
  let k = 1;
  while (verses.ids.includes("v" + k)) k++;
  const id = "v" + k;
  verses.ids.push(id);
  swapVerse(id);
  S.history.commit();
  S.say(`נוסף בית ${verses.ids.length}: כתבו את המילים שלו בתיבה ולחצו 'שים על המנגינה'`);
}
function removeVerse() {
  if (verses.ids.length < 2) return;
  const gone = verses.active, at = verses.ids.indexOf(gone);
  if (!confirm(`למחוק את המילים של בית ${at + 1}? (אפשר לבטל עם Ctrl+Z)`)) return;
  S.emit("beforeaction");
  swapVerse(verses.ids[at ? at - 1 : 1]);
  for (const t of song.tracks) for (const n of t.notes) setNoteVerse(n, gone, null);
  verses.ids.splice(at, 1);
  delete verses.stash[gone];
  delete bulkCache[gone];
  S.history.commit();
}
// מציב את מילות התיבה על הלבנים הקיימות, ושומר על המליזמות של הבית הראשון
function placeVerseWords(text) {
  const items = L.parseText(text);
  if (!items.length) { S.say("אין מילים בתיבה"); return false; }
  const base = verses.ids[0];
  if (verses.active !== base && !items.some(it => it.kind === "mel")) {
    const list = S.notes.sorted();
    const out = [];
    let i = 0;
    const isMel = n => n && n.vs && n.vs[base] && n.vs[base].lyric === "-";
    for (const it of items) {
      while (out.length && isMel(list[i])) { out.push({ kind: "mel" }); i++; }
      out.push(it); i++;
    }
    while (isMel(list[i])) { out.push({ kind: "mel" }); i++; }
    L.distributeItems(out);
  } else L.distributeItems(items);
  return true;
}
async function placeFromBox() {
  if (!bulk.value.trim()) { S.say("קודם כתבו את מילות הבית בתיבה"); return; }
  if (!song.notes.length) { S.say("אין עדיין מנגינה. לחצו 'לשים את המילים על התווים'"); return; }
  const id = verses.active;
  let text = bulk.value;
  if (window.ShiraNakdan && window.ShiraNakdan.buildText) {
    try { text = await window.ShiraNakdan.buildText(); }
    catch (e) { S.say("בלי ניקוד אוטומטי: " + e.message); }
  }
  if (id !== verses.active) return;
  if (placeVerseWords(text)) S.steps.set(2);
}
// לבנה שנמחקת: ההברות של הבתים האחרים ממתינות במגש של הבית שלהן
S.on("beforedelete", n => {
  if (!n.vs) return;
  for (const [id, c] of Object.entries(n.vs)) {
    if (!c.lyric || c.lyric === "-") continue;
    const st = stashOf(id), trays = st.trays || (st.trays = {});
    const { lyric, ...rest } = c;
    trays[song.track.id] = [...(trays[song.track.id] || []), Object.assign({ text: lyric }, rest)];
  }
  delete n.vs;
});
// ייבוא שמחליף את המנגינה: מילות הבתים האחרים עוברות למגשים שלהם, וסימוני הקטעים כבר לא שייכים
S.on("beforeimport", old => {
  for (const n of old) S.emit("beforedelete", n);
  if (song.tracks.length === 1) parts = [];
});
// עותק של השיר עם כל הבתים זה אחר זה
function allVersesProject() {
  const list = S.notes.sorted();
  if (!list.length) return null;
  const end = S.time.barToBeat(S.time.barsFor(Math.max(...list.map(noteEnd))));
  let total = 0, tempo = song.tempo;
  const notes = [];
  verses.ids.forEach((id, k) => {
    const src = list.map(n => {
      const c = id === verses.active ? cellData(n) : (n.vs && n.vs[id]) || { lyric: "" };
      const copy = Object.assign({}, n);
      delete copy.vs;
      for (const key of L.SYL_KEYS) delete copy[key];
      return Object.assign(copy, c);
    });
    if (k) src[0].lineStart = true;
    const part = S.project.forRender({ notes: src, offset: 0 });
    tempo = part.tempo;
    const len = song.tempoMap.length > 1 ? S.time.beatToSec(end) * tempo / 60 : end;
    for (const n of part.notes) { n.start += total; notes.push(n); }
    total += len;
  });
  return { version: 2, tempo, bars: Math.max(1, Math.ceil(total / 4)), notes };
}
function singAllVerses() {
  S.emit("beforeaction");
  if ($("btnSing").disabled) { S.say("עוד רגע — מכין שירה אחרת"); return; }
  const proj = allVersesProject();
  if (!proj || !proj.notes.some(n => n.lyric && n.lyric !== "-")) { S.say("אין עדיין תווים עם מילים"); return; }
  S.steps.set(3);
  S.sing.render(proj, 0, `כל הבתים (${verses.ids.length})`, false);
}
S.actions.register({ id: "verses.add", label: "בית", help: "בית נוסף: אותה מנגינה, מילים אחרות", run: addVerse });
S.actions.register({ id: "verses.sing", label: "שיר את כל הבתים", help: "מכין שירה של כל הבתים זה אחר זה", run: singAllVerses });

const verseBars = [];     // כל מקום שמציג את כפתורי הבתים
function renderVerses() {
  for (const v of verseBars) {
    v.box.replaceChildren();
    const many = verses.ids.length > 1;
    if (v.compact) v.box.hidden = !many;
    verses.ids.forEach((id, i) => {
      const on = id === verses.active;
      const b = S.btn("בית " + (i + 1), () => switchVerse(id), "in-verse" + (on ? " on" : ""));
      b.setAttribute("aria-pressed", String(on));
      b.dataset.help = "עורכים ושומעים את המילים של בית " + (i + 1);
      v.box.append(b);
    });
  }
  const many = verses.ids.length > 1;
  for (const id of ["verseRemove", "verseSing", "verseSing3"]) if ($(id)) $(id).hidden = !many;
}
function verseBar(compact) {
  const box = el("span", "in-verses");
  verseBars.push({ box, compact });
  return box;
}
{
  const body = S.panels.register({ id: "verses", step: 1, title: "עוד בתים לאותה מנגינה (לא חובה)", order: 20, fold: true });
  if (body) {
    const list = verseBar(false);
    list.id = "verseList";
    body.append(
      row(list,
        button("verseAdd", "בית", () => S.actions.run("verses.add"), "בית נוסף: אותה מנגינה, מילים אחרות"),
        button("verseRemove", "מחק בית", removeVerse, "מוחק את מילות הבית הנוכחי")),
      row(
        button("versePlace", "שים את המילים שבתיבה על המנגינה", () => { S.emit("beforeaction"); placeFromBox(); }, "המילים נכנסות לתווים הקיימים של הבית הנוכחי, בלי לשנות את המנגינה"),
        button("verseSing", "שיר את כל הבתים", () => S.actions.run("verses.sing"), "מכין שירה של כל הבתים זה אחר זה")));
  }
  S.toolbar.add({ el: verseBar(true), group: "melody", order: 60 });
  // מעל תיבת המילים: איזה בית נמצא עכשיו בתיבה
  const top = verseBar(true);
  top.id = "verseTop";
  bulk.before(top);
  S.toolbar.add({ el: button("verseSing3", "שיר את כל הבתים", () => S.actions.run("verses.sing"), "מכין שירה של כל הבתים זה אחר זה"), group: "save", order: 5 });
}
S.on("load", () => { bulkVerse = verses.active; bulkCache = {}; renderVerses(); });
// שיר שכבר יש בו כמה בתים: הלוח המקופל נפתח לבד, כדי שהם לא "ייעלמו"
S.on("load", () => { const fold = document.querySelector("#panel-verses details"); if (fold && verses.ids.length > 1) fold.open = true; });
// ביטול/שחזור של מעבר בית: גם תיבת המילים חוזרת לבית המתאים
S.on("restore", () => {
  if (verses.active === bulkVerse) return;
  bulkCache[bulkVerse] = { bulk: bulk.value, flags: bulk.dataset.flags || "" };
  bulkVerse = verses.active;
  const c = bulkCache[bulkVerse] || {};
  writeBulkBox(c.bulk, c.flags);
});
S.on("change", renderVerses);

// ====================================================================
// מבנה השיר: קטעים (פתיחה, בית, פזמון) והעתקת קטע שלם
// ====================================================================
const KINDS = ["פתיחה", "בית", "פזמון", "מעבר", "סיום"];
const KIND_COLORS = { "פתיחה": "#45426b", "בית": "#6b3550", "פזמון": "#8a4a22", "מעבר": "#523766", "סיום": "#24584a" };
let parts = [];                 // [{id, kind, name, bar, bars}]
S.project.registerSection("songSections", {
  save: () => parts.length ? clone(parts) : undefined,
  load: d => { parts = Array.isArray(d) ? clone(d).filter(p => p && Number.isInteger(p.bar) && p.bar >= 0 && p.bars >= 1) : []; },
  reset: () => { parts = []; },
});
const partRange = p => [S.time.barToBeat(p.bar), S.time.barToBeat(p.bar + p.bars)];
const sortParts = () => parts.sort((a, b) => a.bar - b.bar);

function addPart(kind, bar, bars) {
  S.emit("beforeaction");
  bar = Math.max(0, Math.round(bar)); bars = Math.max(1, Math.round(bars));
  if (bar + bars > S.const.MAX_BARS) { S.say("הקטע חורג מאורך השיר המרבי"); return null; }
  if (parts.some(p => bar < p.bar + p.bars && bar + bars > p.bar)) { S.say("כבר יש קטע בתיבות האלה — בחרו תיבות אחרות או הסירו אותו"); return null; }
  const id = Math.max(0, ...parts.map(p => p.id)) + 1;
  const count = parts.filter(p => p.kind === kind).length + 1;
  const part = { id, kind, name: kind + (count > 1 ? " " + count : ""), bar, bars };
  parts.push(part); sortParts();
  if (bar + bars > song.bars) song.bars = bar + bars;
  S.history.commit();
  return part;
}
// העתקת כל התווים של קטע (בכל הערוצים): מיד אחריו, או בסוף השיר
function copyPart(id, where) {
  S.emit("beforeaction");
  const p = parts.find(x => x.id === id);
  if (!p) return false;
  const [from, to] = partRange(p), len = to - from;
  const lastBar = Math.max(songEnd() > 0 ? S.time.barsFor(songEnd()) : 0, ...parts.map(x => x.bar + x.bars));
  const atBar = where === "after" ? p.bar + p.bars : lastBar;
  const grow = Math.max(song.bars, atBar) + p.bars;
  if (grow > S.const.MAX_BARS) { S.say("אין מקום: השיר יעבור את האורך המרבי"); return false; }
  const at = S.time.barToBeat(atBar);
  const sources = song.tracks.map(t => t.notes.filter(n => n.start >= from - EPS && n.start < to - EPS)
    .sort((a, b) => a.start - b.start).map(n => Object.assign(clone(S.notes.out(n)), { len: Math.min(n.len, to - n.start) })));
  const pushing = where === "after" && (songEnd() > at + EPS || parts.some(x => x.bar >= atBar));
  if (pushing) {
    for (const t of song.tracks) for (const n of t.notes) {
      if (n.start >= at - EPS) n.start += len;
      else if (noteEnd(n) > at + EPS) n.len = at - n.start;
    }
    for (const x of parts) if (x.bar >= atBar) x.bar += p.bars;
    for (const x of song.tempoMap) if (x.beat > 0 && x.beat >= at - EPS) x.beat += len;
    for (const x of song.timeSigs) if (x.bar > 0 && x.bar >= atBar) x.bar += p.bars;
    song.bars = Math.min(S.const.MAX_BARS, song.bars + p.bars);
  }
  if (atBar + p.bars > song.bars) song.bars = atBar + p.bars;
  song.tracks.forEach((t, i) => sources[i].forEach((n, k) => {
    const copy = Object.assign({}, n, { id: S.newId(), start: n.start - from + at });
    if (!k) copy.lineStart = true;
    t.notes.push(copy);
  }));
  const nid = Math.max(0, ...parts.map(x => x.id)) + 1;
  const count = parts.filter(x => x.kind === p.kind).length + 1;
  parts.push({ id: nid, kind: p.kind, name: p.kind + " " + count, bar: atBar, bars: p.bars });
  sortParts();
  S.notes.fitBars();
  S.history.commit();
  view.scrollToBeat(at);
  S.say(`"${p.name}" הועתק לתיבה ${atBar + 1} (אפשר לבטל)`);
  return true;
}
function removePart(id) {
  S.emit("beforeaction");
  parts = parts.filter(p => p.id !== id);
  S.history.commit();
}

const partKind = select("partKind", KINDS.map(k => [k, k]), "בית");
const partBar = el("input"); partBar.type = "number"; partBar.min = 1; partBar.value = 1; partBar.id = "partBar";
const partLen = el("input"); partLen.type = "number"; partLen.min = 1; partLen.value = 4; partLen.id = "partLen";
const partList = el("div"); partList.id = "partList";
function suggestPartBar() {
  const n = S.selection.primary;
  if (n) partBar.value = S.time.barAt(n.start).bar + 1;
  else partBar.value = Math.max(0, ...parts.map(p => p.bar + p.bars)) + 1;
}
let partsShown = "";
function renderParts() {
  const key = JSON.stringify(parts);
  if (key === partsShown) return;
  partsShown = key;
  partList.replaceChildren(...parts.map(p => {
    const line = el("div", "in-sec");
    line.dataset.part = p.id;
    const name = el("input"); name.type = "text"; name.dir = "rtl"; name.value = p.name; name.setAttribute("aria-label", "שם הקטע");
    name.onchange = () => { S.emit("beforeaction"); const x = parts.find(y => y.id === p.id); if (x) { x.name = name.value.trim() || x.kind; S.history.commit(); } };
    const act = (cls, text, run, help) => { const b = S.btn(text, run, cls); b.dataset.help = help; return b; };
    line.append(name, el("span", "hint", `תיבות ${p.bar + 1}–${p.bar + p.bars}`),
      act("part-play", "מכאן", () => { const [from] = partRange(p); S.transport.seek(from); S.transport.play(from); view.scrollToBeat(from); }, "מנגן מתחילת הקטע"),
      act("part-after", "⧉ העתק אחריו", () => copyPart(p.id, "after"), "מעתיק את כל הקטע ומכניס אותו מיד אחריו; מה שאחריו זז"),
      act("part-end", "⧉ העתק לסוף", () => copyPart(p.id, "end"), "מעתיק את כל הקטע לסוף השיר"),
      act("part-remove", "✕", () => removePart(p.id), "מסיר את הסימון בלבד; התווים נשארים"));
    return line;
  }));
}
{
  const body = S.panels.register({ id: "songSections", step: 2, title: "מבנה השיר: פתיחה, בית, פזמון", level: "advanced", order: 60, fold: true });
  if (body) body.append(
    row(labeled("קטע ", partKind), labeled("מתיבה ", partBar), labeled("אורך בתיבות ", partLen),
      button("partAdd", "סמן קטע", () => { if (addPart(partKind.value, +partBar.value - 1, +partLen.value || 4)) suggestPartBar(); }, "מסמן תיבות כקטע שאפשר לנגן ולהעתיק בשלמותו")),
    partList);
}
S.on("change", renderParts);
S.on("select", n => { if (n) suggestPartBar(); });

// ====================================================================
// נגינה: צליל חי, מקלדת מחשב, MIDI, הקלטה בזמן אמת והזנה צעד-צעד
// ====================================================================
let mode = "off";               // off | play | step | record
let octave = 60;                // הצליל של המקש A
let cursor = 0;                 // מקום ההזנה צעד-צעד
let stepStack = [];             // מה שהוזן, למחיקה לאחור
let rec = null;                 // הקלטה בזמן אמת
let lastStart = 0, selecting = false;
const sounding = new Map();     // pitch -> {osc, gain}
const heldBy = new Map();       // מקור (מקש/ערוץ MIDI) -> pitch

function soundOn(pitch, velocity) {
  soundOff(pitch);
  const ac = S.transport.context(), osc = ac.createOscillator(), gain = ac.createGain();
  osc.type = "triangle";
  osc.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12);
  const peak = 0.28 * Math.max(0.2, (velocity || 90) / 127);
  gain.gain.setValueAtTime(0, ac.currentTime);
  gain.gain.linearRampToValueAtTime(peak, ac.currentTime + 0.012);
  osc.connect(gain); gain.connect(ac.destination);
  osc.start();
  sounding.set(pitch, { osc, gain });
}
function soundOff(pitch) {
  const v = sounding.get(pitch);
  if (!v) return;
  sounding.delete(pitch);
  const t = S.transport.context().currentTime;
  v.gain.gain.cancelScheduledValues(t);
  v.gain.gain.setValueAtTime(v.gain.gain.value, t);
  v.gain.gain.linearRampToValueAtTime(0, t + 0.07);
  v.osc.stop(t + 0.09);
}
const lit = (pitch, on) => { const k = document.querySelector(`.in-piano [data-pitch="${pitch}"]`); if (k) k.classList.toggle("down", on); };

// כל מקורות הנגינה עוברים כאן. at = זמן האירוע בשעון השמע
function noteOn(source, pitch, velocity, at) {
  if (pitch < 0 || pitch > 127) return;
  if (heldBy.has(source)) noteOff(source, at);
  heldBy.set(source, pitch);
  soundOn(pitch, velocity);
  lit(pitch, true);
  if (rec) recOn(pitch, velocity, at);
  else if (mode === "step" && S.steps.current === 2) stepNote(pitch);
}
function noteOff(source, at) {
  const pitch = heldBy.get(source);
  if (pitch === undefined) return;
  heldBy.delete(source);
  if ([...heldBy.values()].includes(pitch)) return;
  soundOff(pitch);
  lit(pitch, false);
  if (rec) recOff(pitch, at);
}
const allOff = () => { for (const s of [...heldBy.keys()]) noteOff(s); };
window.addEventListener("blur", allOff);

// ---------- הצבת תווים שנקלטו (הקלטה / מיקרופון) ----------
const grid = () => +quantSel.value;
// מיישר לרשת, ושומר על קול יחיד: בלי חפיפות
function quantize(list, q) {
  const unit = q || 0.125;
  const snap = b => q ? Math.round(b / q) * q : Math.round(b * 96) / 96;
  const out = [];
  for (const n of list.slice().sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, snap(n.start));
    const len = Math.max(unit, snap(n.start + n.len) - start);
    const prev = out[out.length - 1];
    let at = start;
    if (prev && at < prev.start + unit - EPS) at = prev.start + unit;
    if (prev && noteEnd(prev) > at) prev.len = at - prev.start;
    out.push({ start: at, len, pitch: n.pitch });
  }
  return out;
}
// מוסיף תווים חדשים; הברות שהיו בתווים שנדרסו עוברות לתווים החדשים לפי הסדר
function mergeNotes(list, { replaceAll = false, fill = true } = {}) {
  S.emit("beforeaction");
  const hit = n => replaceAll || list.some(e => n.start < noteEnd(e) - EPS && noteEnd(n) > e.start + EPS);
  const removed = S.notes.sorted().filter(hit);
  const queue = [];
  for (const n of removed) {
    S.emit("beforedelete", n);
    if (L.isHead(n)) queue.push(L.cellOf(n));
  }
  song.notes = song.notes.filter(n => !removed.includes(n));
  const added = list.map(n => S.notes.add(Object.assign({}, n, { lyric: "" })));
  for (const n of added) {
    if (!fill) break;
    if (queue.length) L.writeCell(n, queue.shift());
    else if (song.tray.length) L.writeCell(n, L.fromTray(song.tray.shift()));
    else break;
  }
  for (const c of queue) L.toTray(c);
  S.notes.fitBars();
  S.history.commit();
  if (added.length) view.scrollToNote(added[0]);
  return added;
}
// לאן נכנסים תווים חדשים
function target() {
  const where = whereSel.value;
  if (where === "replace") return { from: 0, replaceAll: true };
  if (where === "cursor") {
    const n = S.selection.primary;
    return { from: n ? n.start : S.transport.startBeat, replaceAll: false };
  }
  const end = Math.max(0, ...song.notes.map(noteEnd));
  return { from: end ? Math.ceil(end - EPS) : 0, replaceAll: false };
}
const confirmReplaceAll = t => !t.replaceAll || !song.notes.length ||
  confirm("להחליף את כל המנגינה? המילים נשמרות ועוברות לתווים החדשים (אפשר לבטל)");

// ---------- מטרונום לספירה ולהקלטה ----------
function click(at, strong, nodes) {
  const ac = S.transport.context(), o = ac.createOscillator(), g = ac.createGain();
  o.frequency.value = strong ? 1600 : 1000;
  g.gain.setValueAtTime(strong ? 0.25 : 0.15, at);
  g.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
  o.connect(g); g.connect(ac.destination);
  o.start(at); o.stop(at + 0.06);
  nodes.push(o);
}
// ספירה של תיבה אחת; מחזיר את רגע ההתחלה בשעון השמע
function countIn(from, nodes) {
  const ac = S.transport.context();
  const bar = S.time.barAt(from), unit = 4 / bar.sig.den, sec = unit * 60 / S.time.bpmAt(from);
  const start = ac.currentTime + 0.12, count = bar.sig.num;
  for (let i = 0; i < count; i++) click(start + i * sec, i === 0, nodes);
  return start + count * sec;
}

// ---------- הקלטה בזמן אמת ----------
const beatAtTime = t => Math.max(rec.from, S.time.secToBeat(Math.max(0, S.time.beatToSec(rec.from) + t - rec.t0)));
const audioNow = () => S.transport.context().currentTime;
function recOn(pitch, velocity, at) {
  const t = (at === undefined ? audioNow() : at) - rec.latency;
  if (t < rec.t0 - 0.25) return;           // בזמן הספירה רק שומעים
  const beat = beatAtTime(t);
  if (rec.open) { rec.open.len = Math.max(0.01, beat - rec.open.start); rec.open = null; }
  // עוצמת ה-MIDI לא נשמרת על התו: velocity של תו הוא מהירות ההגייה (0.5 עד 2)
  rec.open = { start: beat, len: 0, pitch };
  rec.notes.push(rec.open);
}
function recOff(pitch, at) {
  if (!rec.open || rec.open.pitch !== pitch) return;
  const beat = beatAtTime((at === undefined ? audioNow() : at) - rec.latency);
  rec.open.len = Math.max(0.01, beat - rec.open.start);
  rec.open = null;
}
function startRecording() {
  if (rec || micRec) return;
  S.emit("beforeaction");
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const t = target();
  if (!confirmReplaceAll(t)) return;
  S.transport.stop();
  S.selection.clear();
  const ac = S.transport.context();
  const nodes = [];
  rec = { from: t.from, replaceAll: t.replaceAll, notes: [], open: null, nodes, latency: (ac.outputLatency || ac.baseLatency || 0) };
  rec.t0 = countIn(t.from, nodes);
  // שאר הערוצים מושמעים כליווי
  const base = S.time.beatToSec(t.from);
  for (const tr of S.tracks.audible()) {
    if (tr === song.track) continue;
    for (const n of S.tracks.audibleNotes(tr)) {
      if (n.start < t.from) continue;
      const at = rec.t0 + S.time.beatToSec(n.start) - base;
      nodes.push(S.transport.voice(n.pitch, at, S.time.beatToSec(noteEnd(n)) - S.time.beatToSec(n.start), null, tr.volume == null ? 1 : tr.volume));
    }
  }
  let nextClick = t.from;
  const tick = () => {
    if (!rec) return;
    const now = audioNow();
    while (clickBox.checked) {
      const at = rec.t0 + S.time.beatToSec(nextClick) - base;
      if (at > now + 0.3) break;
      const bar = S.time.barAt(nextClick);
      if (at >= now - 0.02) click(at, Math.abs(nextClick - bar.start) < EPS, rec.nodes);
      nextClick += 4 / bar.sig.den;
    }
    if (now >= rec.t0) view.scrollToBeat(beatAtTime(now), 80);
    S.grid.requestDraw(); drawMini();
    rec.raf = requestAnimationFrame(tick);
  };
  setMode("record");
  tick();
  S.say("אחרי הספירה — נגנו. רווח או 'עצור הקלטה' לסיום");
}
function stopRecording(discard) {
  if (!rec) return;
  const r = rec;
  const now = Math.max(r.t0, audioNow() - r.latency);
  if (r.open) r.open.len = Math.max(0.01, beatAtTime(now) - r.open.start);
  rec = null;
  cancelAnimationFrame(r.raf);
  for (const o of r.nodes) { try { o.stop(); } catch (e) {} }
  setMode("play");
  S.grid.requestDraw();
  if (discard) return;
  if (!r.notes.length) { S.say("לא נוגנו צלילים, שום דבר לא השתנה"); return; }
  const added = mergeNotes(quantize(r.notes, grid()), { replaceAll: r.replaceAll, fill: fillBox.checked });
  S.say(`הוקלטו ${added.length} תווים (Ctrl+Z לביטול)`);
}

// ---------- הזנה צעד-צעד ----------
const stepLen = () => +lenSel.value * (dotBox.checked ? 1.5 : 1);
function setCursor(beat) {
  cursor = Math.max(0, beat);
  view.scrollToBeat(cursor, 80);
  S.grid.requestDraw(); drawMini();
}
// על לבנה קיימת משתנה רק הגובה (המילים נשמרות); במקום ריק נוספת לבנה
function stepNote(pitch, melisma) {
  S.emit("beforeaction");
  const inside = song.notes.find(n => n.start <= cursor + EPS && noteEnd(n) > cursor + EPS);
  let n = inside, added = false, took = null;
  if (n) {
    n.pitch = pitch;
  } else {
    const next = Math.min(Infinity, ...song.notes.filter(x => x.start > cursor + EPS).map(x => x.start));
    const len = Math.min(stepLen(), next - cursor);
    if (cursor + len > S.time.barToBeat(S.const.MAX_BARS)) return;
    n = S.notes.add({ start: cursor, len, pitch, lyric: melisma ? "-" : "" });
    added = true;
    if (!melisma && fillBox.checked && song.tray.length) {
      took = song.tray.shift();
      L.writeCell(n, L.fromTray(took));
    }
  }
  stepStack.push({ id: n.id, added, start: cursor });
  selecting = true;
  S.selection.set(n);
  S.history.commit();
  selecting = false;
  setCursor(noteEnd(n));
}
function stepRest() { setCursor(cursor + stepLen()); stepStack.push({ id: null, added: false, start: cursor - stepLen() }); }
function stepMelisma() {
  const prev = S.notes.sorted().filter(n => noteEnd(n) <= cursor + EPS).pop();
  if (!prev) { S.say("אין תו קודם להמשיך"); return; }
  stepNote(prev.pitch, true);
}
function stepBack() {
  const last = stepStack.pop();
  if (!last) { setCursor(cursor - stepLen()); return; }
  const n = last.id == null ? null : S.notes.byId(last.id);
  if (n && last.added) L.deleteNote(n);       // ההברה חוזרת למגש
  setCursor(last.start);
}
S.on("select", n => { if (mode === "step" && n && !selecting) { setCursor(n.start); stepStack = []; } });
S.on("transport", t => {
  if (rec && t.playing) stopRecording(false);
  const s = S.transport.startBeat;
  if (s !== lastStart) { lastStart = s; if (mode === "step") { setCursor(s); stepStack = []; } }
  drawMini();
});

// ---------- מקלדת המחשב כפסנתר ----------
const KEYMAP = [["KeyA", "A"], ["KeyW", "W"], ["KeyS", "S"], ["KeyE", "E"], ["KeyD", "D"], ["KeyF", "F"], ["KeyT", "T"], ["KeyG", "G"],
  ["KeyY", "Y"], ["KeyH", "H"], ["KeyU", "U"], ["KeyJ", "J"], ["KeyK", "K"], ["KeyO", "O"], ["KeyL", "L"], ["KeyP", "P"], ["Semicolon", ";"]];
const keyOffset = new Map(KEYMAP.map(([code], i) => [code, i]));
const keyboardActive = () => mode !== "off" && S.steps.current === 2 && !dialogOpen() && !S.drag.busy();
const typingNow = () => {
  const a = document.activeElement;
  return !!a && (a.tagName === "TEXTAREA" || a.isContentEditable ||
    (a.tagName === "INPUT" && !["range", "file", "checkbox", "button", "radio"].includes(a.type)));
};
function setOctave(delta) {
  octave = Math.max(36, Math.min(84, octave + delta * 12));
  buildPiano();
  S.say(delta > 0 ? "אוקטבה למעלה" : "אוקטבה למטה");
}
function pianoKey(e) {
  if (!keyboardActive() || typingNow() || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (keyOffset.has(e.code)) { if (!e.repeat) noteOn("key:" + e.code, octave + keyOffset.get(e.code), 90); return true; }
  if (e.code === "KeyZ" || e.code === "KeyX") { if (!e.repeat) setOctave(e.code === "KeyX" ? 1 : -1); return true; }
  if (rec) {
    if (e.code === "Space" || e.code === "Escape") { if (!e.repeat) stopRecording(false); return true; }
    return e.code === "Delete" || e.code === "Backspace" || e.code === "Enter";
  }
  if (mode === "step") {
    if (e.code === "ArrowRight") { stepRest(); return true; }
    if (e.code === "ArrowLeft" || e.code === "Backspace") { stepBack(); return true; }
    if (e.code === "Minus") { if (!e.repeat) stepMelisma(); return true; }
  }
  if (e.code === "Escape") { closePanel(); return true; }
  return false;
}
window.addEventListener("keydown", e => {
  if (!pianoKey(e)) return;
  e.preventDefault(); e.stopPropagation();
}, true);
window.addEventListener("keyup", e => { if (heldBy.has("key:" + e.code)) { noteOff("key:" + e.code); e.preventDefault(); } }, true);

// ---------- Web MIDI ----------
let midi = null;
function onMidi(e) {
  const [status, pitch, velocity] = e.data;
  const kind = status & 0xf0, source = `midi:${e.target.id}:${status & 15}:${pitch}`;
  // חותמת הזמן של האירוע מתורגמת לשעון השמע
  const ac = S.transport.context();
  const at = ac.currentTime - Math.max(0, Math.min(0.5, (performance.now() - (e.timeStamp || performance.now())) / 1000));
  if (kind === 0x90 && velocity > 0) noteOn(source, pitch, velocity, at);
  else if (kind === 0x80 || kind === 0x90) noteOff(source, at);
}
function bindMidi() {
  const names = [];
  for (const input of midi.inputs.values()) {
    if (input.state === "disconnected") continue;
    input.onmidimessage = onMidi;
    names.push(input.name || "מקלדת MIDI");
  }
  midiInfo.textContent = names.length ? "מחובר: " + names.join(", ") : "לא נמצאו קלידים — חברו בכבל USB";
}
async function connectMidi() {
  if (!navigator.requestMIDIAccess) { midiInfo.textContent = "הדפדפן הזה לא תומך ב-MIDI (נסו Chrome או Edge)"; return; }
  try {
    midi = await navigator.requestMIDIAccess();
    midi.onstatechange = () => { allOff(); bindMidi(); };
    bindMidi();
  } catch (e) {
    midiInfo.textContent = "אין הרשאה לקלידים: " + e.message;
  }
}

// ---------- שירה למיקרופון והוספה לשיר ----------
let micRec = null, micBusy = false;
let loads = 0;                  // תמלול שהסתיים אחרי שנטען שיר אחר לא נכנס אליו
async function insertFromAudio(blob, t) {
  micBusy = true; updatePanel();
  const project = loads;
  try {
    S.say("מכין את ההקלטה…");
    const wav = await S.record.toWav(blob);
    const form = new FormData();
    form.append("audio", wav.blob, wav.name);
    form.append("tempo", String(S.time.bpmAt(t.from)));
    S.say("מזהה תווים…");
    const started = await S.api.fetch("/api/transcribe", { method: "POST", body: form });
    const job = await S.api.waitJob(started.job, S.say);
    const found = (job.notes || []).filter(n => n.len > 0);
    if (!found.length) throw new Error("לא זוהו תווים בהקלטה");
    if (project !== loads) { S.say("נטען שיר אחר — ההקלטה לא נוספה"); return; }
    if (!confirmReplaceAll(t)) { S.say("בוטל"); return; }
    // השקט שלפני הצליל הראשון לא נכנס לשיר
    const first = Math.min(...found.map(n => n.start));
    const shifted = found.map(n => ({ start: n.start - first + t.from, len: n.len, pitch: Math.round(n.pitch) }));
    const added = mergeNotes(quantize(shifted, grid()), { replaceAll: t.replaceAll, fill: fillBox.checked });
    S.say(`נוספו ${added.length} תווים מהשירה (Ctrl+Z לביטול)`);
  } catch (err) {
    S.say("זיהוי המנגינה נכשל: " + err.message);
  } finally {
    micBusy = false; updatePanel();
  }
}
let micStarting = false;
async function toggleMic() {
  if (micRec) { micRec.stop(); return; }
  if (rec || micBusy || micStarting) return;
  S.emit("beforeaction");
  const t = target();
  S.transport.stop();
  micStarting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
    const nodes = [], chunks = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(x => x.stop());
      for (const o of nodes) { try { o.stop(); } catch (e) {} }
      const dropped = micRec && micRec.dropped;
      micRec = null; updatePanel();
      if (!dropped) insertFromAudio(new Blob(chunks, { type: recorder.mimeType }), t);
    };
    recorder.start();
    micRec = recorder;
    updatePanel();
    S.say(`מקליט… שירו בקצב ${S.time.bpmAt(t.from)} ולחצו 'סיימתי לשיר'`);
  } catch (err) {
    S.say("אין גישה למיקרופון: " + err.message);
  } finally {
    micStarting = false;
  }
}

// ---------- לוח הנגינה ----------
const quantSel = select("inQuant", [["1", "רבע"], ["0.5", "שמינית"], ["0.25", "שש-עשרית"], ["0", "בלי יישור"]], "0.5");
const whereSel = select("inWhere", [["end", "בסוף השיר"], ["cursor", "מהתו הנבחר / הקו הכתום"], ["replace", "במקום כל המנגינה (המילים נשמרות)"]], "end");
const lenSel = select("inLen", [["4", "שלם (4 פעימות)"], ["2", "חצי (2)"], ["1", "רבע (1)"], ["0.5", "שמינית (½)"], ["0.25", "שש-עשרית (¼)"]], "1");
const dotBox = checkbox("inDot", false);
const clickBox = checkbox("inClick", true);
const fillBox = checkbox("inFill", true);
const midiInfo = el("span", "hint"); midiInfo.id = "midiInfo";
const piano = el("div", "in-piano"); piano.id = "inPiano";
const hint = el("div", "hint"); hint.id = "inHint";

const modeButtons = {
  play: button("inModePlay", "רק לנגן", () => { stopRecording(false); setMode("play"); }, "מנגנים ושומעים; שום דבר לא משתנה בשיר"),
  step: button("inModeStep", "צליל אחרי צליל", () => { stopRecording(false); setMode("step"); }, "כל לחיצה על קליד מוסיפה תו, או משנה את הגובה של התו הבא"),
};
const recBtn = button("inRecord", "הקלט נגינה", () => { if (rec) stopRecording(false); else startRecording(); }, "ספירה של תיבה, ואז כל מה שתנגנו הופך לתווים", "in-rec");
const micBtn = button("inMic", "שירה והוספה", toggleMic, "שרים או מזמזמים, והתווים נוספים לשיר בלי למחוק אותו", "in-rec");

const stepRow = row(labeled("אורך הצליל ", lenSel), labeled("מנוקד", dotBox),
  button("inRest", "הפסקה", stepRest, "מדלג קדימה (חץ ימינה)"),
  button("inMelisma", "‿ עוד צליל לאותה הברה", stepMelisma, "ההברה הקודמת נמשכת (מקש -)"),
  button("inBack", "מחק אחרון", stepBack, "מוחק את הצליל האחרון שהוזן (Backspace)"));

function buildPiano() {
  piano.replaceChildren();
  for (let i = 0; i < KEYMAP.length; i++) {
    const pitch = octave + i, black = [1, 3, 6, 8, 10].includes(pitch % 12);
    const k = el("button", black ? "black" : "white");
    k.type = "button";
    k.dataset.pitch = pitch;
    k.append(el("span", "", black ? "" : S.grid.noteName(pitch)), el("span", "", KEYMAP[i][1]));
    k.setAttribute("aria-label", "צליל " + S.grid.noteName(pitch));
    k.addEventListener("pointerdown", e => {
      e.preventDefault();
      if (typingNow()) document.activeElement.blur();
      const source = "pointer:" + e.pointerId;
      noteOn(source, pitch, 90);
      const up = () => { noteOff(source); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
    // הפעלה מהמקלדת (Enter/רווח על הקליד)
    k.addEventListener("click", e => { if (e.detail === 0) { noteOn("btn", pitch, 90); setTimeout(() => noteOff("btn"), 300); } });
    piano.append(k);
  }
}
const panelBody = S.panels.register({ id: "input", step: 2, title: "נגינה ושירה", order: 10 });
const panel = panelBody ? panelBody.parentNode : el("section");
panel.hidden = true;
if (panelBody) panelBody.append(
  row(modeButtons.play, recBtn, modeButtons.step, micBtn,
    button("inClose", "סגור", () => closePanel(), "סוגר את לוח הנגינה (Esc)")),
  row(labeled("לאן להוסיף ", whereSel, "איפה ייכנסו ההקלטה והשירה"),
    labeled("להלביש את המילים הממתינות", fillBox, "הברות שמחכות במגש נכנסות לתווים החדשים לפי הסדר"),
    labeled("תקתוק בהקלטה", clickBox)),
  stepRow,
  row(button("inMidi", "חבר קלידים (MIDI)", connectMidi, "מקלדת נגינה שמחוברת בכבל USB"), midiInfo,
    button("inOctDown", "▼ נמוך", () => setOctave(-1), "אוקטבה למטה (Z)"),
    button("inOctUp", "▲ גבוה", () => setOctave(1), "אוקטבה למעלה (X)")),
  Object.assign(row(labeled("יישור לקצב ", quantSel, "מתקן אי-דיוקים בזמן בהקלטה ובשירה")), { className: "in-row adv" }),
  piano, hint);

const HINTS = {
  play: "נגנו בלחיצה על הקלידים, במקלדת המחשב (האותיות שכתובות עליהם), או בקלידים שמחוברים בכבל.",
  step: "כל צליל מוסיף תו במקום הקו הכתום. על תו קיים רק הגובה משתנה. חץ ימינה = הפסקה, ⌫ = מחיקה, - = אותה הברה.",
  record: "מקליט. רווח או 'עצור הקלטה' לסיום.",
  off: "",
};
function updatePanel() {
  for (const [name, b] of Object.entries(modeButtons)) { b.classList.toggle("on", mode === name); b.setAttribute("aria-pressed", String(mode === name)); }
  recBtn.classList.toggle("on", !!rec);
  recBtn.textContent = rec ? "עצור הקלטה" : "הקלט נגינה";
  recBtn.disabled = !!micRec || micBusy;
  micBtn.classList.toggle("on", !!micRec);
  micBtn.textContent = micRec ? "סיימתי לשיר" : "שירה והוספה";
  micBtn.disabled = !!rec || micBusy;
  stepRow.hidden = mode !== "step";
  hint.textContent = HINTS[mode];
}
function setMode(next) {
  if (next === "step" && mode !== "step") {
    const n = S.selection.primary;
    cursor = n ? n.start : S.transport.startBeat;
    stepStack = [];
    view.scrollToBeat(cursor, 80);
  }
  mode = next;
  updatePanel();
  S.grid.requestDraw(); drawMini();
}
function openPanel() {
  panel.hidden = false;
  if (S.steps.current !== 2) S.steps.set(2);
  if (typingNow()) document.activeElement.blur();
  buildPiano();
  if (mode === "off") setMode("play");
  panel.scrollIntoView({ block: "nearest" });
}
function closePanel() {
  stopRecording(false);
  if (micRec) { micRec.dropped = true; micRec.stop(); }
  allOff();
  panel.hidden = true;
  setMode("off");
}
S.actions.register({ id: "input.toggle", label: "לנגן את המנגינה", help: "קלידים על המסך, מקלדת המחשב או קלידי MIDI; אפשר גם להקליט", run: () => { if (panel.hidden) openPanel(); else closePanel(); } });
S.toolbar.add({ id: "btnPiano", action: "input.toggle", group: "melody", order: 15, cls: "big" });
S.on("step", n => {
  if (n === 2) return;
  stopRecording(false);
  if (micRec) micRec.stop();
  allOff();
});
S.on("beforeload", () => { loads++; stopRecording(true); if (micRec) { micRec.dropped = true; micRec.stop(); } stepStack = []; });
S.on("beforeundo", () => stopRecording(false));

// קו ההזנה / ההקלטה על משטח הלבנים
S.grid.registerLayer((ctx, info) => {
  let beat = null, color = "#ffb36b";
  if (rec) {
    beat = audioNow() >= rec.t0 ? beatAtTime(audioNow()) : rec.from;
    color = "#ff5b6e";
    ctx.fillStyle = "rgba(255,91,110,.55)";
    for (const n of rec.notes) {
      const len = n === rec.open ? Math.max(0, beat - n.start) : n.len;
      ctx.fillRect(view.xOf(n.start), view.yOf(n.pitch) + 5, Math.max(3, len * view.bw), view.rowH - 10);
    }
  } else if (mode === "step") beat = cursor;
  if (beat == null) return;
  ctx.fillStyle = color;
  ctx.fillRect(view.xOf(beat) - 1, info.scrollY, 3, info.height);
}, 200);

// שמות הקטעים בראש המשטח
S.grid.registerLayer((ctx, info) => {
  if (!parts.length) return;
  const y = info.scrollY + view.RULER;
  ctx.font = 'bold 11px "Assistant", "Segoe UI"'; ctx.textBaseline = "middle"; ctx.textAlign = "right"; ctx.direction = "rtl";
  for (const p of parts) {
    const [from, to] = partRange(p);
    if (to < info.from || from > info.to) continue;
    const x = view.xOf(from), w = view.xOf(to) - x;
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = KIND_COLORS[p.kind] || "#555";
    ctx.fillRect(x + 1, y, w - 2, 14);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fff";
    ctx.fillText(p.name, Math.min(x + w - 6, Math.max(x + 60, info.scrollX + info.width - 8)), y + 7);
  }
}, 150);

// ====================================================================
// מפה קטנה של כל השיר
// ====================================================================
const mini = el("canvas", "in-mini");
mini.id = "miniMap";
mini.hidden = true;
mini.dataset.help = "מפת השיר כולו: לחיצה או גרירה קופצות למקום";
mini.setAttribute("aria-label", "מפת השיר");
$("editorWrap").insertBefore(mini, $("editor"));
const miniBase = document.createElement("canvas");
let miniDirty = true, miniQueued = false;
let miniPref = S.store.get("shir-minimap") || "auto";
const miniSel = select("miniMode", [["auto", "בשיר ארוך"], ["1", "תמיד"], ["0", "כבויה"]], miniPref);
miniSel.onchange = () => { miniPref = miniSel.value; S.store.set("shir-minimap", miniPref); miniChanged(); };
S.toolbar.add({ el: labeled("מפת השיר ", miniSel, "פס קטן שמראה את כל השיר"), group: "tools", level: "advanced", order: 60 });

function paintMini() {
  miniQueued = false;
  const sc = $("scroller");
  const wanted = miniPref === "1" || (miniPref === "auto" && sc.clientWidth > 0 && view.width > sc.clientWidth * 2);
  if (mini.hidden === wanted) { mini.hidden = !wanted; miniDirty = true; }
  if (!wanted) return;
  const w = mini.clientWidth, h = mini.clientHeight;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1, W = Math.round(w * dpr), H = Math.round(h * dpr);
  const total = Math.max(1, song.totalBeats()), x = beat => beat / total * w;
  if (mini.width !== W || mini.height !== H) { mini.width = W; mini.height = H; miniDirty = true; }
  if (miniDirty) {
    miniDirty = false;
    miniBase.width = W; miniBase.height = H;
    const c = miniBase.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.font = '11px "Assistant", "Segoe UI"'; c.textBaseline = "top"; c.textAlign = "center";
    for (const p of parts) {
      const [from, to] = partRange(p);
      c.globalAlpha = 0.35; c.fillStyle = KIND_COLORS[p.kind] || "#555";
      c.fillRect(x(from), 0, x(to) - x(from), h);
      c.globalAlpha = 1; c.fillStyle = "#f7f4ef";
      c.fillText(p.name, (x(from) + x(to)) / 2, 1, Math.max(1, x(to) - x(from) - 4));
    }
    const notes = song.notes;
    let lo = 127, hi = 0;
    for (const n of notes) { if (n.pitch < lo) lo = n.pitch; if (n.pitch > hi) hi = n.pitch; }
    const span = Math.max(12, hi - lo);
    for (const n of notes) {
      c.fillStyle = n.lyric ? "#b9b6bd" : "#ff3d8b";
      c.fillRect(x(n.start), h - 5 - (n.pitch - lo) / span * Math.max(6, h - 18), Math.max(1, x(n.len) - 0.5), 3);
    }
  }
  const c = mini.getContext("2d");
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, W, H);
  c.drawImage(miniBase, 0, 0);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const left = x(view.beatAt(sc.scrollLeft)), width = x(view.beatAt(sc.clientWidth));
  c.strokeStyle = "#ff8a3d"; c.lineWidth = 2;
  c.strokeRect(Math.min(left, w - 6) + 1, 1, Math.max(4, Math.min(width, w - left) - 2), h - 2);
  const T = S.transport;
  c.fillStyle = T.position != null ? "#f7f4ef" : "#ff8a3d";
  c.fillRect(x(T.position != null ? T.position : T.startBeat), 0, 1.5, h);
  if (mode === "step" || rec) {
    c.fillStyle = rec ? "#ff5b6e" : "#ffb36b";
    c.fillRect(x(rec ? (audioNow() >= rec.t0 ? beatAtTime(audioNow()) : rec.from) : cursor), 0, 2, h);
  }
}
function drawMini() {
  if (miniQueued) return;
  miniQueued = true;
  requestAnimationFrame(paintMini);
}
function miniChanged() { miniDirty = true; drawMini(); }
for (const name of ["change", "load", "layout", "zoom", "step", "mode", "track"]) S.on(name, miniChanged);
S.on("ready", miniChanged);
$("scroller").addEventListener("scroll", drawMini);
window.addEventListener("resize", miniChanged);
mini.addEventListener("mousedown", e => {
  if (e.button !== 0) return;
  e.preventDefault();
  const go = ev => {
    const r = mini.getBoundingClientRect(), sc = $("scroller");
    const beat = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * song.totalBeats();
    sc.scrollLeft = Math.max(0, view.xOf(beat) - sc.clientWidth / 2);
  };
  go(e);
  S.drag.start({ move: go });
});

buildPiano();
updatePanel();
renderVerses();

// ממשק לבדיקות ולמודולים אחרים
S.input = {
  noteOn, noteOff, open: openPanel, close: closePanel, connectMidi, mergeNotes, quantize, insertFromAudio,
  startRecording, stopRecording, get mode() { return mode; }, get cursor() { return cursor; }, get recording() { return !!rec; },
  verses: { get ids() { return verses.ids.slice(); }, get active() { return verses.active; }, add: addVerse, switch: switchVerse, remove: removeVerse, place: placeVerseWords, project: allVersesProject },
  parts: { list: () => clone(parts), add: addPart, copy: copyPart, remove: removePart },
};
})();
