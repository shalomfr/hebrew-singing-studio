/* transport.js — ניגון מקצועי: משמיעים את השירה המרונדרת (שירה / צליל), מטרונום וספירה,
   לולאה על הסרגל, קפיצה בין משפטים, גל קול מתחת ללבנים, ועדכון אוטומטי של הקטע שהשתנה בשירה.
   מחליף את מנוע הניגון של audio.js דרך S.transport (אותם שמות), בלי לשנות את קובצי הליבה. */
(() => {
"use strict";
const S = window.Shira;
if (!S) return;
const $ = S.$, el = S.el, btn = S.btn, song = S.song, view = S.view;
const base = { voice: S.transport.voice, context: S.transport.context };
const ctx = () => base.context();
const sec = b => S.time.beatToSec(b);
const beatOf = s => S.time.secToBeat(Math.max(0, s));
const outUrl = file => `${S.api.base}/out/${encodeURIComponent(file)}`;
const LOOKAHEAD = 1.5;      // שניות; גם בלשונית ברקע (טיימר של שנייה)

// ---------- העדפות ----------
const pref = (key, dflt) => { const v = S.store.get(key); return v === null ? dflt : v; };
let metronome = pref("shir-metronome", "0") === "1";
let metroVol = S.clampNum(pref("shir-metro-vol", "0.7"), 0, 1, 0.7);
let countBars = S.clampNum(pref("shir-countin", "0"), 0, 2, 0);
let follow = pref("shir-follow", "1") === "1";
let autoUpdate = pref("shir-autosing", "1") === "1";
let sourcePref = pref("shir-vocal-source", "");     // "guide" | "tone" | ""

// ====================================================================
// הקלטות השירה (takes) ששייכות לפרויקט
// ====================================================================
let takes = [];             // {trackId, kind, scope, file, offsetBeats, startSec, tempo, items, settings, octave, gain}
let loop = null;            // {a, b} ברבעים
const buffers = new Map();  // file -> {promise, buffer, peaks, missing}
const cards = new Map();    // file -> אלמנט audio בשלב 3
const VOICE_KEYS = ["speaker", "expr", "gender", "steps", "depth", "pitchSteps", "velocity"];
const PH_KEYS = ["rStyle", "havara", "holamLita"];

const copyTake = t => JSON.parse(JSON.stringify(t));
const trackById = id => song.tracks.findIndex(t => t.id === id);

// שדות תו נוספים שהמנוע קורא (עוצמה ועקומות); שינוי בהם מחייב שירה מחדש
const ENGINE_KEYS = ["gain", "curves"];
const extraOf = n => {
  const o = {};
  for (const k of ENGINE_KEYS) if (n[k]) o[k] = n[k];
  return Object.keys(o).length ? JSON.stringify(o) : "";
};
// פריט להשוואה: [שנייה, אורך בשניות, גובה, הברה, סוף מילה, עוצמה, תוספות]. רק תווים שמושרים (מושתק לא מושר).
function itemsFrom(notes, tempo, startSec) {
  const out = [];
  let singing = false;
  for (const n of notes.slice().sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const lyric = n.muted ? "" : String(n.lyric || "").trim();
    singing = !!lyric && (lyric !== "-" || singing);
    if (!singing) continue;
    out.push([startSec + n.start * 60 / tempo, n.len * 60 / tempo, n.pitch, lyric, n.wordEnd ? 1 : 0, n.velocity || 0, extraOf(n)]);
  }
  return out;
}
// התווים הנוכחיים של ערוץ, כפי שהיו נשלחים למנוע (כולל תיקוני הגייה ומסנני רינדור)
const currentCache = new Map();
let revision = 0;
function currentTrack(trackId) {
  const index = trackById(trackId);
  if (index < 0) return null;
  const hit = currentCache.get(trackId);
  if (hit && hit.revision === revision) return hit;
  const proj = S.project.forRender({ trackIndex: index, notes: S.notes.sorted(song.tracks[index].notes), offset: 0 });
  const value = { revision, tempo: proj.tempo, items: itemsFrom(proj.notes, proj.tempo, 0) };
  currentCache.set(trackId, value);
  return value;
}
// הקלטת משפט תקפה רק כל עוד המשפט מתחיל באותה שנייה
const takeValid = t => t.scope === "song" || Math.abs(sec(t.offsetBeats) - t.startSec) < 0.005;
const takeUntil = t => t.items.reduce((m, i) => Math.max(m, i[0] + i[1]), t.startSec);
function scopeItems(take, cur) {
  if (take.scope === "song") return cur.items;
  const until = take.until || takeUntil(take);
  return cur.items.filter(i => i[0] >= take.startSec - 0.003 && i[0] < until - 0.003);
}
function mergeRanges(list) {
  const out = [];
  for (const [a, b] of list.slice().sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.05) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
// הקטעים (בשניות של השיר) שבהם ההקלטה כבר לא מתאימה לתווים
function diffItems(before, after) {
  const key = i => `${i[2]}|${i[3]}|${i[4]}|${i[5]}|${i[6] || ""}`;
  const pool = new Map();
  for (const i of before) { const k = key(i); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(i); }
  const changed = [];
  for (const i of after) {
    const list = pool.get(key(i)) || [];
    const at = list.findIndex(j => Math.abs(j[0] - i[0]) < 0.003 && Math.abs(j[1] - i[1]) < 0.003);
    if (at >= 0) list.splice(at, 1); else changed.push([i[0], i[0] + i[1]]);
  }
  for (const list of pool.values()) for (const j of list) changed.push([j[0], j[0] + j[1]]);
  return mergeRanges(changed);
}
const phonemesChanged = take => { const now = S.phonemes.options(); return PH_KEYS.some(k => take.settings[k] !== undefined && take.settings[k] !== now[k]); };
const staleCache = new WeakMap();
// נשמר בזיכרון עד לשינוי הבא, כי הציור שואל בכל פריים
function staleRanges(take) {
  const key = `${revision}|${take.file}|${Object.values(S.phonemes.options()).join()}`;
  const hit = staleCache.get(take);
  if (hit && hit.key === key) return hit.value;
  const value = computeStale(take);
  staleCache.set(take, { key, value });
  return value;
}
function computeStale(take) {
  const cur = currentTrack(take.trackId);
  if (!cur || !takeValid(take)) return [];
  const items = scopeItems(take, cur);
  if (phonemesChanged(take)) return mergeRanges(items.concat(take.items).map(i => [i[0], i[0] + i[1]]));
  return diffItems(take.items, items);
}

// ---------- טעינת קובצי השמע ----------
function loadBuffer(file) {
  let entry = buffers.get(file);
  if (entry) return entry;
  entry = { buffer: null, peaks: null, missing: false };
  buffers.set(file, entry);
  entry.promise = fetch(outUrl(file))
    .then(r => { if (!r.ok) throw new Error("missing"); return r.arrayBuffer(); })
    .then(data => new OfflineAudioContext(1, 1, 44100).decodeAudioData(data))
    .then(buffer => {
      const d = buffer.getChannelData(0), step = 256, peaks = new Float32Array(Math.ceil(d.length / step));
      for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]), p = (i / step) | 0; if (v > peaks[p]) peaks[p] = v; }
      entry.buffer = buffer; entry.peaks = { data: peaks, rate: buffer.sampleRate / step };
    })
    .catch(() => { entry.missing = true; })
    .then(() => { redraw(); updateBar(); return entry; });
  return entry;
}

