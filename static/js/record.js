/* הקלטה מהמיקרופון או קובץ שמע -> לבנים. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song;

function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([view], { type: "audio/wav" });
}
// המרה ל-WAV מונו בדפדפן כדי שהשרת לא יצטרך מפענחים; אם נכשל נשלח הקובץ המקורי
async function toWav(blob) {
  try {
    const buf = await S.transport.context().decodeAudioData(await blob.arrayBuffer());
    const rate = 22050;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * rate)), rate);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
    return { blob: encodeWav((await off.startRendering()).getChannelData(0), rate), name: "melody.wav" };
  } catch (e) {
    return { blob, name: blob.name || "melody.webm" };
  }
}
let transcribing = false, recorder = null;
const buttons = () => [...document.querySelectorAll("#btnAudioIn, #btnRec")];
async function transcribe(blob) {
  if (transcribing) return;
  transcribing = true; buttons().forEach(b => { b.disabled = true; });
  try {
    S.say("מכין את ההקלטה…");
    const wav = await toWav(blob);
    const form = new FormData();
    form.append("audio", wav.blob, wav.name);
    form.append("tempo", String(song.tempo));
    S.say("מזהה תווים…");
    const started = await S.api.fetch("/api/transcribe", { method: "POST", body: form });
    const job = await S.api.waitJob(started.job, S.say);
    if (!job.notes || !job.notes.length) throw new Error("לא זוהו תווים בהקלטה");
    S.emit("beforeaction");
    if (!S.files.confirmReplace()) { S.say("הייבוא בוטל"); return; }
    S.project.importNotes(job.notes, job.tempo || song.tempo);
    S.say(`זוהו ${song.notes.length} תווים מההקלטה`);
  } catch (err) {
    S.say("זיהוי המנגינה נכשל: " + err.message);
  } finally {
    transcribing = false; buttons().forEach(b => { b.disabled = false; });
  }
}
$("audioIn").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) transcribe(f); };
async function toggleRecord() {
  if (recorder) { recorder.stop(); return; }
  S.transport.stop();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
    const chunks = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
    rec.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      recorder = null; $("btnRec").textContent = "שיר למיקרופון";
      transcribe(new Blob(chunks, { type: rec.mimeType }));
    };
    rec.start();
    recorder = rec;
    $("btnRec").textContent = "סיים הקלטה";
    S.say(`מקליט… שיר בקצב ${song.tempo} ולחץ 'סיים הקלטה'`);
  } catch (err) {
    S.say("אין גישה למיקרופון: " + err.message);
  }
}
// קובץ אחד לשני הסוגים: MIDI מיובא, שמע מתומלל
$("melodyIn").onchange = e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (/\.midi?$/i.test(f.name)) S.files.importMidiFile(f); else transcribe(f);
};

S.record = { transcribe, toWav, encodeWav };
S.actions.register({ id: "record.toggle", label: "שיר למיקרופון", help: "שר או זמזם, והמחשב יהפוך את זה לתווים", run: toggleRecord });
S.actions.register({ id: "record.audioFile", label: "מנגינה מקובץ שמע", help: "קובץ הקלטה של קול יחיד", run: () => $("audioIn").click() });
S.actions.register({ id: "record.melodyFile", label: "טען קובץ מנגינה", help: "קובץ שמע של קול יחיד, או קובץ MIDI", run: () => $("melodyIn").click() });
})();
