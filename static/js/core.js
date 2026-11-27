/* ליבה: מצב השיר (ערוצים, קצב, משקל), אירועים, בחירה והיסטוריה. ראו static/ARCH.md */
(() => {
"use strict";
const S = window.Shira = window.Shira || {};

// ---------- כלים ----------
S.$ = id => document.getElementById(id);
S.el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
S.btn = (text, onclick, cls, title) => {
  const b = S.el("button", cls, text);
  b.type = "button";
  if (onclick) b.onclick = onclick;
  if (title) b.title = title;
  return b;
};
S.clampNum = (v, lo, hi, dflt) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : dflt; };
S.store = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); return true; } catch (e) { return false; } },
};
S.const = { PHRASE_GAP_SEC: 0.65, HISTORY_MAX: 200, MAX_BARS: 2000, AUTOSAVE_KEY: "shir-tool" };

// ---------- אירועים ----------
const listeners = {};
S.on = (name, fn) => {
  (listeners[name] = listeners[name] || []).push(fn);
  return () => { listeners[name] = listeners[name].filter(f => f !== fn); };
};
S.emit = (name, detail) => {
  for (const fn of (listeners[name] || []).slice()) { try { fn(detail); } catch (e) { console.error(e); } }
};

// ---------- השיר ----------
let nextId = 1;
S.newId = () => nextId++;
function makeTrack(props) {
  return Object.assign({ id: 1, name: "ערוץ 1", notes: [], tray: [], mute: false, solo: false, volume: 1, ext: {} }, props);
}
const song = S.song = {
  tracks: [makeTrack()],
  active: 0,
  tempoMap: [{ beat: 0, bpm: 100 }],        // beat ברבעים; הראשון תמיד 0
  timeSigs: [{ bar: 0, num: 4, den: 4 }],   // bar מאפס; הראשון תמיד 0
  bars: 8,
  get track() { return this.tracks[this.active] || this.tracks[0]; },
  get notes() { return this.track.notes; },
  set notes(v) { this.track.notes = v; },
  get tray() { return this.track.tray; },
  set tray(v) { this.track.tray = v; },
  get tempo() { return this.tempoMap[0].bpm; },
  set tempo(v) { this.tempoMap[0].bpm = v; },
  totalBeats() { return S.time.barToBeat(this.bars); },
};

S.tracks = {
  make: makeTrack,
  list: () => song.tracks,
  add(name, props) {
    const id = Math.max(0, ...song.tracks.map(t => t.id)) + 1;
    const t = makeTrack(Object.assign({ id, name: name || "ערוץ " + id }, props));
    song.tracks.push(t);
    return t;
  },
  // הערוץ הראשון (השיר) לא נמחק
  remove(index) {
    if (index <= 0 || index >= song.tracks.length) return false;
    S.emit("beforeaction");
    song.tracks.splice(index, 1);
    if (song.active >= index) song.active = Math.max(0, song.active - 1);
    S.selection.clear();
    return true;
  },
  setActive(index) {
    if (index < 0 || index >= song.tracks.length || index === song.active) return;
    S.emit("beforeaction");
    song.active = index;
    S.selection.clear();
    S.emit("track", index);
    S.emit("change");
  },
  // התווים שנשמעים בערוץ (בלי תווים מושתקים)
  audibleNotes: track => track.notes.filter(n => !n.muted),
  // ערוצים להשמעה, לפי השתק/סולו
  audible() {
    const solo = song.tracks.filter(t => t.solo);
    return solo.length ? solo : song.tracks.filter(t => !t.mute);
  },
};