// ---------- איזה קול משמיעים ----------
function kindTakes(trackId, kind) {
  const list = takes.filter(t => t.trackId === trackId && t.kind === kind && takeValid(t) && !(buffers.get(t.file) || {}).missing);
  const full = list.filter(t => t.scope === "song");
  return full.length ? full.slice(-1) : list;
}
function effectiveSource(trackId) {
  const has = { guide: kindTakes(trackId, "guide").length > 0 };
  if (sourcePref === "tone") return "tone";
  if (sourcePref && has[sourcePref]) return sourcePref;
  return has.guide ? "guide" : "tone";
}
function vocalFor(trackId) {
  const source = effectiveSource(trackId);
  if (source === "tone") return [];
  const cur = currentTrack(trackId);
  if (!cur || !cur.items.length) return [];     // לא נשארו מילים: אין מה לשיר
  return kindTakes(trackId, source);
}
// הטווח (בשניות) שבו ההקלטה "מכסה" ולכן אין צליל סינתטי
function coverage(take) {
  const entry = buffers.get(take.file);
  const length = entry && entry.buffer ? entry.buffer.duration : 0;
  return [take.startSec, take.scope === "song" ? take.startSec + length : Math.max(take.until || 0, takeUntil(take))];
}

// ====================================================================
// מנוע הניגון
// ====================================================================
const hooks = [], sources = [];
let run = null;             // {master, metro, passes, nodes, from, countEnd}
let playing = false, position = null, startBeat = 0, raf = 0, timer = 0, endBeat = 0, waiting = 0;
let syncAudio = null;

const notify = () => S.emit("transport", { playing: playing || !!syncAudio || !!waiting, position });

// ---------- ליווי מקובץ ----------
let backing = null, backUrl = null;
function backingSync(songSec) {
  if (!backing) return;
  const t = songSec + (parseFloat($("backOff").value) || 0);
  if (t < 0 || (backing.duration && t >= backing.duration)) { backing.pause(); return; }
  if (backing.paused || Math.abs(backing.currentTime - t) > 0.12) backing.currentTime = t;
  if (backing.paused) backing.play().catch(() => {});
}
const backingStop = () => { if (backing) backing.pause(); };
function setBacking(file) {
  backingStop();
  if (backUrl) URL.revokeObjectURL(backUrl);
  backUrl = file ? URL.createObjectURL(file) : null;
  backing = file ? new Audio(backUrl) : null;
  if (backing) backing.volume = +$("backVol").value * outVolume;
  $("btnBackClear").hidden = !file;
}
$("backIn").onchange = e => setBacking(e.target.files[0] || null);
$("btnBackClear").onclick = () => { $("backIn").value = ""; setBacking(null); };
$("backVol").oninput = e => { if (backing) backing.volume = +e.target.value * outVolume; };

// ---------- מטרונום ----------
// 2 = ראש תיבה, 1 = הדגשת משנה (קבוצות ב-6/8, 7/8), 0 = פעימה רגילה
function accent(sig, i) {
  if (i === 0) return 2;
  const { num, den } = sig;
  if (den >= 8 && num > 3 && num % 3 === 0) return i % 3 === 0 ? 1 : 0;
  if (num === 7) return i === 2 || i === 4 ? 1 : 0;
  if (num === 5) return i === 3 ? 1 : 0;
  return 0;
}
function nextTick(beat) {
  const bar = S.time.barAt(Math.max(0, beat)), unit = 4 / bar.sig.den;
  const i = Math.max(0, Math.ceil((beat - bar.start) / unit - 1e-6));
  if (i * unit >= bar.len - 1e-9) {
    const start = bar.start + bar.len;
    return { beat: start, level: 2 };
  }
  return { beat: bar.start + i * unit, level: accent(bar.sig, i) };
}
function click(t, level, dest) {
  const a = ctx(), o = a.createOscillator(), g = a.createGain();
  o.frequency.value = [1000, 1300, 1800][level];
  g.gain.setValueAtTime([0.2, 0.32, 0.5][level], t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + 0.06);
  return o;
}

function songEnd() {
  let end = Math.max(song.totalBeats(), ...song.tracks.flatMap(t => t.notes.map(n => n.start + n.len)));
  for (const tr of S.tracks.audible()) for (const take of vocalFor(tr.id)) {
    const entry = buffers.get(take.file);
    if (entry && entry.buffer) {
      const last = take.startSec + entry.buffer.duration;
      if (last > sec(end)) end = beatOf(last);
    }
  }
  return end;
}
const looping = from => !!loop && from < loop.b - 1e-6;

