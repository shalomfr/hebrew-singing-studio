/* voices.js — קולות נוספים, הרמוניה, ליווי מדגימות אמיתיות, צליל, נשימות ומיקס/ייצוא.
   נרשמים כאן דרך window.Shira בלבד (ראו static/ARCH.md); הקוד רץ לפני ההפעלה. */
(() => {
"use strict";
const S = window.Shira;
if (!S) return;
const $ = S.$, el = S.el, song = S.song;
const EPS = 1e-6;
const MAX_TRACKS = 12;
const BREATH_MAX_GAP = 0.65;     // מעל זה המנוע פותח משפט חדש ואין נשימה
const PC = ["דו", "דו♯", "רה", "מי♭", "מי", "פה", "פה♯", "סול", "לה♭", "לה", "סי♭", "סי"];
const QUALITY = { maj: "", min: " מינור", dim: " מוקטן", aug: " מוגדל" };
const MODES = { major: "מז'ור", minor: "מינור", harmonic: "מינור הרמוני", freygish: "אהבה רבה (פריגיש)", misheberach: "מי שברך" };
const INTERVALS = { third_up: "טרצה מעל", third_down: "טרצה מתחת", sixth_down: "סקסטה מתחת", fifth_up: "קווינטה מעל", octave_down: "אוקטבה מתחת", octave_up: "אוקטבה מעל" };
const PATTERNS = {
  organ: { sustain: "אקורדים ארוכים", pulse: "פעימות", drone: "בורדון (צליל קבוע)" },
  guitar: { arpeggio: "פריטה באצבעות", strum: "פריטה מלאה", bass_chord: "בס ואקורד" },
};
const chordName = c => PC[c.root] + QUALITY[c.quality];

// ---------- הגדרות שנשמרות עם הפרויקט ----------
const defaults = () => ({
  acc: { instrument: "", pattern: "", volume: 0.5, per: "bar" },
  key: { tonic: "", mode: "" },
  overrides: {},          // "פעמה" -> [שורש, סוג]: אקורדים ששונו ביד
  fx: { reverb: 0, low: 0, mid: 0, high: 0, compress: 0.3, loudness: "-14", backing: false },
});
let cfg = defaults();
let ui = null;
S.project.registerSection("voices", {
  save: () => JSON.stringify(cfg) === JSON.stringify(defaults()) ? undefined : JSON.parse(JSON.stringify(cfg)),
  load(d) {
    const base = defaults();
    d = d && typeof d === "object" ? d : {};
    cfg = {
      acc: Object.assign(base.acc, d.acc), key: Object.assign(base.key, d.key),
      overrides: Object.assign({}, d.overrides), fx: Object.assign(base.fx, d.fx),
    };
    syncControls();
  },
  reset() { cfg = defaults(); syncControls(); },
});
S.lyrics.registerSyllableKey("breath");
const commit = () => S.history.commit();

// ---------- נשימות: מקצרים או מאריכים את התו שלפני, והמנוע מוסיף נשימה ברווח של רבע שנייה ומעלה ----------
const sungNotes = track => S.notes.sorted(track.notes).filter(n => n.lyric);
const trackOf = note => song.tracks.find(t => t.notes.includes(note));
S.project.addRenderFilter((out, note) => {
  const track = trackOf(note);
  if (!track || !note.lyric) return;
  const list = sungNotes(track), next = list[list.indexOf(note) + 1];
  if (!next || typeof next.breath !== "number") return;
  const end = S.time.beatToSec(note.start + note.len), nextStart = S.time.beatToSec(next.start), gap = nextStart - end;
  if (gap > BREATH_MAX_GAP) return;
  let newEnd = end;
  if (next.breath > 0 && gap < next.breath) newEnd = end - (next.breath - Math.max(0, gap));
  else if (next.breath === 0 && gap >= 0.25) newEnd = nextStart - 0.2;
  if (newEnd === end) return;
  const beat = Math.max(note.start + note.len * 0.35, S.time.secToBeat(newEnd));
  out.len *= (beat - note.start) / note.len;
});

// ---------- טווח, קטעים ואקורדים ----------
const lead = () => song.tracks[0];
const endOf = list => Math.max(0, ...list.map(n => n.start + n.len));
const hasWords = t => t.notes.some(S.lyrics.isHead);
const audibleSingers = () => S.tracks.audible().filter(hasWords);

function segments() {
  const end = Math.max(...song.tracks.map(t => endOf(t.notes)));
  const out = [];
  for (let bar = 0; bar < S.const.MAX_BARS; bar++) {
    const beat = S.time.barToBeat(bar);
    if (beat >= end - EPS) break;
    const len = S.time.barLength(bar);
    if (cfg.acc.per === "half") out.push({ beat, len: len / 2 }, { beat: beat + len / 2, len: len / 2 });
    else out.push({ beat, len });
  }
  return out;
}
const harmonySource = () => lead().notes.length ? lead().notes : song.notes;
const pick = n => ({ start: n.start, len: n.len, pitch: n.pitch });

// זיהוי אוטומטי, ועליו השינויים הידניים
async function chordPlan() {
  const segs = segments();
  if (!segs.length) throw new Error("אין עדיין תווים, ולכן אין ממה לזהות אקורדים");
  const res = await S.api.post("/api/voices/chords", { notes: harmonySource().map(pick), segments: segs, key: cfg.key });
  return {
    key: res.key,
    chords: res.chords.map(c => {
      const o = cfg.overrides[String(c.beat)];
      return { beat: c.beat, len: c.len, root: o ? o[0] : c.root, quality: o ? o[1] : c.quality, auto: c, manual: !!o };
    }),
  };
}

// מה לייצא: {from, to} ברבעים
function rangeOf(mode) {
  if (mode === "line" || mode === "selected") {
    const n = S.selection.primary;
    if (!n) throw new Error("יש לבחור תו קודם");
    const list = mode === "line" ? S.lyrics.lineOf(n).line : S.selection.notes();
    return { from: Math.min(...list.map(x => x.start)), to: endOf(list), whole: false };
  }
  if (mode === "bars") {
    const a = Math.round(S.clampNum(ui.barFrom.value, 1, song.bars, 1));
    const b = Math.round(S.clampNum(ui.barTo.value, a, song.bars, a));
    return { from: S.time.barToBeat(a - 1), to: S.time.barToBeat(b), whole: false };
  }
  return { from: 0, to: Math.max(...song.tracks.map(t => endOf(t.notes))), whole: true };
}

function notesInRange(track, range) {
  const list = S.notes.sorted(track.notes);
  if (range.whole) return list;
  const inside = list.filter(n => n.start >= range.from - EPS && n.start < range.to - EPS);
  // טווח שמתחיל באמצע הברה: מצרפים את תחילתה
  while (inside.length && inside[0].lyric === "-") {
    const i = list.indexOf(inside[0]);
    if (i <= 0) break;
    inside.unshift(list[i - 1]);
  }
  return inside;
}

// בונה את גוף הבקשה לשרת. onlyBand = השמעת הליווי בלבד
async function buildMix(rangeMode, format, onlyBand) {
  S.emit("beforeaction");
  const range = rangeOf(rangeMode);
  const singers = onlyBand ? [] : audibleSingers()
    // audible עשוי להחזיר עותק (בלי תווים מושתקים), ולכן מזהים ערוץ לפי id
    .map(track => ({ track, index: song.tracks.findIndex(t => t.id === track.id), notes: notesInRange(track, range) }))
    .filter(x => x.notes.some(S.lyrics.isHead));
  const offset = range.whole ? 0 : Math.min(range.from, ...singers.map(x => x.notes[0].start));
  const to = Math.max(range.to, ...singers.map(x => endOf(x.notes)));
  const zero = S.time.beatToSec(offset);
  const render = S.sing.renderPayload(null);
  delete render.project;
  const body = {
    format, render, duration: Math.max(0, S.time.beatToSec(to) - zero),
    tracks: singers.map(x => ({
      project: S.project.forRender({ notes: x.notes, offset }),
      speaker: x.index === 0 ? "" : x.track.speaker || "",
      volume: x.track.volume == null ? 1 : x.track.volume, pan: x.track.pan || 0, delayMs: x.track.delayMs || 0,
    })),
    leadNotes: lead().notes.filter(n => n.lyric).map(n => Object.assign(pick(n), { lyric: n.lyric })),
    master: { reverb: cfg.fx.reverb, low: cfg.fx.low, mid: cfg.fx.mid, high: cfg.fx.high, compress: cfg.fx.compress, loudness: cfg.fx.loudness },
  };
  if (cfg.acc.instrument) {
    const plan = await chordPlan();
    const chords = [];
    for (const c of plan.chords) {
      const a = Math.max(c.beat, offset), b = Math.min(c.beat + c.len, to);
      if (b - a < 0.2) continue;
      chords.push({ start: S.time.beatToSec(a) - zero, len: S.time.beatToSec(b) - S.time.beatToSec(a), beats: Math.max(1, Math.round(b - a)), root: c.root, quality: c.quality });
    }
    body.accompaniment = { instrument: cfg.acc.instrument, pattern: cfg.acc.pattern, volume: cfg.acc.volume, tonic: plan.key.tonic, chords };
  }
  const file = $("backIn") && $("backIn").files[0];
  if (!onlyBand && cfg.fx.backing && file) {
    const form = new FormData();
    form.append("audio", file);
    const up = await S.api.fetch("/api/voices/upload", { method: "POST", body: form });
    body.backing = { file: up.file, offset: zero + (parseFloat($("backOff").value) || 0), volume: parseFloat($("backVol").value) };
  }
  if (!body.tracks.length && !body.accompaniment) throw new Error("אין מה להכין: אין קול מושמע עם מילים, ולא נבחר ליווי");
  return { body, offset };
}

let busy = false, bandAudio = null;
function setBusy(on) {
  busy = on;
  for (const b of [$("btnSing"), $("btnSingSel"), ui.mixWav, ui.mixMp3, ui.listenBand]) if (b) b.disabled = on;
}
const report = msg => { $("prog").textContent = msg; S.say(msg); };

async function mixSong(rangeMode, format) {
  if (busy) return null;
  setBusy(true);
  try {
    const { body, offset } = await buildMix(rangeMode, format, false);
    const res = await S.sing.runJob("/api/voices/mix", body);
    if (!res || !res.file) return null;
    const meta = { offsetBeats: offset, tempo: S.time.bpmAt(offset) };
    const label = `מיקס: ${body.tracks.length} קולות` + (body.accompaniment ? " + ליווי" : "") + (body.backing ? " + קובץ ליווי" : "");
    const audio = S.sing.addOut(label, res.file, meta);
    if (res.wav && res.wav !== res.file) {
      const link = el("a", "download", "גם כ-WAV");
      link.href = `${S.api.base}/out/${encodeURIComponent(res.wav)}`;
      link.download = res.wav;
      audio.parentElement.append(" ", link);
    }
    S.emit("rendered", { file: res.wav || res.file, meta, label, audio });
    return res;
  } catch (err) {
    report("שגיאה: " + err.message);
    return null;
  } finally {
    setBusy(false);
  }
}

async function listenBand() {
  if (busy) return;
  if (!cfg.acc.instrument) { S.say("קודם בוחרים כלי ליווי"); return; }
  setBusy(true);
  try {
    const { body } = await buildMix(ui.range.value, "wav", true);
    const res = await S.sing.runJob("/api/voices/mix", body);
    if (!res || !res.file) return;
    S.transport.stop();
    if (bandAudio) bandAudio.pause();
    bandAudio = new Audio(`${S.api.base}/out/${encodeURIComponent(res.file)}`);
    ui.bandPlayer.replaceChildren(bandAudio);
    bandAudio.controls = true;
    bandAudio.play().catch(() => {});
  } catch (err) {
    report("שגיאה: " + err.message);
  } finally {
    setBusy(false);
  }
}

// ---------- ערוצים ----------
const roomForTracks = n => {
  if (song.tracks.length + n <= MAX_TRACKS) return true;
  S.say(`אפשר עד ${MAX_TRACKS} קולות`);
  return false;
};
async function harmonyNotes(interval) {
  const source = S.notes.sorted(lead().notes);
  if (!source.length) throw new Error("אין עדיין מנגינה בקול הראשון");
  const res = await S.api.post("/api/voices/harmony", { notes: source.map(pick), interval, key: cfg.key });
  return {
    key: res.key,
    notes: source.map((n, i) => {
      const copy = Object.assign(S.notes.out(n), { id: S.newId(), pitch: res.pitches[i] });
      delete copy.breath;
      if (n.breath !== undefined) copy.breath = n.breath;
      return copy;
    }),
  };
}
async function addVoices(parts) {
  S.emit("beforeaction");
  if (!roomForTracks(parts.length)) return;
  const first = lead();
  try {
    const made = [];
    for (const p of parts) made.push(Object.assign({}, p, await harmonyNotes(p.interval)));
    if (lead() !== first) return;     // הפרויקט הוחלף בינתיים
    for (const p of made) {
      S.tracks.add(p.name, { notes: p.notes, speaker: p.speaker, volume: p.volume, pan: p.pan, delayMs: p.delayMs, harmonyOf: p.interval });
    }
    S.notes.fitBars();
    commit();
    const k = made[0].key;
    S.say(`נוספו ${made.length} קולות לפי הסולם ${PC[k.tonic]} ${MODES[k.mode]}`);
  } catch (err) {
    report("שגיאה: " + err.message);
  }
}
const addHarmony = () => {
  const interval = ui.interval.value;
  return addVoices([{ interval, name: "קול שני: " + INTERVALS[interval], speaker: "tiger_fresh", volume: 0.7, pan: 0.35, delayMs: 12 }]);
};
const addChoir = () => addVoices([
  { interval: "third_up", name: "מקהלה: טרצה מעל", speaker: "tiger_fresh", volume: 0.55, pan: -0.6, delayMs: 14 },
  { interval: "third_down", name: "מקהלה: טרצה מתחת", speaker: "tiger_electric", volume: 0.5, pan: 0.6, delayMs: 22 },
  { interval: "octave_down", name: "מקהלה: בס", speaker: "tiger_disco", volume: 0.5, pan: 0.1, delayMs: 8 },
]);
async function refreshHarmony(track) {
  S.emit("beforeaction");
  if (!confirm(`להחליף את התווים של "${track.name}" בהרמוניה חדשה לפי המנגינה? (אפשר לבטל)`)) return;
  try {
    const made = await harmonyNotes(track.harmonyOf);
    if (!song.tracks.includes(track)) return;
    track.notes = made.notes;
    S.selection.clear();
    commit();
  } catch (err) {
    report("שגיאה: " + err.message);
  }
}
function addEmpty() {
  S.emit("beforeaction");
  if (!roomForTracks(1)) return;
  S.tracks.add("קול " + (song.tracks.length + 1), { speaker: "", pan: 0 });
  commit();
}
function removeTrack(track) {
  S.emit("beforeaction");
  if (!confirm(`למחוק את "${track.name}" על כל התווים שבו? (אפשר לבטל)`)) return;
  if (S.tracks.remove(song.tracks.indexOf(track))) commit();
}
function editTrack(track) {
  S.tracks.setActive(song.tracks.indexOf(track));
  S.steps.set(2);
  S.say(`עכשיו עורכים את: ${track.name}`);
}
function shiftOctave(track, by) {
  S.emit("beforeaction");
  if (track.notes.some(n => n.pitch + by < 0 || n.pitch + by > 127)) return;
  for (const n of track.notes) n.pitch += by;
  commit();
}

// ---------- בניית הממשק ----------
function select(options, value, onchange, help) {
  const s = el("select");
  for (const [v, text] of Object.entries(options)) s.add(new Option(text, v));
  if (value !== undefined) s.value = value;
  if (onchange) s.onchange = () => onchange(s.value);
  if (help) s.dataset.help = help;
  return s;
}
const field = (text, control, cls) => { const l = el("label", cls || "", text); l.append(control); return l; };
const row = (...nodes) => { const d = el("div", "row"); d.append(...nodes); return d; };
function slider(min, max, step, value, onchange, help) {
  const i = el("input");
  i.type = "range"; i.min = min; i.max = max; i.step = step; i.value = value;
  i.onchange = () => onchange(+i.value);
  if (help) i.dataset.help = help;
  return i;
}

function trackCard(track, index) {
  const card = el("div", "vt-card" + (index === song.active ? " on" : ""));
  card.dataset.track = index;
  const name = el("input", "vt-name adv");
  name.type = "text"; name.value = track.name;
  name.onchange = () => { track.name = name.value.trim() || track.name; commit(); };
  const title = el("b", "vt-title", index === 0 ? "המנגינה" : "" + track.name);
  const toggle = (key, text, help) => {
    const b = S.btn(text, () => { S.emit("beforeaction"); track[key] = !track[key]; commit(); }, "vt-" + key + (track[key] ? " on" : ""));
    b.setAttribute("aria-pressed", String(!!track[key]));
    b.dataset.help = help;
    return b;
  };
  const line = row(title, name, toggle("mute", "השתק", "הקול הזה לא יישמע"), toggle("solo", "רק אותו", "שומעים רק את הקולות המסומנים"),
    field("עוצמה", slider(0, 1.5, 0.05, track.volume == null ? 1 : track.volume, v => { track.volume = v; commit(); })));
  if (index === 0) line.append(el("span", "hint", "הזמר: לפי הבחירה למעלה"));
  else {
    const singers = Object.assign({ "": "כמו המנגינה" }, Object.fromEntries([...$("dsSpeaker").options].map(o => [o.value, o.textContent])));
    line.append(field("זמר", select(singers, track.speaker || "", v => { track.speaker = v; commit(); })));
  }
  line.append(S.btn("לערוך תווים", () => editTrack(track), "vt-edit"));
  if (track.harmonyOf) {
    const b = S.btn("↻ עדכן לפי המנגינה", () => refreshHarmony(track));
    b.dataset.help = "אחרי ששיניתם את המנגינה: בונה את הקול הזה מחדש";
    line.append(b);
  }
  if (index > 0) line.append(S.btn("למחוק", () => removeTrack(track), "vt-del danger", "מחיקת הקול"));
  const pro = row(
    field("ימין–שמאל", slider(-1, 1, 0.1, track.pan || 0, v => { track.pan = v; commit(); }, "מיקום הקול ברמקולים: שמאלה = שמאל, ימינה = ימין")),
    field("איחור (מ\"ש)", (() => {
      const i = el("input"); i.type = "number"; i.min = 0; i.max = 200; i.value = track.delayMs || 0;
      i.onchange = () => { track.delayMs = S.clampNum(i.value, 0, 200, 0); commit(); };
      return i;
    })()),
    S.btn("אוקטבה למעלה", () => shiftOctave(track, 12)), S.btn("אוקטבה למטה", () => shiftOctave(track, -12)));
  pro.classList.add("adv");
  card.append(line, pro);
  return card;
}

function chordSelect(chord) {
  const options = { "": "אוטומטי: " + chordName(chord.auto) };
  for (const q of ["maj", "min", "dim"]) PC.forEach((_, root) => { options[root + ":" + q] = chordName({ root, quality: q }); });
  const key = String(chord.beat);
  const s = select(options, chord.manual ? chord.root + ":" + chord.quality : "", v => {
    if (v) { const [root, q] = v.split(":"); cfg.overrides[key] = [+root, q]; } else delete cfg.overrides[key];
    commit();
  });
  s.dataset.beat = key;
  const bar = S.time.barAt(chord.beat);
  return field(`תיבה ${bar.bar + 1}${chord.beat - bar.start > EPS ? " ב" : ""}`, s, chord.manual ? "vt-manual" : "");
}
let chordTicket = 0;
async function renderChords() {
  if (!ui || !ui.chordsBox.open || !$("voicesFold").open) return;
  const ticket = ++chordTicket;
  try {
    const plan = await chordPlan();
    if (ticket !== chordTicket) return;
    ui.keyShown.textContent = `הסולם: ${PC[plan.key.tonic]} ${MODES[plan.key.mode]}`;
    ui.chordList.replaceChildren(...plan.chords.map(chordSelect));
  } catch (err) {
    if (ticket === chordTicket) ui.chordList.replaceChildren(el("div", "hint", err.message));
  }
}

function syncControls() {
  if (!ui) return;
  const kind = cfg.acc.instrument === "harmonium" ? "organ" : "guitar";
  ui.instrument.value = cfg.acc.instrument;
  ui.pattern.replaceChildren(...Object.entries(PATTERNS[kind]).map(([v, t]) => new Option(t, v)));
  ui.pattern.value = PATTERNS[kind][cfg.acc.pattern] ? cfg.acc.pattern : Object.keys(PATTERNS[kind])[0];
  ui.accVolume.value = cfg.acc.volume;
  ui.per.value = cfg.acc.per;
  ui.tonic.value = cfg.key.tonic;
  ui.mode.value = cfg.key.mode;
  ui.reverb.value = ["0", "0.25", "0.6"].includes(String(cfg.fx.reverb)) ? String(cfg.fx.reverb) : "0.25";
  for (const k of ["low", "mid", "high", "compress"]) ui[k].value = cfg.fx[k];
  ui.loudness.value = String(cfg.fx.loudness);
  ui.useBacking.checked = !!cfg.fx.backing;
}

function summary() {
  const n = audibleSingers().length, band = ui.instrument.selectedOptions[0];
  const parts = [n > 1 ? `${n} קולות` : "קול אחד"];
  if (cfg.acc.instrument && band) parts.push("ליווי " + band.textContent);
  if (+cfg.fx.reverb > 0) parts.push("הדהוד");
  return parts.join(" + ");
}
const needsMix = () => {
  const singers = audibleSingers();
  return singers.length > 1 || (singers.length === 1 && singers[0].id !== lead().id) || !!cfg.acc.instrument || +cfg.fx.reverb > 0;
};

function refresh() {
  if (!ui) return;
  ui.tracks.replaceChildren(...song.tracks.map(trackCard));
  ui.summary.textContent = needsMix() ? `'ליצור שירה' יכין: ${summary()}` : "";
  ui.barFrom.max = ui.barTo.max = song.bars;
  ui.barsBox.hidden = ui.range.value !== "bars";
  ui.tabs.hidden = song.tracks.length < 2;
  ui.tabs.replaceChildren(el("span", "hint", "עורכים את:"), ...song.tracks.map((t, i) => {
    const b = S.btn(i === 0 ? "המנגינה" : t.name, () => S.tracks.setActive(i), i === song.active ? "on" : "");
    b.dataset.trackTab = i;
    b.setAttribute("aria-pressed", String(i === song.active));
    return b;
  }));
  syncBreath();
  renderChords();
  S.grid.requestDraw();
}

// ---------- נשימה לפני הלבנה הנבחרת ----------
function gapBefore(note) {
  const list = sungNotes(song.track), prev = list[list.indexOf(note) - 1];
  return prev ? S.time.beatToSec(note.start) - S.time.beatToSec(prev.start + prev.len) : null;
}
function syncBreath() {
  if (!ui) return;
  const n = S.selection.primary, ok = !!n && S.lyrics.isHead(n);
  const gap = ok ? gapBefore(n) : null;
  const possible = gap !== null && gap <= BREATH_MAX_GAP;
  ui.breath.disabled = !possible;
  ui.breath.value = ok && typeof n.breath === "number" ? String(n.breath) : "";
  ui.breathHint.textContent = !ok ? "בחרו תו עם הברה."
    : gap === null ? "זה התו הראשון; נשימה אפשרית רק בין תווים."
    : !possible ? "אחרי הפסקה ארוכה מתחיל משפט חדש, והמנוע לא מוסיף שם נשימה."
    : typeof n.breath === "number" ? (n.breath ? "התו הקודם יתקצר מעט כדי לנשום." : "ההפסקה תתמלא ולא תהיה נשימה.")
    : gap >= 0.25 ? "יש כאן רווח, והזמר ינשום לבד." : "אין כאן רווח, ולכן בלי נשימה.";
}

function build() {
  const style = el("style");
  style.textContent = `.vt-card{border:1px solid var(--hover);border-radius:10px;padding:2px 8px 8px;margin-top:8px;background:var(--panel)}
.vt-card.on{border-color:var(--acc2)} .vt-card input.vt-name{width:130px}
.vt-chords{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;max-height:220px;overflow:auto}
.vt-manual select{border-color:var(--acc2)} #voiceTabs{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
#panel-voices h3{margin:12px 0 0;font-size:13px} #voicesFold>summary{font-weight:700;color:var(--txt)} #voicesFold{margin:0}
#panel-voices audio{width:100%;margin-top:6px}`;
  document.head.append(style);

  const panel = S.panels.register({ id: "voices", slot: "step4", order: 20 });
  // מקופל למתחילים, כדי שכפתור השירה יישאר קרוב; המצב נזכר
  const body = el("div"), fold = el("details");
  fold.id = "voicesFold";
  fold.open = S.store.get("shir-voices-open") !== "0";
  fold.addEventListener("toggle", () => { S.store.set("shir-voices-open", fold.open ? "1" : "0"); renderChords(); });
  const summaryLine = el("summary", "", "קול שני, מקהלה וליווי (לא חובה)");
  summaryLine.dataset.help = "מוסיפים קולות, כלי מלווה והדהוד, ומכינים קובץ מוכן";
  fold.append(summaryLine, body);
  panel.append(fold);
  const u = {};
  u.tracks = el("div");
  u.interval = select(INTERVALS, "third_up", null, "המרחק של הקול השני מהמנגינה");
  u.tonic = select(Object.fromEntries([["", "זיהוי לבד"], ...PC.map((n, i) => [String(i), n])]), "", v => { cfg.key.tonic = v === "" ? "" : +v; cfg.overrides = {}; commit(); });
  u.mode = select(Object.assign({ "": "זיהוי לבד" }, MODES), "", v => { cfg.key.mode = v; cfg.overrides = {}; commit(); });
  const harmony = S.btn("קול שני", addHarmony, "big"), choir = S.btn("מקהלה", addChoir, "big"), empty = S.btn("קול ריק", addEmpty, "adv");
  harmony.id = "btnHarmony"; choir.id = "btnChoir"; empty.id = "btnEmptyVoice";
  harmony.dataset.help = "מוסיף קול הרמוניה אוטומטי לפי הסולם של המנגינה, עם אותן מילים";
  choir.dataset.help = "מוסיף שלושה קולות בזמרים שונים: מעל, מתחת ובס";
  const theory = row(field("מרחק הקול השני", u.interval), field("טוניקה", u.tonic), field("סולם", u.mode), empty);
  theory.classList.add("adv");

  u.instrument = select({ "": "בלי ליווי" }, "", v => { cfg.acc.instrument = v; cfg.acc.pattern = ""; syncControls(); commit(); }, "ליווי אקורדים אוטומטי לפי המנגינה, בצלילי כלי אמיתיים");
  u.instrument.id = "accInstrument";
  u.listenBand = S.btn("שמע את הליווי", listenBand);
  u.listenBand.id = "btnBand";
  u.accNote = el("div", "hint");
  u.bandPlayer = el("div");
  u.pattern = select({}, undefined, v => { cfg.acc.pattern = v; commit(); });
  u.accVolume = slider(0, 1.5, 0.05, 0.5, v => { cfg.acc.volume = v; commit(); });
  u.per = select({ bar: "כל תיבה", half: "כל חצי תיבה" }, "bar", v => { cfg.acc.per = v; cfg.overrides = {}; commit(); });
  const accPro = row(field("סגנון", u.pattern), field("עוצמת הליווי", u.accVolume), field("אקורד מתחלף", u.per));
  accPro.classList.add("adv");
  u.chordsBox = el("details", "adv");
  u.keyShown = el("span", "hint");
  u.chordList = el("div", "vt-chords");
  const auto = S.btn("זהה אקורדים מחדש", () => { cfg.overrides = {}; commit(); renderChords(); });
  u.chordsBox.append(el("summary", "", "האקורדים לפי תיבות (אפשר לתקן)"), row(u.keyShown, auto), u.chordList);
  u.chordsBox.addEventListener("toggle", renderChords);

  const fx = (key, control) => { control.onchange = () => { cfg.fx[key] = key === "loudness" ? control.value : +control.value; commit(); }; return control; };
  u.reverb = fx("reverb", select({ "0": "בלי", "0.25": "חדר", "0.6": "אולם גדול" }, "0"));
  u.reverb.id = "fxReverb";
  for (const k of ["low", "mid", "high"]) u[k] = fx(k, slider(-9, 9, 1, 0, () => {}));
  u.compress = fx("compress", slider(0, 1, 0.1, 0.3, () => {}));
  u.loudness = fx("loudness", select({ "-14": "רגיל (‎-14)", "-11": "חזק (‎-11)", "-16": "עדין (‎-16)", "-23": "שידור (‎-23)", off: "בלי שינוי" }, "-14"));
  const soundPro = row(field("בסים", u.low), field("אמצע", u.mid), field("גבוהים", u.high), field("דחיסה", u.compress), field("עוצמה סופית (LUFS)", u.loudness));
  soundPro.classList.add("adv");
  u.useBacking = el("input");
  u.useBacking.type = "checkbox";
  u.useBacking.onchange = () => { cfg.fx.backing = u.useBacking.checked; commit(); };

  u.range = select({ all: "כל השיר", line: "המשפט של התו הנבחר", selected: "התווים הנבחרים", bars: "מתיבה עד תיבה" }, "all", () => refresh());
  u.range.id = "mixRange";
  const barInput = value => { const i = el("input"); i.type = "number"; i.min = 1; i.value = value; return i; };
  u.barFrom = barInput(1); u.barTo = barInput(4);
  u.barsBox = row(field("מתיבה", u.barFrom), field("עד תיבה", u.barTo));
  u.mixWav = S.btn("להכין קובץ WAV", () => mixSong(u.range.value, "wav"), "big primary");
  u.mixWav.id = "btnMixWav";
  u.mixMp3 = S.btn("להכין קובץ MP3", () => mixSong(u.range.value, "mp3"), "big");
  u.mixMp3.id = "btnMixMp3";
  u.mixWav.dataset.help = "מחבר את כל הקולות והליווי לקובץ אחד להורדה";
  u.summary = el("div", "hint");

  body.append(
    el("h3", "", "מי שר"), u.tracks, row(harmony, choir), theory,
    el("h3", "", "ליווי"), row(field("כלי", u.instrument), u.listenBand), u.accNote, accPro, u.chordsBox, u.bandPlayer,
    el("h3", "", "צליל"), row(field("הדהוד", u.reverb), field("לשלב את קובץ הליווי שלי", u.useBacking)), soundPro,
    el("h3", "", "קובץ מוכן"), row(field("מה להכין", u.range), u.barsBox, u.mixWav, u.mixMp3));
  // מה ייכלל ביצירה, מעל הכפתור הראשי
  u.summary.id = "mixSummary";
  $("prog").before(u.summary);
  const sing = $("btnSing").onclick;
  $("btnSing").onclick = e => {
    if (!needsMix()) return sing && sing.call($("btnSing"), e);
    return mixSong("all", "wav");
  };

  u.tabs = el("div");
  u.tabs.id = "voiceTabs";
  S.toolbar.add({ el: u.tabs, group: "melody", order: 50 });

  const breathBody = S.panels.register({ id: "breath", step: 2, title: "נשימות", level: "advanced", order: 70, fold: true });
  u.breath = select({ "": "אוטומטי", "0": "בלי נשימה", "0.3": "נשימה קצרה", "0.45": "נשימה ארוכה" }, "", v => {
    const n = S.selection.primary;
    if (!n) return;
    if (v === "") delete n.breath; else n.breath = +v;
    commit();
  });
  u.breath.id = "breathSel";
  u.breathHint = el("span", "hint");
  breathBody.append(row(field("נשימה לפני התו הנבחר", u.breath), u.breathHint));
  ui = u;
  syncControls();
}

build();

// קולות אחרים כקווי מתאר, וסימון נשימות שנבחרו ביד
S.grid.registerLayer((ctx, { view, from, to }) => {
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = "rgba(255,255,255,.35)";
  song.tracks.forEach((track, i) => {
    if (i === song.active) return;
    for (const n of track.notes) {
      if (n.start > to || n.start + n.len < from || n.pitch < view.low || n.pitch > view.high) continue;
      ctx.strokeRect(view.xOf(n.start) + 2, view.yOf(n.pitch) + 7, Math.max(4, n.len * view.bw - 4), view.rowH - 12);
    }
  });
  if (!S.mode.advanced) return;
  ctx.font = "12px Assistant, Segoe UI";
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffd0a8";
  for (const n of song.notes) {
    if (typeof n.breath !== "number" || n.start > to || n.start < from) continue;
    ctx.fillText(n.breath ? "נ׳" : "∅", view.xOf(n.start), view.yOf(n.pitch) + 2);
  }
});

for (const name of ["change", "load", "step", "mode"]) S.on(name, refresh);
S.on("select", syncBreath);

async function loadStatus() {
  try {
    const st = await S.api.fetch("/api/voices/status");
    for (const i of st.instruments) ui.instrument.add(new Option(i.name, i.id));
    ui.instrument.disabled = ui.listenBand.disabled = !st.instruments.length;
    ui.accNote.textContent = st.reason;
    ui.mixMp3.hidden = !st.mp3;
    ui.instrument.value = cfg.acc.instrument;
  } catch (e) {
    ui.accNote.textContent = "הליווי והמיקס זמינים רק כשהשרת פועל";
  }
  refresh();
}
S.on("ready", () => { syncControls(); loadStatus(); });

S.voices = { mixSong, buildMix, addHarmony, addChoir, addEmpty, chordPlan, needsMix, get settings() { return cfg; } };
})();
