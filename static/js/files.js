/* שמירה וטעינה של קובץ פרויקט, ייבוא וייצוא MIDI. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song;

function download(name, blob) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function saveProject() {
  download("שיר.json", new Blob([JSON.stringify(S.project.serialize(), null, 1)], { type: "application/json" }));
}
$("fileIn").onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(t => { S.project.load(JSON.parse(t)); S.history.commit(); }).catch(err => { console.warn(err); alert("קובץ לא תקין"); });
  e.target.value = "";
};

// ---------- ייצוא MIDI ----------
function vlq(n) { const b = [n & 0x7f]; while ((n >>= 7)) b.unshift((n & 0x7f) | 0x80); return b; }
const PPQ = 480;
function trackChunk(events) {
  events.sort((a, b) => a.t - b.t || a.o - b.o);
  const body = [];
  let last = 0;
  for (const x of events) { body.push(...vlq(x.t - last), ...x.d); last = x.t; }
  body.push(0, 0xff, 0x2f, 0);
  const L = body.length;
  return [0x4d, 0x54, 0x72, 0x6b, (L >> 24) & 255, (L >> 16) & 255, (L >> 8) & 255, L & 255, ...body];
}
function conductorEvents() {
  const ev = [];
  for (const t of song.tempoMap) {
    const mpq = Math.round(60000000 / t.bpm);
    ev.push({ t: Math.round(t.beat * PPQ), o: -3, d: [0xff, 0x51, 3, (mpq >> 16) & 255, (mpq >> 8) & 255, mpq & 255] });
  }
  for (const s of song.timeSigs) {
    ev.push({ t: Math.round(S.time.barToBeat(s.bar) * PPQ), o: -2, d: [0xff, 0x58, 4, s.num, Math.log2(s.den), 24, 8] });
  }
  return ev;
}
function noteEvents(notes, channel) {
  const ev = [], enc = new TextEncoder();
  for (const n of S.notes.sorted(notes).filter(x => !x.muted)) {
    const s = Math.round(n.start * PPQ), e = Math.round((n.start + n.len) * PPQ);
    if (n.lyric) {
      // מקף בסוף הברה = המילה ממשיכה (מוסכמת קריוקי)
      const t = [...enc.encode(n.lyric + (S.lyrics.isHead(n) && n.wordEnd === false ? "-" : ""))];
      ev.push({ t: s, o: 0, d: [0xff, 0x05, ...vlq(t.length), ...t] });
    }
    // עוצמת התו (gain בדציבלים) קובעת את ה-velocity; השדה velocity של תו הוא מהירות הגייה
    const loud = Math.max(1, Math.min(127, Math.round(90 * Math.pow(10, (n.gain || 0) / 40))));
    ev.push({ t: s, o: 1, d: [0x90 | channel, n.pitch, loud] });
    ev.push({ t: e, o: -1, d: [0x80 | channel, n.pitch, 0] });
  }
  return ev;
}
function buildMidi() {
  const tracks = song.tracks.filter((t, i) => i === 0 || t.notes.length);
  const chunks = tracks.map((t, i) => trackChunk([...(i === 0 ? conductorEvents() : []), ...noteEvents(t.notes, i % 16 === 9 ? 10 : i % 16)]));
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, chunks.length > 1 ? 1 : 0, 0, chunks.length, (PPQ >> 8) & 255, PPQ & 255];
  return new Uint8Array([...head, ...chunks.flat()]);
}
function exportMidi() { download("שיר.mid", new Blob([buildMidi()], { type: "audio/midi" })); }

// ---------- ייבוא MIDI ----------
function decodeMidiText(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch (e) { return new TextDecoder("windows-1255").decode(bytes); }
}
function parseMidi(buffer) {
  const d = new Uint8Array(buffer);
  const str = (p, n) => String.fromCharCode(...d.subarray(p, p + n));
  const u32 = p => ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
  const u16 = p => (d[p] << 8) | d[p + 1];
  if (str(0, 4) !== "MThd") throw new Error("זה לא קובץ MIDI");
  const division = u16(12);
  if (division & 0x8000) throw new Error("קובץ MIDI עם תזמון SMPTE אינו נתמך");
  const tracks = [], tempos = [], sigs = [];
  let bpm = null, p = 8 + u32(4);
  while (p + 8 <= d.length) {
    const type = str(p, 4), end = Math.min(d.length, p + 8 + u32(p + 4));
    p += 8;
    if (type !== "MTrk") { p = end; continue; }
    const tr = { name: "", notes: [], lyrics: [] }, open = new Map();
    let tick = 0, status = 0;
    const readVar = () => { let v = 0, b; do { b = d[p++]; v = v * 128 + (b & 0x7f); } while (b & 0x80 && p < end); return v; };
    while (p < end) {
      tick += readVar();
      if (d[p] & 0x80) status = d[p++];
      if (status === 0xff) {
        const meta = d[p++], len = readVar(), data = d.subarray(p, p + len);
        p += len;
        if (meta === 0x51 && len === 3) {
          const value = 60000000 / ((data[0] << 16) | (data[1] << 8) | data[2]);
          if (bpm === null) bpm = value;
          tempos.push({ tick, bpm: value });
        } else if (meta === 0x58 && len >= 2) sigs.push({ tick, num: data[0], den: 2 ** data[1] });
        else if (meta === 0x03) tr.name = decodeMidiText(data);
        else if (meta === 0x05) tr.lyrics.push({ tick, text: decodeMidiText(data) });
      } else if (status === 0xf0 || status === 0xf7) { const len = readVar(); p += len; }
      else if (status >= 0x80) {
        const kind = status & 0xf0, ch = status & 15;
        const a = d[p++], b = (kind === 0xc0 || kind === 0xd0) ? 0 : d[p++];
        if (ch === 9) continue;                       // ערוץ תופים
        const key = ch * 128 + a;
        if (kind === 0x90 || kind === 0x80) {
          const s = open.get(key);
          if (s !== undefined) { if (tick > s) tr.notes.push({ tick: s, end: tick, pitch: a }); open.delete(key); }
          if (kind === 0x90 && b > 0) open.set(key, tick);
        }
      } else throw new Error("קובץ MIDI פגום");
    }
    tracks.push(tr);
    p = end;
  }
  return { division, bpm, tracks, tempos, sigs };
}
// ערוץ מונופוני: בתווים שמתחילים יחד נשמר הגבוה, ובחפיפה הקודם מתקצר
function toMonophonic(list) {
  const out = [];
  for (const n of list.slice().sort((a, b) => a.tick - b.tick || b.pitch - a.pitch)) {
    const prev = out[out.length - 1];
    if (prev && prev.tick === n.tick) continue;
    if (prev && prev.end > n.tick) prev.end = n.tick;
    out.push({ ...n });
  }
  return out;
}
// מפת הקצב והמשקלים שבקובץ, ביחידות של האפליקציה
function midiTiming(midi) {
  const tempoMap = [];
  for (const t of midi.tempos.slice().sort((a, b) => a.tick - b.tick)) {
    const beat = t.tick / midi.division, bpm = S.clampNum(Math.round(t.bpm * 100) / 100, 30, 260, 100);
    if (beat > 0 && bpm !== (tempoMap.length ? tempoMap[tempoMap.length - 1].bpm : Math.round((midi.bpm || 100) * 100) / 100)) tempoMap.push({ beat, bpm });
  }
  const timeSigs = [{ bar: 0, num: 4, den: 4 }];
  let bar = 0, at = 0;
  for (const s of midi.sigs.slice().sort((a, b) => a.tick - b.tick)) {
    if (!(s.num >= 1 && s.num <= 32) || ![1, 2, 4, 8, 16].includes(s.den)) continue;
    const prev = timeSigs[timeSigs.length - 1], len = prev.num * 4 / prev.den;
    const add = Math.max(0, Math.round((s.tick / midi.division - at) / len));
    bar += add; at += add * len;
    if (prev.bar === bar) Object.assign(prev, { num: s.num, den: s.den });
    else timeSigs.push({ bar, num: s.num, den: s.den });
  }
  return { tempoMap, timeSigs };
}
const confirmReplace = () => !song.notes.length || confirm("לייבא ולהחליף את התווים הקיימים? (אפשר לבטל עם Ctrl+Z)");
async function importMidiFile(f) {
  S.emit("beforeaction");
  try {
    const midi = parseMidi(await f.arrayBuffer());
    const cands = midi.tracks.filter(t => t.notes.length);
    if (!cands.length) throw new Error("לא נמצאו תווים בקובץ");
    const lyricTracks = midi.tracks.filter(t => t.lyrics.length);
    let best = cands.find(t => t.lyrics.length) || cands.reduce((a, b) => b.notes.length > a.notes.length ? b : a);
    if (cands.length > 1) {
      const menu = cands.map((t, i) => `${i + 1}. ${t.name || "ערוץ"} (${t.notes.length} תווים)`).join("\n");
      const answer = prompt("איזה ערוץ לייבא?\n" + menu, String(cands.indexOf(best) + 1));
      if (answer === null) return;
      best = cands[parseInt(answer, 10) - 1] || best;
    }
    if (!confirmReplace()) return;
    const lyrics = best.lyrics.length ? best.lyrics : (lyricTracks.length ? lyricTracks[0].lyrics : []);
    const tol = midi.division / 8;
    const list = toMonophonic(best.notes).map(n => {
      const note = { start: n.tick / midi.division, len: (n.end - n.tick) / midi.division, pitch: n.pitch, lyric: "" };
      const ly = lyrics.find(l => Math.abs(l.tick - n.tick) <= tol);
      const text = ly ? ly.text.replace(/[\r\n\/\\]/g, "").trim() : "";
      if (text === "-" || text === "+" || text === "_") note.lyric = "-";
      else if (text) {
        note.wordEnd = !text.endsWith("-");
        note.lyric = text.replace(/^-+|-+$/g, "");
      }
      return note;
    });
    S.project.importNotes(list, midi.bpm ? Math.round(midi.bpm * 100) / 100 : song.tempo, midiTiming(midi));
    S.say(`יובאו ${song.notes.length} תווים מ-MIDI`);
  } catch (err) {
    S.say("ייבוא MIDI נכשל: " + err.message);
  }
}
$("midiIn").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) importMidiFile(f); };

S.files = { download, saveProject, buildMidi, parseMidi, importMidiFile, toMonophonic, confirmReplace };

S.actions.register({ id: "project.save", label: "שמור פרויקט", help: "שומר את השיר לקובץ שאפשר לטעון אחר כך", run: saveProject });
S.actions.register({ id: "project.load", label: "טען פרויקט", help: "פותח שיר ששמרת קודם", run: () => $("fileIn").click() });
S.actions.register({ id: "midi.export", label: "ייצוא MIDI", help: "קובץ תווים לתוכנות מוזיקה", run: exportMidi });
S.actions.register({ id: "midi.import", label: "ייבוא MIDI", help: "טוען מנגינה מקובץ MIDI", run: () => $("midiIn").click() });
S.actions.register({
  id: "project.clear", label: "נקה הכול", help: "מוחק את כל התווים (אפשר לבטל)",
  run: () => {
    if ((!song.notes.length && !song.tray.length) || confirm("למחוק את כל התווים?")) {
      S.transport.stop(); song.notes = []; song.tray = []; S.selection.clear(); S.history.commit();
    }
  },
});
})();