// מעבר ניגון אחד: מ-from עד to, מתחיל בזמן when של שעון השמע
function addPass(when, from, to, looped) {
  const a = ctx(), gain = a.createGain();
  gain.connect(run.master);
  const t0 = when - sec(from), timeOf = beat => t0 + sec(beat);
  const pass = { t0, from, to, startAt: when, endAt: timeOf(to), looped, gain, nodes: [], tick: from - 1e-6 };
  if (looped) {
    gain.gain.setValueAtTime(1, Math.max(when, pass.endAt - 0.008));
    gain.gain.linearRampToValueAtTime(0, pass.endAt);
  }
  const fromSec = sec(from), toSec = sec(to);
  for (const tr of S.tracks.audible()) {
    const level = tr.volume == null ? 1 : tr.volume;
    const vocal = vocalFor(tr.id).filter(t => (buffers.get(t.file) || {}).buffer);
    const ranges = vocal.map(coverage);
    for (const take of vocal) {
      const buffer = buffers.get(take.file).buffer;
      const x = Math.max(take.startSec, fromSec), y = Math.min(take.startSec + buffer.duration, toSec);
      if (y - x < 0.005) continue;
      const src = a.createBufferSource(), g = a.createGain();
      src.buffer = buffer;
      g.gain.setValueAtTime(0, t0 + x);
      g.gain.linearRampToValueAtTime(level, t0 + x + 0.005);
      src.connect(g); g.connect(gain);
      src.start(t0 + x, x - take.startSec, y - x);
      pass.nodes.push(src);
    }
    let singing = false;
    for (const n of S.notes.sorted(S.tracks.audibleNotes(tr))) {
      singing = !!n.lyric && (n.lyric !== "-" || singing);
      if (n.start + n.len <= from || n.start >= to) continue;
      const at = sec(n.start);
      if (singing && ranges.some(([x, y]) => at >= x - 0.01 && at < y - 0.01)) continue;
      const s = timeOf(Math.max(n.start, from));
      pass.nodes.push(base.voice(n.pitch, s, timeOf(Math.min(n.start + n.len, to)) - s, gain, level));
    }
  }
  const info = { ac: a, from, to, timeOf, dest: gain };
  for (const fn of sources) pass.nodes.push(...(fn(info) || []));
  run.passes.push(pass);
  return pass;
}
function pumpClicks(now) {
  for (const pass of run.passes) {
    for (;;) {
      const t = nextTick(pass.tick);
      if (t.beat >= pass.to - 1e-6 || t.beat >= endBeat - 1e-6) break;
      const at = pass.t0 + sec(t.beat);
      if (at > now + LOOKAHEAD) break;
      if (metronome && at >= now - 0.02) pass.nodes.push(click(at, t.level, run.metro));
      pass.tick = t.beat + 1e-4;
    }
  }
}
// ספירה לפני הניגון: תיבה (או שתיים) בקצב ובמשקל של נקודת ההתחלה
function countIn(from, when) {
  if (!countBars) return 0;
  const bar = S.time.barAt(from), unit = 4 / bar.sig.den, spb = 60 / S.time.bpmAt(from);
  const perBar = Math.round(bar.len / unit), total = perBar * countBars;
  const gain = ctx().createGain();
  gain.gain.value = Math.max(0.25, metroVol);
  gain.connect(run.master);
  for (let i = 0; i < total; i++) run.nodes.push(click(when + i * unit * spb, accent(bar.sig, i % perBar), gain));
  run.counts = Array.from({ length: total }, (_, i) => ({ at: when + i * unit * spb, n: (i % perBar) + 1 }));
  return total * unit * spb;
}
// עוצמת ההשמעה הכללית (הנגן התחתון); נזכרת בדפדפן
let outVolume = S.clampNum(S.store.get("shir-volume"), 0, 1, 1), outNode = null;
function output() {
  if (!outNode) { outNode = ctx().createGain(); outNode.gain.value = outVolume; outNode.connect(ctx().destination); }
  return outNode;
}
function setVolume(v) {
  outVolume = S.clampNum(v, 0, 1, 1);
  S.store.set("shir-volume", String(outVolume));
  if (outNode) outNode.gain.value = outVolume;
  if (syncAudio) syncAudio.volume = outVolume;
  if (backing) backing.volume = +$("backVol").value * outVolume;
}
function startRun(from, withCount, lead) {
  const a = ctx(), master = a.createGain(), metro = a.createGain();
  master.connect(output());
  metro.gain.value = metronome ? metroVol : 0;
  metro.connect(master);
  run = { master, metro, passes: [], nodes: [], counts: null };
  endBeat = songEnd();
  let when = a.currentTime + (lead || 0.06);
  run.countEnd = 0;
  if (withCount) { const length = countIn(from, when); when += length; if (length) run.countEnd = when; }
  const looped = looping(from);
  addPass(when, from, looped ? loop.b : Math.max(from, endBeat), looped);
  pumpClicks(a.currentTime);
}
function killRun(fade) {
  if (!run) return;
  const r = run, a = ctx();
  run = null;
  const nodes = r.nodes.concat(...r.passes.map(p => p.nodes));
  if (fade) {
    r.master.gain.setValueAtTime(1, a.currentTime);
    r.master.gain.linearRampToValueAtTime(0, a.currentTime + 0.03);
    for (const o of nodes) { try { o.stop(a.currentTime + 0.035); } catch (e) {} }
    setTimeout(() => { try { r.master.disconnect(); } catch (e) {} }, 120);
  } else {
    for (const o of nodes) { try { o.stop(); } catch (e) {} }
    try { r.master.disconnect(); } catch (e) {}
  }
}
function currentPass(now) {
  let pass = run.passes[0];
  for (const p of run.passes) if (p.startAt <= now) pass = p;
  return pass;
}
function engineStep() {
  if (!playing || !run) return;
  const now = ctx().currentTime;
  // לולאה: המעבר הבא מתוזמן מראש כדי שלא יהיה רווח
  let last = run.passes[run.passes.length - 1];
  while (last.looped && loop && last.endAt < now + LOOKAHEAD) {
    last = addPass(Math.max(last.endAt, now), loop.a, loop.b, true);
  }
  while (run.passes.length > 1 && run.passes[0].endAt < now - 0.2 && run.passes[1].startAt <= now) run.passes.shift();
  pumpClicks(now);
  const pass = currentPass(now);
  position = Math.min(pass.to, Math.max(pass.from, beatOf(now - pass.t0)));
  if (!last.looped && now >= last.endAt) { stop(); return; }
  if (run.countEnd && now < run.countEnd) {
    const c = run.counts.filter(x => x.at <= now).pop();
    setStatus(`ספירה… ${c ? c.n : 1}`);
    return;
  }
  if (run.countEnd) { run.countEnd = 0; updateBar(); }
  backingSync(sec(position));
  for (const h of hooks) if (h.onTick) h.onTick(position);
}
function frame() {
  cancelAnimationFrame(raf);
  if (!playing) return;
  engineStep();
  if (!playing) return;
  followCursor();
  notify();
  raf = requestAnimationFrame(frame);
}
function followCursor() { if (follow && position != null && !S.drag.busy()) view.scrollToBeat(position, 40); }

function stopEngine(fade) {
  waiting = 0;
  playing = false;
  clearInterval(timer); cancelAnimationFrame(raf);
  killRun(fade);
}
function stop() {
  const was = playing || !!waiting || position != null;
  stopEngine(false);
  if (syncAudio) { const a = syncAudio; syncAudio = null; a.pause(); }
  backingStop();
  position = null;
  if (was) for (const h of hooks) if (h.onStop) h.onStop();
  updateBar();
  notify();
}
function pendingBuffers() {
  const list = [];
  for (const tr of S.tracks.audible()) for (const take of vocalFor(tr.id)) {
    const entry = loadBuffer(take.file);
    if (!entry.buffer && !entry.missing) list.push(entry.promise);
  }
  return list;
}
let waitSerial = 0;
function play(from, withCount) {
  stop();
  from = Math.max(0, from === undefined ? startBeat : from);
  const a = ctx();
  const begin = () => {
    waiting = 0;
    startRun(from, withCount);
    playing = true; position = from;
    const pass = run.passes[0];
    const info = { ac: a, from, to: pass.to, timeOf: b => pass.t0 + sec(b), dest: pass.gain };
    for (const h of hooks) if (h.onStart) h.onStart(info);
    clearInterval(timer); timer = setInterval(engineStep, 40);
    updateBar();
    frame();
  };
  const pending = pendingBuffers();
  if (!pending.length) { begin(); return; }
  const mine = waiting = ++waitSerial;
  setStatus("טוען את הקול…");
  notify();
  Promise.all(pending).then(() => { if (waiting === mine) begin(); });
}
// תזמון מחדש תוך כדי ניגון (קפיצה, החלפת קול, שינוי קצב), עם מעבר רך
function reschedule(beat) {
  if (!playing || !run) return;
  const now = ctx().currentTime, pass = currentPass(now);
  const counting = run.countEnd && now < run.countEnd;
  let from = beat !== undefined ? beat : counting ? pass.from : position;
  killRun(true);
  startRun(Math.max(0, from), false, 0.03);
  position = from;
}
function toggle() { if (playing || syncAudio || waiting) stop(); else play(startBeat, true); }
function seek(beat) {
  startBeat = Math.max(0, beat);
  if (playing) { reschedule(startBeat); position = startBeat; }
  else if (syncAudio && syncMeta) {
    const t = sec(startBeat) - sec(syncMeta.offsetBeats);
    if (t >= 0 && t < (syncAudio.duration || Infinity)) syncAudio.currentTime = t; else stop();
  } else if (waiting) play(startBeat);
  notify();
  redraw();
}
function setMetronome(on) {
  metronome = !!on;
  S.store.set("shir-metronome", on ? "1" : "0");
  if (run) {
    const now = ctx().currentTime;
    run.metro.gain.setValueAtTime(metronome ? metroVol : 0, now);
    // הדלקה תוך כדי ניגון: מתזמנים מהרגע הנוכחי
    if (metronome) { for (const p of run.passes) p.tick = Math.max(p.from, beatOf(now - p.t0)) - 1e-6; pumpClicks(now); }
  }
  S.emit("metronome", metronome);
}