// ---------- זמן: משקל ומפת קצב (יחידת המידה: רבע) ----------
const barLen = sig => sig.num * 4 / sig.den;
const sigAtBar = bar => { let s = song.timeSigs[0]; for (const x of song.timeSigs) if (x.bar <= bar) s = x; return s; };
S.time = {
  sigAtBar,
  barLength: bar => barLen(sigAtBar(bar)),
  barToBeat(bar) {
    const sigs = song.timeSigs;
    let beat = 0;
    for (let i = 0; i < sigs.length; i++) {
      const from = sigs[i].bar, to = i + 1 < sigs.length ? sigs[i + 1].bar : Infinity;
      if (bar <= from) break;
      beat += (Math.min(bar, to) - from) * barLen(sigs[i]);
    }
    return beat;
  },
  // {bar, start, len, sig} של התיבה שמכילה את הרגע
  barAt(beat) {
    const sigs = song.timeSigs;
    let start = 0;
    for (let i = 0; i < sigs.length; i++) {
      const len = barLen(sigs[i]), to = i + 1 < sigs.length ? sigs[i + 1].bar : Infinity;
      const span = (to - sigs[i].bar) * len;
      if (beat < start + span - 1e-9) {
        const n = Math.max(0, Math.floor((beat - start) / len + 1e-9));
        return { bar: sigs[i].bar + n, start: start + n * len, len, sig: sigs[i] };
      }
      start += span;
    }
    return { bar: 0, start: 0, len: 4, sig: sigs[0] };
  },
  // מספר התיבות הדרוש כדי להכיל עד beat
  barsFor(beat) {
    if (beat <= 0) return 1;
    return S.time.barAt(beat - 1e-6).bar + 1;
  },
  bpmAt(beat) { let v = song.tempoMap[0].bpm; for (const t of song.tempoMap) if (t.beat <= beat + 1e-9) v = t.bpm; return v; },
  beatToSec(beat) {
    const m = song.tempoMap;
    let sec = 0;
    for (let i = 0; i < m.length; i++) {
      const to = i + 1 < m.length ? m[i + 1].beat : Infinity;
      if (beat <= m[i].beat) break;
      sec += (Math.min(beat, to) - m[i].beat) * 60 / m[i].bpm;
    }
    return sec;
  },
  secToBeat(sec) {
    const m = song.tempoMap;
    let acc = 0;
    for (let i = 0; i < m.length; i++) {
      const to = i + 1 < m.length ? m[i + 1].beat : Infinity, span = (to - m[i].beat) * 60 / m[i].bpm;
      if (sec < acc + span) return m[i].beat + (sec - acc) * m[i].bpm / 60;
      acc += span;
    }
    return 0;
  },
  setTempoAt(beat, bpm) {
    bpm = S.clampNum(bpm, 30, 260, 100);
    beat = Math.max(0, beat);
    const hit = song.tempoMap.find(t => Math.abs(t.beat - beat) < 1e-9);
    if (hit) hit.bpm = bpm; else song.tempoMap.push({ beat, bpm });
    song.tempoMap.sort((a, b) => a.beat - b.beat);
  },
  removeTempoAt(beat) { if (beat > 0) song.tempoMap = song.tempoMap.filter(t => Math.abs(t.beat - beat) > 1e-9); },
  setTimeSig(bar, num, den) {
    if (!(num >= 1 && num <= 32) || ![1, 2, 4, 8, 16].includes(den)) return;
    bar = Math.max(0, bar);
    const hit = song.timeSigs.find(t => t.bar === bar);
    if (hit) Object.assign(hit, { num, den }); else song.timeSigs.push({ bar, num, den });
    song.timeSigs.sort((a, b) => a.bar - b.bar);
  },
  removeTimeSig(bar) { if (bar > 0) song.timeSigs = song.timeSigs.filter(t => t.bar !== bar); },
};

// ---------- תווים ----------
const NOTE_ORDER = ["start", "len", "pitch", "lyric", "wordEnd", "lineStart", "velocity"];
// עותק לשמירה: סדר שדות קבוע, וכל שדה נוסף (של מודולים) נשמר
function noteOut(n) {
  const o = { start: n.start, len: n.len, pitch: n.pitch, lyric: n.lyric };
  if (n.wordEnd !== undefined) o.wordEnd = n.wordEnd;
  if (n.lineStart) o.lineStart = true;
  if (n.velocity !== undefined) o.velocity = n.velocity;
  for (const k of Object.keys(n).sort()) if (k !== "id" && !NOTE_ORDER.includes(k) && n[k] !== undefined) o[k] = n[k];
  return o;
}
S.notes = {
  out: noteOut,
  sorted: list => (list || song.notes).slice().sort((a, b) => a.start - b.start || a.pitch - b.pitch),
  byId: id => song.notes.find(n => n.id === id) || null,
  // מוסיף תו לערוץ הפעיל (בלי commit)
  add(props) {
    const n = Object.assign({ start: 0, len: 1, pitch: 62, lyric: "" }, props, { id: S.newId() });
    song.notes.push(n);
    S.notes.fitBars();
    return n;
  },
  fitBars() {
    const end = Math.max(0, ...song.tracks.flatMap(t => t.notes.map(n => n.start + n.len)));
    if (end > song.totalBeats() + 1e-9) song.bars = S.time.barsFor(end);
  },
};

