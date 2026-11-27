/* ניגון: סינתיסייזר, מטרונום, ליווי מקובץ, סמן ניגון וסנכרון עם תוצאה מרונדרת. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song;
const midiHz = p => 440 * Math.pow(2, (p - 69) / 12);
let ac = null, master = null, live = [], timers = [];
let playing = false, position = null, startBeat = 0, t0 = 0, raf = 0, end = 0;
const hooks = [];       // {onStart(info), onTick(beat), onStop()}
const sources = [];     // fn(info) -> רשימת מקורות שמע לעצירה

function ctx() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === "suspended") ac.resume();
  return ac;
}
function voice(p, t, dur, dest, level = 1) {
  const a = ctx(), o = a.createOscillator(), f = a.createBiquadFilter(), g = a.createGain();
  o.type = "sawtooth"; o.frequency.value = midiHz(p);
  f.type = "lowpass"; f.frequency.value = 1600; f.Q.value = 0.7;
  const peak = 0.16 * level;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.015);
  g.gain.setValueAtTime(peak, t + Math.max(0.02, dur - 0.05));
  g.gain.linearRampToValueAtTime(0, t + dur);
  o.connect(f); f.connect(g); g.connect(dest || a.destination);
  o.start(t); o.stop(t + dur + 0.02);
  return o;
}
function click(t, strong, dest) {
  const a = ctx(), o = a.createOscillator(), g = a.createGain();
  o.frequency.value = strong ? 1600 : 1000;
  g.gain.setValueAtTime(strong ? 0.25 : 0.15, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + 0.06);
  return o;
}

// ---------- מטרונום (נזכר) ----------
let metronome = S.store.get("shir-metronome") === "1";
function setMetronome(on) {
  metronome = !!on;
  S.store.set("shir-metronome", on ? "1" : "0");
  S.emit("metronome", metronome);
  if (playing) { const at = position; startBeatPlay(at); }
}

// ---------- ליווי מקובץ שנבחר מהדיסק (לא נשמר בפרויקט) ----------
let backing = null, backUrl = null;
const backOffset = () => parseFloat($("backOff").value) || 0;
function backingSync(songSec) {
  if (!backing) return;
  const t = songSec + backOffset();
  if (t < 0 || (backing.duration && t >= backing.duration)) { backing.pause(); return; }
  if (backing.paused || Math.abs(backing.currentTime - t) > 0.12) backing.currentTime = t;
  if (backing.paused) backing.play().catch(() => {});
}
function backingStop() { if (backing) backing.pause(); }
function setBacking(file) {
  backingStop();
  if (backUrl) URL.revokeObjectURL(backUrl);
  backUrl = file ? URL.createObjectURL(file) : null;
  backing = file ? new Audio(backUrl) : null;
  if (backing) backing.volume = +$("backVol").value;
  $("btnBackClear").hidden = !file;
}
$("backIn").onchange = e => setBacking(e.target.files[0] || null);
$("btnBackClear").onclick = () => { $("backIn").value = ""; setBacking(null); };
$("backVol").oninput = e => { if (backing) backing.volume = +e.target.value; };

// ---------- ניגון ----------
function follow() { S.view.scrollToBeat(position, 40); }
function notify() { S.emit("transport", { playing, position }); }
function stopSynth() {
  playing = false;
  for (const o of live) { try { o.stop(); } catch (e) {} }
  live = [];
  timers.forEach(clearTimeout); timers = [];
  if (master) { try { master.disconnect(); } catch (e) {} master = null; }
}
function stop() {
  const was = playing || position != null;
  stopSynth(); cancelAnimationFrame(raf);
  if (syncAudio) { const a = syncAudio; syncAudio = null; a.pause(); }
  backingStop();
  position = null;
  if (was) for (const h of hooks) if (h.onStop) h.onStop();
  notify();
}
function startBeatPlay(from) {
  stop();
  const a = ctx();
  master = a.createGain(); master.connect(a.destination);
  const fromSec = S.time.beatToSec(from);
  t0 = a.currentTime + 0.08 - fromSec;
  const timeOf = beat => t0 + S.time.beatToSec(beat);
  live = [];
  const tracks = S.tracks.audible();
  for (const tr of tracks) for (const n of S.tracks.audibleNotes(tr)) {
    if (n.start + n.len <= from) continue;
    const s = timeOf(Math.max(n.start, from));
    live.push(voice(n.pitch, s, timeOf(n.start + n.len) - s, master, tr.volume == null ? 1 : tr.volume));
  }
  end = Math.max(song.totalBeats(), ...song.tracks.flatMap(t => t.notes.map(n => n.start + n.len)));
  if (metronome) {
    const first = S.time.barAt(from).bar;
    for (let bar = first; bar < song.bars; bar++) {
      const start = S.time.barToBeat(bar), len = S.time.barLength(bar), unit = 4 / S.time.sigAtBar(bar).den;
      for (let at = 0; at < len - 1e-9; at += unit) if (start + at >= from - 1e-9) live.push(click(timeOf(start + at), at === 0, master));
    }
  }
  const info = { ac: a, from, timeOf, dest: master };
  for (const fn of sources) live.push(...(fn(info) || []));
  playing = true; position = from;
  for (const h of hooks) if (h.onStart) h.onStart(info);
  const tick = () => {
    if (!playing) return;
    position = Math.max(from, S.time.secToBeat(Math.max(0, ac.currentTime - t0)));
    if (position >= end) { stop(); return; }
    backingSync(S.time.beatToSec(position));
    for (const h of hooks) if (h.onTick) h.onTick(position);
    if (!playing) return;
    follow(); notify(); raf = requestAnimationFrame(tick);
  };
  tick();
}

// ניגון תוצאה מרונדרת עם סמן רץ על הלבנים
let syncAudio = null;
function attachSync(audio, meta) {
  const tick = () => {
    if (syncAudio !== audio) return;
    // הסמן מחושב לפי מפת הקצב והקצב שבהם בוצע הרינדור
    const sec = S.time.beatToSec(meta.offsetBeats) + audio.currentTime;
    position = song.tempoMap.length > 1 ? S.time.secToBeat(sec) : meta.offsetBeats + audio.currentTime * meta.tempo / 60;
    backingSync(sec);
    follow(); notify(); raf = requestAnimationFrame(tick);
  };
  audio.addEventListener("play", () => {
    stopSynth(); cancelAnimationFrame(raf);
    const prev = syncAudio; syncAudio = audio;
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

S.transport = {
  get playing() { return playing || !!syncAudio; },
  get position() { return position; },
  get startBeat() { return startBeat; },
  get metronome() { return metronome; },
  setMetronome,
  play(from) { startBeatPlay(from === undefined ? startBeat : from); },
  stop,
  toggle() { if (playing || syncAudio) stop(); else startBeatPlay(startBeat); },
  seek(beat) { startBeat = Math.max(0, beat); if (playing) startBeatPlay(startBeat); else notify(); },
  ping: p => voice(p, ctx().currentTime, 0.25),
  context: ctx, voice, attachSync,
  addHook(h) { hooks.push(h); return () => hooks.splice(hooks.indexOf(h), 1); },
  addSource(fn) { sources.push(fn); },
};
S.on("beforeload", () => { stop(); startBeat = 0; });
})();