// ---------- סמן ניגון על תוצאה מרונדרת (נגן בשלב 3) ----------
let syncMeta = null;
function attachSync(audio, meta) {
  const tick = () => {
    if (syncAudio !== audio) return;
    const s = sec(meta.offsetBeats) + audio.currentTime;
    position = song.tempoMap.length > 1 ? beatOf(s) : meta.offsetBeats + audio.currentTime * meta.tempo / 60;
    backingSync(s);
    followCursor(); notify(); raf = requestAnimationFrame(tick);
  };
  audio.addEventListener("play", () => {
    stopEngine(false);
    audio.volume = outVolume;
    const prev = syncAudio; syncAudio = audio; syncMeta = meta;
    if (prev && prev !== audio) prev.pause();
    tick();
  });
  const done = () => {
    if (syncAudio !== audio) return;
    syncAudio = null; cancelAnimationFrame(raf); backingStop(); position = null; notify();
  };
  audio.addEventListener("pause", done);
  audio.addEventListener("ended", done);
}

Object.defineProperties(S.transport, {
  playing: { configurable: true, enumerable: true, get: () => playing || !!syncAudio || !!waiting },
  position: { configurable: true, enumerable: true, get: () => position },
  startBeat: { configurable: true, enumerable: true, get: () => startBeat },
  metronome: { configurable: true, enumerable: true, get: () => metronome },
});
Object.assign(S.transport, {
  setMetronome, stop, toggle, seek, attachSync, setVolume,
  play: from => play(from, false),
  addHook(h) { hooks.push(h); return () => { const i = hooks.indexOf(h); if (i >= 0) hooks.splice(i, 1); }; },
  addSource(fn) { sources.push(fn); },
});
Object.defineProperty(S.transport, "volume", { configurable: true, get: () => outVolume });
Object.defineProperty(S.transport, "loop", { configurable: true, get: () => loop && { ...loop } });
Object.assign(S.transport, {
  setLoop,
  vocal: {
    takes: () => takes.map(copyTake),
    source: () => effectiveSource(song.track.id),
    stale: () => vocalFor(song.track.id).flatMap(staleRanges),
    update: () => scheduleUpdate(0),
    get busy() { return !!updating; },
  },
});

// ---------- לולאה, התחלה, משפטים ----------
function setLoop(a, b) {
  if (a === null || a === undefined) loop = null;
  else {
    const lo = Math.max(0, Math.min(a, b)), hi = Math.max(a, b);
    loop = hi - lo >= 0.125 ? { a: lo, b: hi } : null;
  }
  if (loop) {
    const inside = position != null && position >= loop.a && position < loop.b;
    if (!inside) startBeat = loop.a;
    if (playing) reschedule(inside ? position : loop.a);
  } else if (playing) reschedule();
  redraw(); updateBar(); notify();
  S.emit("commit");        // שמירה אוטומטית
}
const phraseStarts = () => S.lyrics.getLines().map(l => l[0].start);
function jump(direction) {
  const at = position != null ? position : startBeat;
  const starts = phraseStarts();
  let target;
  if (direction > 0) target = starts.find(s => s > at + 0.01);
  else target = starts.filter(s => s < at - (playing ? 1 : 0.01)).pop();
  if (target === undefined) target = direction > 0 ? at : 0;
  seek(target);
  view.scrollToBeat(target, 80);
}
function home() { seek(0); $("scroller").scrollLeft = 0; }
function toggleLoop() {
  if (loop) { setLoop(null); S.say("הלולאה בוטלה"); return; }
  const n = S.selection.primary;
  let line = n ? S.lyrics.lineOf(n).line : null;
  if (!line) {
    const at = position != null ? position : startBeat;
    line = S.lyrics.getLines().filter(l => l[0].start <= at + 0.01).pop() || S.lyrics.getLines()[0];
  }
  if (!line) { S.say("אין עדיין תווים"); return; }
  const end = Math.max(...line.map(x => x.start + x.len));
  setLoop(line[0].start, end);
  S.say("לולאה על המשפט. אפשר גם לגרור על הסרגל");
}

// ---------- קצב בהקשה ----------
let taps = [], tapTimer = 0, tapBpm = 0;
function tap() {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  if (taps.length > 7) taps.shift();
  clearTimeout(tapTimer);
  if (taps.length < 2) { S.say("המשיכו להקיש לפי הקצב…"); return; }
  tapBpm = Math.round(S.clampNum(60000 * (taps.length - 1) / (now - taps[0]), 30, 260, 100));
  S.say(`קצב בהקשה: ${tapBpm}`);
  tapTimer = setTimeout(applyTap, 1200);
}
function applyTap() {
  if (!tapBpm) return;
  const at = position != null ? position : startBeat;
  let key = 0;
  for (const t of song.tempoMap) if (t.beat <= at + 1e-9) key = t.beat;
  S.emit("beforeaction");
  S.time.setTempoAt(key, tapBpm);
  S.history.commit();
  S.say(`הקצב עודכן ל-${tapBpm}`);
  tapBpm = 0; taps = [];
}