// ---------- בחירה (תו ראשי + קבוצה) ----------
const sel = new Set();
let primary = null;     // מזהה
const selectionChanged = () => S.emit("select", S.selection.primary);
S.selection = {
  get ids() { return [...sel]; },
  get primary() { return primary == null ? null : S.notes.byId(primary); },
  notes: () => song.notes.filter(n => sel.has(n.id)),
  has: n => !!n && sel.has(n.id),
  set(noteOrList, main) {
    const list = Array.isArray(noteOrList) ? noteOrList : noteOrList ? [noteOrList] : [];
    const m = main || list[list.length - 1];
    const same = (m ? m.id : null) === primary && list.length === sel.size && list.every(n => sel.has(n.id));
    sel.clear();
    for (const n of list) sel.add(n.id);
    primary = m ? m.id : null;
    if (!same) selectionChanged();
  },
  toggle(n) {
    if (sel.has(n.id)) { sel.delete(n.id); if (primary === n.id) primary = sel.size ? sel.values().next().value : null; }
    else { sel.add(n.id); primary = n.id; }
    selectionChanged();
  },
  clear() { if (!sel.size && primary == null) return; sel.clear(); primary = null; selectionChanged(); },
  prune() {
    const ids = new Set(song.notes.map(n => n.id));
    for (const id of [...sel]) if (!ids.has(id)) sel.delete(id);
    if (primary != null && !ids.has(primary)) { primary = null; selectionChanged(); }
  },
};

// ---------- היסטוריה אחת לכל הפרויקט ----------
const sections = new Map();     // name -> {save, load, reset, history}
S.sections = sections;
function snapshot() {
  const ext = {};
  for (const [name, s] of sections) if (s.history !== false && s.save) ext[name] = s.save();
  return JSON.stringify({
    tracks: song.tracks.map(t => Object.assign({}, t, { notes: t.notes.map(n => Object.assign({ id: n.id }, noteOut(n))) })),
    tempoMap: song.tempoMap, timeSigs: song.timeSigs, bars: song.bars, ext,
  });
}
let undoStack = [], redoStack = [], last = "";
const preCommit = [];      // רצים לפני הצילום, כדי שתוספת אוטומטית תהיה באותו צעד ביטול
function apply(s) {
  const o = JSON.parse(s);
  song.tracks = o.tracks; song.tempoMap = o.tempoMap; song.timeSigs = o.timeSigs; song.bars = o.bars;
  song.active = Math.min(song.active, song.tracks.length - 1);
  for (const [name, sec] of sections) {
    if (sec.history === false) continue;
    if (name in o.ext) { if (sec.load) sec.load(o.ext[name]); } else if (sec.reset) sec.reset();
  }
  last = s;
  S.selection.prune();
  S.emit("restore");
  S.emit("change");
  selectionChanged();
}
S.history = {
  // נקרא אחרי כל שינוי בנתונים: צעד ביטול אחד, ציור מחדש ושמירה אוטומטית
  commit() {
    for (const fn of preCommit) { try { fn(); } catch (e) { console.error(e); } }
    const s = snapshot();
    if (s !== last) {
      undoStack.push(last); if (undoStack.length > S.const.HISTORY_MAX) undoStack.shift();
      redoStack = []; last = s;
    }
    S.selection.prune();
    S.emit("change");
    S.emit("commit");
  },
  beforeCommit(fn) { preCommit.push(fn); },
  undo() { S.emit("beforeundo"); if (undoStack.length) { redoStack.push(last); apply(undoStack.pop()); S.emit("commit"); } },
  redo() { S.emit("beforeundo"); if (redoStack.length) { undoStack.push(last); apply(redoStack.pop()); S.emit("commit"); } },
  // מבטל שינוי שעוד לא נרשם (למשל גרירה שבוטלה ב-Escape)
  revert() { apply(last); },
  reset() { undoStack = []; redoStack = []; last = snapshot(); S.emit("history"); },
  get canUndo() { return undoStack.length > 0; },
  get canRedo() { return redoStack.length > 0; },
};

// ---------- אינטראקציה פעילה (גרירה): קיצורי עריכה לא פועלים בזמנה ----------
let active = null;      // {move(e), up(e), cancel(), lost()}
S.drag = {
  start(handler) { active = handler; },
  busy: () => !!active,
  cancel() { const d = active; active = null; if (d && d.cancel) d.cancel(); },
};
// mouseup שאבד (מעבר חלון, חלון מערכת): מסיימים את הגרירה במצב הנוכחי
function endLost() { const d = active; active = null; if (d) (d.lost || d.cancel || (() => {}))(); }
window.addEventListener("blur", endLost);
window.addEventListener("pointercancel", endLost);
window.addEventListener("mousemove", e => {
  if (!active) return;
  if (!(e.buttons & 1)) { endLost(); return; }
  if (active.move) active.move(e);
});
window.addEventListener("mouseup", e => {
  const d = active; active = null;
  if (d && d.up) d.up(e);
});
})();
