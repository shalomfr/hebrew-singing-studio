/* שמירה וטעינה: פורמט גרסה 2 (תואם לאחור), הרחבות של מודולים, שמירה אוטומטית. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song;
const KEY = S.const.AUTOSAVE_KEY;

const SETTINGS = ["havara", "holamLita", "rStyle", "nakdanGenre", "dsSpeaker", "dsExpr", "octaveShift", "dsSteps", "dsDepth", "dsPitchSteps", "dsVelocity", "dsGender"];
const KNOWN = ["version", "tempo", "bars", "notes", "tray", "settings", "bulk", "bulkFlags", "tempoMap", "timeSigs", "tracks", "activeTrack", "ext"];
let extras = {};          // שדות לא מוכרים מקובץ שנטען נשמרים בחזרה
let orphanExt = {};       // הרחבות של מודול שלא נטען

const readSettings = () => Object.fromEntries(SETTINGS.filter(id => $(id)).map(id => [id, $(id).value]));
function applySettings(s) {
  if (!s || typeof s !== "object") return;
  for (const id of SETTINGS) {
    const e = $(id), v = s[id];
    if (!e || typeof v !== "string") continue;
    if (e.tagName === "SELECT" && ![...e.options].some(o => o.value === v)) continue;
    e.value = v;
  }
  S.emit("settings");
}

function cleanNote(n) {
  if (!n || typeof n !== "object") return null;
  const start = +n.start, len = +n.len, pitch = Math.round(+n.pitch);
  if (!Number.isFinite(start) || !Number.isFinite(len) || !Number.isFinite(pitch) || len <= 0 || start < 0 || pitch < 0 || pitch > 127) return null;
  const { id, start: _s, len: _l, pitch: _p, lyric, wordEnd, lineStart, velocity, ...rest } = n;
  const o = Object.assign({}, rest, { id: S.newId(), start, len, pitch, lyric: String(lyric || "") });
  if (typeof wordEnd === "boolean") o.wordEnd = wordEnd;
  if (lineStart) o.lineStart = true;
  if (Number.isFinite(velocity)) o.velocity = velocity;
  return o;
}
const cleanTray = t => Array.isArray(t) ? t.filter(x => x && typeof x.text === "string").map(x => Object.assign({}, x)) : [];
const cleanNotes = list => Array.isArray(list) ? list.map(cleanNote).filter(Boolean) : [];

const isDefaultSigs = () => song.timeSigs.length === 1 && song.timeSigs[0].num === 4 && song.timeSigs[0].den === 4;
const trackMeta = t => { const { notes, tray, ...meta } = t; return meta; };
const plainTrack = t => t.id === 1 && t.name === "ערוץ 1" && !t.mute && !t.solo && t.volume === 1 && !Object.keys(t.ext || {}).length &&
  Object.keys(t).every(k => ["id", "name", "notes", "tray", "mute", "solo", "volume", "ext"].includes(k));

function serialize() {
  const first = song.tracks[0];
  const o = Object.assign({}, extras, {
    version: 2, tempo: song.tempo, bars: song.bars,
    notes: S.notes.sorted(first.notes).map(S.notes.out), tray: first.tray,
    settings: readSettings(), bulk: $("bulk").value, bulkFlags: $("bulk").dataset.flags || "",
  });
  if (song.tempoMap.length > 1) o.tempoMap = song.tempoMap;
  if (!isDefaultSigs()) o.timeSigs = song.timeSigs;
  // ערוץ 1 נשמר ברמה העליונה; ב-tracks רק פרטיו, והערוצים הנוספים במלואם
  if (song.tracks.length > 1 || !plainTrack(first)) {
    o.tracks = song.tracks.map((t, i) => i === 0 ? trackMeta(t) : Object.assign(trackMeta(t), { notes: S.notes.sorted(t.notes).map(S.notes.out), tray: t.tray }));
    o.activeTrack = song.active;
  }
  const ext = Object.assign({}, orphanExt);
  for (const [name, s] of S.sections) if (s.save) { const v = s.save(); if (v !== undefined) ext[name] = v; }
  if (Object.keys(ext).length) o.ext = ext;
  return o;
}

// טוען גם קובצי פרויקט ישנים (גרסה 1, בלי wordEnd, מגש והגדרות)
function load(o) {
  if (!o || !Array.isArray(o.notes)) throw new Error("קובץ לא תקין");
  const notes = cleanNotes(o.notes);
  S.emit("beforeload");
  const first = S.tracks.make({ notes, tray: cleanTray(o.tray) });
  const tracks = [first];
  if (Array.isArray(o.tracks)) {
    o.tracks.forEach((t, i) => {
      if (!t || typeof t !== "object") return;
      if (i === 0) { const { notes: _n, tray: _t, ...meta } = t; Object.assign(first, meta); }
      else tracks.push(S.tracks.make(Object.assign({}, t, { notes: cleanNotes(t.notes), tray: cleanTray(t.tray) })));
    });
  }
  tracks.forEach((t, i) => { if (!Number.isInteger(t.id)) t.id = i + 1; });
  song.tracks = tracks;
  song.active = Number.isInteger(o.activeTrack) && o.activeTrack >= 0 && o.activeTrack < tracks.length ? o.activeTrack : 0;

  const tempo = S.clampNum(o.tempo, 30, 260, 100);
  const map = Array.isArray(o.tempoMap) ? o.tempoMap.filter(t => t && t.beat > 0 && Number.isFinite(+t.bpm))
    .map(t => ({ beat: +t.beat, bpm: S.clampNum(t.bpm, 30, 260, tempo) })).sort((a, b) => a.beat - b.beat) : [];
  song.tempoMap = [{ beat: 0, bpm: tempo }, ...map];
  const sigs = Array.isArray(o.timeSigs) ? o.timeSigs.filter(t => t && Number.isInteger(t.bar) && t.bar >= 0 && t.num >= 1 && t.num <= 32 && [1, 2, 4, 8, 16].includes(t.den))
    .map(t => ({ bar: t.bar, num: t.num, den: t.den })).sort((a, b) => a.bar - b.bar) : [];
  if (!sigs.length || sigs[0].bar !== 0) sigs.unshift({ bar: 0, num: 4, den: 4 });
  song.timeSigs = sigs;
  const lastEnd = Math.max(0, ...tracks.flatMap(t => t.notes.map(n => n.start + n.len)));
  song.bars = Math.max(1, Math.min(S.const.MAX_BARS, Math.round(+o.bars || 8)));
  if (lastEnd > song.totalBeats() + 1e-9) song.bars = S.time.barsFor(lastEnd);

  applySettings(o.settings);
  if (typeof o.bulk === "string") {
    $("bulk").value = o.bulk;
    $("bulk").dataset.flags = typeof o.bulkFlags === "string" ? o.bulkFlags : "";
    $("bulk").dataset.restore = "1";
  }
  extras = Object.fromEntries(Object.entries(o).filter(([k]) => !KNOWN.includes(k)));
  const ext = o.ext && typeof o.ext === "object" ? o.ext : {};
  orphanExt = Object.fromEntries(Object.entries(ext).filter(([k]) => !S.sections.has(k)));
  for (const [name, s] of S.sections) {
    try { if (name in ext) { if (s.load) s.load(ext[name]); } else if (s.reset) s.reset(); }
    catch (e) { console.error(e); }
  }
  S.selection.clear();
  S.emit("load");
}

// ---------- שמירה אוטומטית ----------
function persist() { S.store.set(KEY, JSON.stringify(serialize())); }

// החלפת התווים בערוץ הפעיל (ייבוא MIDI / הקלטה)
function importNotes(list, tempo, opts = {}) {
  S.emit("beforeload");
  S.emit("beforeimport", song.track.notes.slice());     // לפני שהתווים הישנים נעלמים
  song.track.notes = cleanNotes(list);
  song.track.tray = [];
  if (song.tracks.length === 1) {
    song.tempoMap = [{ beat: 0, bpm: S.clampNum(tempo, 30, 260, 100) }, ...(opts.tempoMap || []).filter(t => t.beat > 0)];
    song.timeSigs = opts.timeSigs && opts.timeSigs.length ? opts.timeSigs : [{ bar: 0, num: 4, den: 4 }];
    song.bars = 8;
  }
  S.notes.fitBars();
  S.selection.clear();
  S.emit("load");
  S.history.commit();
}

// ---------- עותק לשליחה למנוע השירה ----------
// מחיל תיקוני הגייה (note.ph) כפונמות ישירות, וממיר מפת קצב לקצב אחיד
const renderFilters = [];
function forRender(opts = {}) {
  const track = song.tracks[opts.trackIndex === undefined ? song.active : opts.trackIndex] || song.track;
  const source = opts.notes || S.notes.sorted(track.notes);
  const offset = opts.offset || 0;
  const base = S.time.bpmAt(offset), baseSec = S.time.beatToSec(offset);
  const toBeat = b => song.tempoMap.length > 1 ? (S.time.beatToSec(b) - baseSec) * base / 60 : b - offset;
  const notes = source.map((n, i) => {
    const out = S.notes.out(n);
    out.start = Math.max(0, toBeat(n.start));
    out.len = toBeat(n.start + n.len) - toBeat(n.start);
    if (out.ph && out.lyric && out.lyric !== "-") out.lyric = "[" + String(out.ph).replace(/[\[\]]/g, "").trim() + "]";
    for (const fn of renderFilters) fn(out, n, i, source);
    return out;
  });
  return { version: 2, tempo: base, bars: Math.max(1, Math.ceil(Math.max(0, ...notes.map(n => n.start + n.len)) / 4)), notes };
}

S.project = {
  serialize, load, persist, importNotes, forRender, cleanNote, readSettings, applySettings,
  addRenderFilter: fn => renderFilters.push(fn),
  registerSection(name, def) {
    S.sections.set(name, def);
    if (name in orphanExt) { if (def.load) def.load(orphanExt[name]); delete orphanExt[name]; }
  },
  registerSetting(id) { if (!SETTINGS.includes(id)) SETTINGS.push(id); },
  SETTINGS,
};
})();