// ====================================================================
// קליטת תוצאות רינדור (אירועים מ-sing.js)
// ====================================================================
function setSource(value) {
  sourcePref = value;
  S.store.set("shir-vocal-source", value);
  if (playing) { const wait = pendingBuffers(); if (wait.length) Promise.all(wait).then(() => reschedule()); else reschedule(); }
  updateBar(); redraw();
}
// רק "הכן את השירה" ו"שמע את המשפט" (kind) משקפים את התווים שעל המסך; רינדור אחר
// (למשל כל הבתים ברצף) לא מתעדכן לפי הלבנים ולכן לא נשמר כשירה של הערוץ
function onRendered({ file, meta, audio, kind: scope, trackId, payload, pitchShiftApplied }) {
  if (!scope || !payload) return;
  const info = { body: payload, trackId, shift: pitchShiftApplied };
  const index = trackById(info.trackId);
  if (index < 0) return;
  const project = info.body.project, startSec = sec(meta.offsetBeats);
  const settings = {};
  for (const k of VOICE_KEYS.concat(PH_KEYS, ["octaveShift"])) settings[k] = info.body[k];
  const take = {
    trackId: info.trackId, kind: "guide", scope, file, offsetBeats: meta.offsetBeats, startSec, tempo: project.tempo,
    items: itemsFrom(project.notes, project.tempo, startSec), settings,
    octave: Number.isFinite(info.shift) ? info.shift : 0, gain: null,
  };
  if (scope === "line") take.until = takeUntil(take);
  if (audio) cards.set(file, audio);
  const mine = t => t.trackId === take.trackId && t.kind === "guide";
  if (scope === "song") takes = takes.filter(t => !mine(t));
  else {
    // כשיש כבר שירה מלאה, משפט בודד הוא רק האזנה: השירה המלאה מתעדכנת לבד
    if (takes.some(t => mine(t) && t.scope === "song")) return;
    takes = takes.filter(t => !(mine(t) && t.startSec < take.until && (t.until || takeUntil(t)) > take.startSec));
  }
  takes.push(take);
  setSource("guide");
  loadBuffer(file);
  S.emit("commit");
}
S.on("rendered", onRendered);

// ====================================================================
// עדכון אוטומטי של הקטע שהשתנה (רק קול המנחה)
// ====================================================================
let updating = null, updateTimer = 0, updateNote = "", routeMissing = false;
const attempted = new Set();
function scheduleUpdate(delay) {
  clearTimeout(updateTimer);
  updateTimer = setTimeout(runUpdate, delay === undefined ? 900 : delay);
}
async function runUpdate() {
  if (!S.ready || updating) return;
  if (S.drag.busy()) { scheduleUpdate(); return; }
  revision++;      // מסנני רינדור של מודולים יכולים להשתנות גם בלי שינוי בתווים
  updateBar(); redraw();
  if (!autoUpdate || routeMissing) return;
  for (const take of takes) {
    if (take.kind !== "guide" || !takeValid(take)) continue;
    const cur = currentTrack(take.trackId);
    if (!cur || !cur.items.length) continue;
    const ranges = staleRanges(take);
    if (!ranges.length) continue;
    const items = scopeItems(take, cur);
    const signature = take.file + "|" + JSON.stringify(ranges) + "|" + JSON.stringify(items) + "|" + JSON.stringify(S.phonemes.options());
    if (attempted.has(signature)) continue;
    const entry = await loadBuffer(take.file).promise.then(() => buffers.get(take.file));
    if (entry.missing || updating) continue;
    attempted.add(signature);
    await updateTake(take, items, cur.tempo, ranges);
    scheduleUpdate(100);
    return;
  }
}
async function updateTake(take, items, tempo, ranges) {
  const baseFile = take.file, options = S.phonemes.options();
  const notes = items.map(i => {
    const n = { start: Math.max(0, (i[0] - take.startSec) * tempo / 60), len: i[1] * tempo / 60, pitch: i[2], lyric: i[3], wordEnd: !!i[4] };
    if (i[5]) n.velocity = i[5];
    if (i[6]) Object.assign(n, JSON.parse(i[6]));
    return n;
  });
  const payload = {
    base: baseFile, project: { version: 2, tempo, notes },
    regions: ranges.map(([a, b]) => [Math.max(0, a - take.startSec), Math.max(0, b - take.startSec)]),
    ...options, octaveShift: take.octave,
  };
  for (const k of VOICE_KEYS) payload[k] = take.settings[k];
  if (take.gain) payload.gain = take.gain;
  updating = take; updateNote = "מעדכן את השירה בקטע שהשתנה…";
  updateBar();
  try {
    const started = await S.api.post("/api/transport/splice", payload);
    const result = await S.api.waitJob(started.job, msg => { updateNote = "מעדכן את השירה: " + msg; updateBar(); });
    await loadBuffer(result.file).promise;
    if (!takes.includes(take) || take.file !== baseFile) return;     // בינתיים נטען פרויקט או רונדר מחדש
    take.file = result.file; take.items = items; take.tempo = tempo; take.gain = result.gain;
    Object.assign(take.settings, options);
    if (take.scope === "line") take.until = takeUntil(take);
    updateCard(baseFile, take);
    updateNote = "";
    if (playing) reschedule();
    S.emit("commit");
  } catch (err) {
    if (err.message === "הכתובת לא נמצאה") {     // שרת ישן שעוד לא טען את הנתיב
      routeMissing = true;
      updateNote = "כדי שהשירה תתעדכן לבד יש להפעיל מחדש את השרת (start.bat)";
    } else updateNote = "העדכון נכשל: " + err.message;
  } finally {
    updating = null;
    updateBar(); redraw();
  }
}
// כרטיס ההורדה בשלב 3 עובר לקובץ המעודכן
function updateCard(oldFile, take) {
  const guide = S.sing.lastGuide;
  if (guide && guide.file === oldFile) { guide.file = take.file; guide.meta.tempo = take.tempo; }
  const audio = cards.get(oldFile);
  if (!audio) return;
  cards.delete(oldFile); cards.set(take.file, audio);
  const apply = () => {
    const current = [...cards].find(([, a]) => a === audio);
    if (!current) return;
    audio.src = outUrl(current[0]);
    if (S.versions) S.versions.rename(audio, current[0]);
    const box = audio.parentElement, link = box && box.querySelector("a.download"), hint = box && box.querySelector(".hint");
    if (link) { link.href = audio.src; link.download = current[0]; link.title = current[0]; }
    if (hint && !hint.textContent.includes("עודכן")) hint.textContent += " (עודכן לפי השינויים)";
  };
  if (audio.paused) apply(); else audio.addEventListener("pause", apply, { once: true });
}
// אחרי טעינת פרויקט: השירה השמורה חוזרת לרשימת ההורדה
function restoreCards() {
  for (const take of takes) {
    if (take.kind !== "guide" || take.scope !== "song" || cards.has(take.file)) continue;
    loadBuffer(take.file).promise.then(() => {
      if (!takes.includes(take) || buffers.get(take.file).missing || cards.has(take.file)) return;
      cards.set(take.file, S.sing.addOut("השירה השמורה", take.file, { offsetBeats: take.offsetBeats, tempo: take.tempo }));
    });
  }
}

// ---------- שמירה עם הפרויקט ----------
let sectionSeen = false;
const validTake = t => t && typeof t.file === "string" && /^[^\\/]+\.(wav|mp3)$/i.test(t.file) && Array.isArray(t.items) &&
  t.items.every(i => Array.isArray(i) && i.length >= 4) && Number.isFinite(t.startSec) && Number.isFinite(t.tempo) && t.kind === "guide";
