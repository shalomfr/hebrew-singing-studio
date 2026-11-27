/* שירה: רינדור DiffSinger, כרטיסי קולות, דוגמאות, השמעת לבנה/מילה. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song;
const clampNum = S.clampNum;
let lastGuide = null;      // {file, meta}
let busy = false;

const outUrl = file => `${S.api.base}/out/${encodeURIComponent(file)}`;
function addOut(label, file, meta) {
  const audio = S.versions.add(label, file, meta);
  S.emit("output", { file, meta, label, audio });
  return audio;
}
function showWarnings(warnings) {
  const box = $("renderWarn");
  const list = Array.isArray(warnings) ? [...new Set(warnings)] : [];
  box.hidden = !list.length;
  box.replaceChildren(...list.map(w => el("div", "", "⚠ " + w)));
}
async function loadServerStatus() {
  try {
    const st = await S.api.fetch("/api/status");
    if (!st.diffsinger) $("prog").textContent = "שגיאה: חסרים קבצי בנק הקול models/tiger";
    S.emit("serverstatus", st);
  } catch (e) {
    $("prog").textContent = "אין חיבור לשרת (להריץ start.bat)";
  }
}
async function runJob(url, body, progress = msg => { $("prog").textContent = msg; }) {
  progress("מתחיל…"); showWarnings([]);
  try {
    const started = await S.api.post(url, body);
    const j = await S.api.waitJob(started.job, progress);
    progress("מוכן");
    showWarnings(j.warnings);
    return j;
  } catch (err) {
    progress("שגיאה: " + err.message);
    return null;
  }
}
function renderPayload(proj, speaker) {
  const octVal = $("octaveShift").value;
  return {
    project: proj,
    speaker: speaker || $("dsSpeaker").value,
    ...S.phonemes.options(),
    expr: clampNum($("dsExpr").value, 0, 1.5, 1),
    gender: clampNum($("dsGender").value, -4, 4, 0),
    octaveShift: octVal === "auto" ? "auto" : (parseInt(octVal, 10) || 0),
    steps: parseInt($("dsSteps").value, 10) || 25,
    depth: clampNum($("dsDepth").value, 0.1, 0.6, 0.6),
    pitchSteps: Math.round(clampNum($("dsPitchSteps").value, 1, 50, 12)),
    velocity: clampNum($("dsVelocity").value, 0.5, 2, 1),
  };
}
// אוקטבה אוטומטית לפי כל השיר (אותו כלל כמו בשרת), כדי שמשפט בודד יישמע כמו בשיר המלא
function songOctaveShift() {
  const pitches = [];
  let singing = false;
  for (const n of S.notes.sorted()) {
    singing = !!n.lyric && (n.lyric !== "-" || singing);
    if (singing) pitches.push(n.pitch);
  }
  if (!pitches.length) return 0;
  pitches.sort((a, b) => a - b);
  const mid = pitches.length >> 1, median = pitches.length % 2 ? pitches[mid] : (pitches[mid - 1] + pitches[mid]) / 2;
  return median > 65 ? -12 : median < 48 ? 12 : 0;
}
const setBusy = on => {
  busy = on;
  for (const id of ["btnSing", "btnSingSel"]) $(id).disabled = on;
};
// kind: "song" / "line" = משקף את הלבנים שעל המסך ולכן מתעדכן איתן; בלי kind = תוצאה חד-פעמית
async function render(proj, offsetBeats, label, autoplay, kind) {
  const meta = { offsetBeats, tempo: proj.tempo }, trackId = song.track.id;
  setBusy(true);
  const payload = renderPayload(proj);
  if (autoplay && payload.octaveShift === "auto") payload.octaveShift = songOctaveShift();
  const res = await runJob("/api/render", payload);
  setBusy(false);
  if (!res || !res.file) return null;
  const audio = addOut(label, res.file, meta);
  lastGuide = { file: res.file, meta };
  if (Array.isArray(res.phonemes)) $("phPrev").textContent = res.phonemes.map(p => `${String(p.lyric).replace(/^\{[^}]*\}/, "")}=[${p.phonemes}]`).join("  ·  ");
  S.emit("rendered", { file: res.file, meta, label, audio, kind, trackId, payload, pitchShiftApplied: res.pitchShiftApplied });
  if (autoplay) audio.play().catch(() => {});
  return res;
}
function singAll() {
  if (!song.notes.some(S.lyrics.isHead)) { $("prog").textContent = "אין עדיין תווים עם מילים"; return; }
  return render(S.project.forRender(), 0, "השירה", false, "song");
}
function singLine() {
  const n = S.selection.primary;
  if (!n) { $("prog").textContent = "יש לבחור תו קודם"; S.say("יש לבחור תו קודם"); return; }
  const { line } = S.lyrics.lineOf(n);
  if (!line.some(S.lyrics.isHead)) { $("prog").textContent = "אין מילים במשפט של התו הנבחר"; return; }
  const offset = line[0].start;
  return render(S.project.forRender({ notes: line, offset }), offset, "המשפט הנבחר", true, "line");
}
// השמעה קצרה של כמה לבנים (הברה או מילה) בלי להוסיף לרשימת התוצאות
let previewAudio = null;
async function preview(notes, speaker) {
  const heads = notes.filter(n => n.lyric);
  if (!heads.length || !heads.some(S.lyrics.isHead)) { S.say("אין מה להשמיע — התו בלי הברה"); return null; }
  if (busy) { S.say("עוד רגע — מכין שירה אחרת"); return null; }
  const list = S.notes.sorted(notes), offset = list[0].start;
  const payload = renderPayload(S.project.forRender({ notes: list, offset }), speaker);
  if (payload.octaveShift === "auto") payload.octaveShift = songOctaveShift();
  setBusy(true);
  const res = await runJob("/api/render", payload, msg => S.say("מכין את השירה: " + msg));
  setBusy(false);
  if (!res || !res.file) return null;
  S.transport.stop();
  if (previewAudio) previewAudio.pause();
  previewAudio = new Audio(outUrl(res.file));
  previewAudio.play().catch(() => {});
  return res;
}
// דוגמה לקול: שלוש הברות קצרות
async function sample(speaker) {
  if (busy) { S.say("עוד רגע — מכין שירה אחרת"); return; }
  const proj = { version: 2, tempo: 90, bars: 1, notes: [
    { start: 0, len: 1, pitch: 57, lyric: "שָׁ", wordEnd: false }, { start: 1, len: 1, pitch: 60, lyric: "לוֹם", wordEnd: true },
    { start: 2, len: 1.5, pitch: 57, lyric: "לָה", wordEnd: true }] };
  const payload = renderPayload(proj, speaker);
  payload.octaveShift = 0;
  setBusy(true);
  const res = await runJob("/api/render", payload, msg => S.say("מכין דוגמה: " + msg));
  setBusy(false);
  if (!res || !res.file) return;
  if (previewAudio) previewAudio.pause();
  previewAudio = new Audio(outUrl(res.file));
  previewAudio.play().catch(() => {});
}

// ---------- כרטיסי קולות ----------
function renderVoices() {
  const select = $("dsSpeaker");
  $("voiceCards").replaceChildren(...[...select.options].map(o => {
    const card = el("div", "voice" + (o.value === select.value ? " on" : ""));
    card.dataset.voice = o.value;
    const pick = S.btn(o.textContent, () => {
      select.value = o.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, "voice-pick");
    pick.setAttribute("aria-pressed", String(o.value === select.value));
    card.append(pick, S.btn("דוגמה", () => sample(o.value), "voice-sample"));
    return card;
  }));
}
$("dsSpeaker").addEventListener("change", renderVoices);
S.on("settings", renderVoices);

$("btnSing").onclick = () => { S.emit("beforeaction"); singAll(); };
$("btnSingSel").onclick = () => { S.emit("beforeaction"); singLine(); };
S.sing = { render, runJob, renderPayload, songOctaveShift, preview, sample, addOut, singAll, singLine, loadServerStatus, renderVoices, get lastGuide() { return lastGuide; } };
})();