function loadSection(data) {
  sectionSeen = true;
  takes = ((data && data.takes) || []).filter(validTake).map(t => Object.assign(copyTake(t), { settings: Object.assign({}, t.settings) }));
  const l = data && data.loop;
  loop = l && Number.isFinite(l.a) && Number.isFinite(l.b) && l.b > l.a && l.a >= 0 ? { a: l.a, b: l.b } : null;
}
S.project.registerSection("transport", {
  history: false,
  save: () => takes.length || loop ? Object.assign({ v: 1 }, takes.length ? { takes } : {}, loop ? { loop } : {}) : undefined,
  load: loadSection,
  reset: () => loadSection(null),
});
S.on("beforeload", () => { stop(); startBeat = 0; sectionSeen = false; });
S.on("load", () => {
  revision++; currentCache.clear(); attempted.clear(); updateNote = "";
  // ייבוא תווים (MIDI / הקלטה) מחליף את המנגינה: ההקלטות של הערוץ כבר לא שייכות אליה
  if (!sectionSeen) { takes = takes.filter(t => t.trackId !== song.track.id); loop = null; }
  sectionSeen = false;
  if (S.ready) { takes.forEach(t => loadBuffer(t.file)); restoreCards(); updateBar(); redraw(); scheduleUpdate(); }
});

// ====================================================================
// ממשק: סרגל ניגון, סימנים על הסרגל וגל קול
// ====================================================================
const style = el("style");
style.textContent = `
.tr-adv{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.tr-map{margin:0}
.tr-map .row{margin-top:4px}
#trOverlay{position:absolute;left:0;height:26px;pointer-events:none;z-index:5;overflow:hidden}
#trOverlay div{position:absolute;white-space:nowrap}
#trOverlay .tr-loop{top:0;bottom:0;background:rgba(255,138,61,.28);border-left:3px solid #ff8a3d;border-right:3px solid #ff8a3d}
#trOverlay .tr-stale{bottom:0;height:4px;background:#ff8a3d}
#trOverlay .tr-mark{top:0;font:10px/11px var(--font);color:#000;background:#ffb36b;border-radius:3px;padding:0 3px}
#waveRow{direction:ltr;display:flex;margin-top:4px;border-radius:8px;overflow:hidden;background:#0b0b0d;flex:none}
#waveLabel{flex:none;width:46px;display:flex;align-items:center;justify-content:center;color:var(--mut);font-size:11px}
#wave{display:block;cursor:pointer}
#waveBox{flex:1;min-width:0;overflow:hidden}
`;
document.head.append(style);

const help = (node, text) => { node.dataset.help = text; node.title = text; return node; };
const button = (id, text, action, tip) => { const b = help(btn(text, () => S.actions.run(action)), tip); b.id = id; return b; };
const A = S.actions.register;
A({ id: "transport.home", label: "להתחלה", keepEdit: true, run: home });
A({ id: "transport.prevPhrase", label: "◀ משפט", keepEdit: true, run: () => jump(-1) });
A({ id: "transport.nextPhrase", label: "משפט ▶", keepEdit: true, run: () => jump(1) });
A({ id: "transport.loop", label: "לולאה", keepEdit: true, run: toggleLoop });
A({ id: "transport.tap", label: "הקש קצב", keepEdit: true, run: tap });

const loopButton = button("btnLoop", " ", "transport.loop", "חזרה על המשפט (L). אפשר גם לגרור על הסרגל שמעל התווים");
const sourceWrap = el("label", "", "נשמע בניגון:"), sourceSelect = el("select");
sourceSelect.id = "vocalSource";
for (const [value, text] of [["guide", "קול מנחה"], ["tone", "צליל פשוט"]]) sourceSelect.add(new Option(text, value));
sourceSelect.onchange = () => { setSource(sourceSelect.value); sourceSelect.blur(); };
help(sourceWrap, "מה שומעים בכפתור הניגון ובמקש הרווח");
sourceWrap.append(sourceSelect);
const status = el("span"); status.id = "trStatus"; status.setAttribute("role", "status");
// הפקדים יושבים בנגן שבתחתית המסך
[["btnHome", "transport.home", "חזרה לתחילת השיר (Home)", 10], ["btnPrevPhrase", "transport.prevPhrase", "למשפט הקודם (PageUp)", 15],
  ["btnNextPhrase", "transport.nextPhrase", "למשפט הבא (PageDown)", 25]].forEach(([id, action, tip, order]) => {
  const b = button(id, " ", action, tip);
  b.setAttribute("aria-label", tip);
  S.toolbar.add({ el: b, group: "player", order });
});
loopButton.setAttribute("aria-label", "לולאה");
S.toolbar.add({ el: loopButton, group: "player", order: 30 });
$("playerSide").prepend(sourceWrap);
$("playerStatus").append(status);

// כלים מתקדמים: מקופלים, כדי שמשטח הלבנים יישאר גבוה
const advFold = el("details", "tr-fold adv"); advFold.id = "playOptions";
advFold.open = S.store.get("shir-fold-play") === "1";
advFold.addEventListener("toggle", () => S.store.set("shir-fold-play", advFold.open ? "1" : "0"));
advFold.append(el("summary", "", "מטרונום וקצב"));
const adv = el("div", "tr-adv");
const field = (text, input, tip) => { const l = help(el("label", "", text), tip); l.append(input); return l; };
const volume = el("input"); volume.type = "range"; volume.min = 0; volume.max = 1; volume.step = 0.05; volume.value = metroVol; volume.id = "metroVol";
volume.oninput = () => {
  metroVol = +volume.value; S.store.set("shir-metro-vol", volume.value);
  if (run) run.metro.gain.setValueAtTime(metronome ? metroVol : 0, ctx().currentTime);
};
const count = el("select"); count.id = "countIn";
for (const [value, text] of [[0, "בלי"], [1, "תיבה אחת"], [2, "שתי תיבות"]]) count.add(new Option(text, value));
count.value = String(countBars);
count.onchange = () => { countBars = +count.value; S.store.set("shir-countin", count.value); count.blur(); };
const check = (id, on, set) => { const c = el("input"); c.type = "checkbox"; c.id = id; c.checked = on; c.onchange = () => { set(c.checked); c.blur(); }; return c; };
const followBox = check("followCursor", follow, on => { follow = on; S.store.set("shir-follow", on ? "1" : "0"); });
const autoBox = check("autoSing", autoUpdate, on => {
  autoUpdate = on; S.store.set("shir-autosing", on ? "1" : "0");
  if (on) { attempted.clear(); updateNote = ""; scheduleUpdate(0); } else updateBar();
});
adv.append(
  field("עוצמת מטרונום", volume, "עוצמת התקתוק"),
  field("ספירה לפני ניגון", count, "תקתוקים לפני שהניגון מתחיל"),
  field("מסך עוקב", followBox, "המסך נגלל עם הניגון"),
  field("עדכון שירה לבד", autoBox, "כשמשנים תו, רק הקטע שלו מושר מחדש"),
  button("btnTap", "הקש קצב", "transport.tap", "הקישו כמה פעמים לפי הקצב הרצוי"),
);

// שינויי קצב ומשקל לאורך השיר
const map = el("details", "tr-map"); map.id = "tempoMapBox";
const mapList = el("div");
const mapForm = el("div", "row");
const number = (id, min, max, value) => { const i = el("input"); i.type = "number"; i.id = id; i.min = min; i.max = max; i.value = value; return i; };
const mapBar = number("mapBar", 1, S.const.MAX_BARS, 3), mapTempo = number("mapTempo", 30, 260, "");
mapTempo.placeholder = "ללא";
const mapSig = el("select"); mapSig.id = "mapSig";
mapSig.add(new Option("ללא שינוי", ""));
const SIGS = ["4/4", "3/4", "2/4", "6/8", "7/8", "5/4", "12/8"];
for (const s of SIGS) mapSig.add(new Option(s, s));
const mapAdd = btn("הוסף שינוי", () => {
  const index = Math.round(S.clampNum(mapBar.value, 1, S.const.MAX_BARS, 1)) - 1;
  if (!mapSig.value && !mapTempo.value) { S.say("בחרו קצב או משקל"); return; }
  S.emit("beforeaction");
  if (mapSig.value) { const [num, den] = mapSig.value.split("/").map(Number); S.time.setTimeSig(index, num, den); }
  if (mapTempo.value) S.time.setTempoAt(S.time.barToBeat(index), +mapTempo.value);
  if (index >= song.bars) song.bars = index + 1;
  S.notes.fitBars();
  S.history.commit();
});
mapAdd.id = "mapAdd";
mapForm.append(field("מתיבה", mapBar, "מאיזו תיבה השינוי"), field("קצב", mapTempo, "קצב חדש (ריק = בלי שינוי)"), field("משקל", mapSig, "משקל חדש"), mapAdd);
map.append(help(el("summary", "", "שינויי קצב ומשקל באמצע השיר"), "קצב או משקל אחר מתיבה מסוימת"), mapForm, mapList);
adv.append(map);
advFold.append(adv);
$("playerSide").append(advFold);
for (const s of SIGS) if (![...$("timeSig").options].some(o => o.value === s)) $("timeSig").add(new Option(s, s));

function tempoMarks() {
  const marks = new Map();
  const at = beat => { const key = Math.round(beat * 1000) / 1000; if (!marks.has(key)) marks.set(key, { beat }); return marks.get(key); };
  for (const t of song.tempoMap) if (t.beat > 0) at(t.beat).bpm = t.bpm;
  for (const s of song.timeSigs) if (s.bar > 0) Object.assign(at(S.time.barToBeat(s.bar)), { sig: `${s.num}/${s.den}`, sigBar: s.bar });
  return [...marks.values()].sort((a, b) => a.beat - b.beat);
}
function renderMapList() {
  mapList.replaceChildren(...tempoMarks().map(m => {
    const row = el("div", "row");
    const text = [`תיבה ${S.time.barAt(m.beat).bar + 1}`, m.bpm ? `קצב ${m.bpm}` : "", m.sig ? `משקל ${m.sig}` : ""].filter(Boolean).join(" · ");
    row.append(el("span", "", text), btn("✕", () => {
      S.emit("beforeaction");
      if (m.bpm) S.time.removeTempoAt(m.beat);
      if (m.sig) S.time.removeTimeSig(m.sigBar);
      S.notes.fitBars();
      S.history.commit();
    }, "", "הסרת השינוי"));
    return row;
  }));
}

let note = "";
function setStatus(text) { if (status.textContent !== text) status.textContent = text; }
function updateBar() {
  const id = song.track.id;
  const has = { guide: kindTakes(id, "guide").length > 0 };
  sourceWrap.hidden = !has.guide;
  for (const o of sourceSelect.options) o.disabled = o.value !== "tone" && !has[o.value];
  const source = effectiveSource(id);
  sourceSelect.value = source;
  loopButton.classList.toggle("on", !!loop);
  const list = source === "tone" ? [] : vocalFor(id);
  const stale = list.some(t => staleRanges(t).length);
  note = "";
  if (updating) note = updateNote;
  else if (takes.some(t => t.trackId === id && (buffers.get(t.file) || {}).missing)) note = "קובץ שירה שמור לא נמצא. לחצו 'ליצור שירה'";
  else if (stale) note = updateNote || (autoUpdate ? "יש שינויים (בכתום) שעוד לא נשמעים בשירה" : "השירה לא מעודכנת בקטעים הכתומים");
  else if (list.length) {
    const now = S.sing.renderPayload(null);
    const other = list.some(t => VOICE_KEYS.concat(t.scope === "song" ? ["octaveShift"] : []).some(k => t.settings[k] !== undefined && String(t.settings[k]) !== String(now[k])));
    note = other ? "בחרתם קול או הגדרה אחרים. לשמוע אותם: 'ליצור שירה'" : "השירה מעודכנת";
  }
  status.classList.toggle("stale", stale);
  if (!(run && run.countEnd) && !waiting) setStatus(note);
}

const overlay = el("div"); overlay.id = "trOverlay";
$("content").append(overlay);
const waveRow = el("div"); waveRow.id = "waveRow"; waveRow.hidden = true;
const waveLabel = el("div", "", "גל קול"); waveLabel.id = "waveLabel";
const waveBox = el("div"); waveBox.id = "waveBox";
const wave = el("canvas"); wave.id = "wave";
help(waveRow, "צורת הקול של השירה. לחיצה = מאיפה לנגן, גרירה = לולאה, כתום = עוד לא עודכן");
waveBox.append(wave); waveRow.append(waveLabel, waveBox);
$("editor").after(waveRow);

let dragLoop = null;
const activeStale = () => vocalFor(song.track.id).flatMap(staleRanges).map(([a, b]) => [beatOf(a), beatOf(b)]);
function drawOverlay() {
  overlay.style.top = $("scroller").scrollTop + "px";
  overlay.style.width = view.width + "px";
  const parts = [];
  const box = (cls, a, b, text) => {
    const d = el("div", cls, text);
    d.style.left = view.xOf(a) + "px";
    if (b !== null) d.style.width = Math.max(2, view.xOf(b - a)) + "px";
    parts.push(d);
  };
  const l = dragLoop || loop;
  if (l) box("tr-loop", l.a, l.b);
  for (const [a, b] of activeStale()) box("tr-stale", a, b);
  for (const m of tempoMarks()) box("tr-mark", m.beat, null, [m.bpm ? "♩" + m.bpm : "", m.sig || ""].join(" ").trim());
  overlay.replaceChildren(...parts);
}
function drawWave() {
  const list = vocalFor(song.track.id).filter(t => (buffers.get(t.file) || {}).peaks);
  waveRow.hidden = !list.length;
  if (!list.length) return;
  const sc = $("scroller"), w = sc.clientWidth, h = 34, dpr = window.devicePixelRatio || 1;
  if (!w) return;
  if (wave.width !== Math.round(w * dpr)) { wave.width = Math.round(w * dpr); wave.height = Math.round(h * dpr); wave.style.width = w + "px"; wave.style.height = h + "px"; }
  const g = wave.getContext("2d"), sx = sc.scrollLeft;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const X = beat => view.xOf(beat) - sx;
  const l = dragLoop || loop;
  if (l) { g.fillStyle = "rgba(255,138,61,.18)"; g.fillRect(X(l.a), 0, view.xOf(l.b - l.a), h); }
  g.fillStyle = "rgba(255,157,46,.35)";
  for (const [a, b] of activeStale()) g.fillRect(X(a), 0, Math.max(2, view.xOf(b - a)), h);
  g.fillStyle = "#c9648a";
  for (const take of list) {
    const { data, rate } = buffers.get(take.file).peaks;
    const first = Math.max(0, Math.floor(X(beatOf(take.startSec))));
    for (let x = first; x < w; x++) {
      const i0 = Math.floor((sec((x + sx) / view.bw) - take.startSec) * rate);
      const i1 = Math.max(i0 + 1, Math.floor((sec((x + sx + 1) / view.bw) - take.startSec) * rate));
      if (i0 >= data.length) break;
      let v = 0;
      for (let i = Math.max(0, i0); i < Math.min(data.length, i1); i++) if (data[i] > v) v = data[i];
      if (v > 0.002) g.fillRect(x, h / 2 - v * h / 2, 1, Math.max(1, v * h));
    }
  }
  g.fillStyle = position != null ? "#f7f4ef" : "#ff8a3d";
  g.fillRect(X(position != null ? position : startBeat), 0, 2, h);
}
let drawQueued = false;
function redraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; drawOverlay(); drawWave(); S.grid.requestDraw(); });
}
S.grid.registerLayer((g, info) => {
  g.fillStyle = "rgba(255,157,46,.10)";
  for (const [a, b] of activeStale()) g.fillRect(view.xOf(a), info.scrollY, Math.max(2, view.xOf(b - a)), info.height);
  const l = dragLoop || loop;
  if (l) { g.fillStyle = "#ff8a3d"; g.fillRect(view.xOf(l.a), info.scrollY, 1, info.height); g.fillRect(view.xOf(l.b), info.scrollY, 1, info.height); }
}, 50);

// ---------- עכבר: לחיצה על הסרגל = קפיצה, גרירה = לולאה ----------
function rulerDrag(e, beatAt) {
  const total = Math.max(song.totalBeats(), view.width / view.bw);
  const snapped = x => Math.max(0, Math.min(total, view.snapBeat(beatAt(x))));
  const near = beat => loop && Math.abs(view.xOf(beat) - view.xOf(beatAt(e.clientX))) < 7;
  // גרירה של קצה לולאה קיימת משנה רק אותו
  const anchor = near(loop && loop.a) ? loop.b : near(loop && loop.b) ? loop.a : snapped(e.clientX);
  let moved = false;
  const finish = () => {
    const l = dragLoop; dragLoop = null;
    if (moved && l) setLoop(l.a, l.b); else redraw();
  };
  S.drag.start({
    move(ev) {
      if (!moved && Math.abs(ev.clientX - e.clientX) < 5) return;
      moved = true;
      const b = snapped(ev.clientX);
      dragLoop = { a: Math.min(anchor, b), b: Math.max(anchor, b) };
      redraw();
    },
    up() { if (moved) finish(); else seek(snapped(e.clientX)); },
    lost: finish,
    cancel() { dragLoop = null; redraw(); },
  });
}
const inRuler = e => {
  const sc = $("scroller"), r = sc.getBoundingClientRect();
  return (e.target === $("grid") || e.target === $("content")) && e.clientY - r.top >= 0 && e.clientY - r.top < view.RULER;
};
$("scroller").addEventListener("mousedown", e => {
  if (e.button !== 0 || !inRuler(e)) return;
  e.preventDefault(); e.stopPropagation();
  S.emit("beforeaction");
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  rulerDrag(e, view.beatAtClient);
}, true);
$("scroller").addEventListener("contextmenu", e => {
  if (!inRuler(e)) return;
  e.preventDefault(); e.stopPropagation();
  if (loop) setLoop(null);
}, true);
wave.addEventListener("mousedown", e => {
  if (e.button !== 0) return;
  e.preventDefault();
  S.emit("beforeaction");
  rulerDrag(e, x => view.beatAt(x - wave.getBoundingClientRect().left + $("scroller").scrollLeft));
});
// Ctrl+גלגלת = זום סביב הסמן
function wheelZoom(e) {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  if (S.drag.busy()) return;
  const sc = $("scroller"), left = sc.getBoundingClientRect().left;
  const offset = Math.max(0, e.clientX - left), beat = (sc.scrollLeft + offset) / view.bw;
  view.setZoom(view.bw * Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * 0.0015), true);
  sc.scrollLeft = Math.max(0, beat * view.bw - offset);
}
$("scroller").addEventListener("wheel", wheelZoom, { passive: false });
wave.addEventListener("wheel", e => {
  if (e.ctrlKey || e.metaKey) wheelZoom(e);
  else { e.preventDefault(); $("scroller").scrollLeft += e.deltaX || e.deltaY; }
}, { passive: false });
$("scroller").addEventListener("scroll", redraw);

const K = S.shortcuts.register;
const free = () => !$("helpDialog").open;
K({ code: "Home", ctrl: false, when: free, action: "transport.home" });
K({ code: "PageUp", ctrl: false, when: free, action: "transport.prevPhrase" });
K({ code: "PageDown", ctrl: false, when: free, action: "transport.nextPhrase" });
K({ code: "KeyL", ctrl: false, shift: false, when: free, action: "transport.loop" });

// ---------- חיבור לאירועים ----------
let timing = "";
function timingChanged() {
  const now = JSON.stringify([song.tempoMap, song.timeSigs]);
  if (now === timing) return false;
  timing = now;
  return true;
}
S.on("change", () => {
  revision++;
  if (timingChanged()) { renderMapList(); if (playing) reschedule(); }
  updateBar(); redraw();
});
S.on("commit", () => { if (!updating) updateNote = routeMissing ? updateNote : ""; scheduleUpdate(); });
S.on("track", () => { updateBar(); redraw(); });
S.on("settings", () => { revision++; updateBar(); redraw(); scheduleUpdate(); });
S.on("phonemes", () => { revision++; });
for (const name of ["zoom", "layout", "step", "mode", "select"]) S.on(name, redraw);
S.on("transport", () => { if (!waveRow.hidden) drawWave(); });
window.addEventListener("resize", redraw);
S.on("ready", () => {
  timingChanged(); renderMapList();
  for (const id of ["dsSpeaker", "dsExpr", "dsGender", "dsSteps", "dsDepth", "dsPitchSteps", "dsVelocity", "octaveShift"]) {
    $(id).addEventListener("change", () => updateBar());
  }
  takes.forEach(t => loadBuffer(t.file));
  restoreCards();
  updateBar(); redraw(); scheduleUpdate();
});
})();
