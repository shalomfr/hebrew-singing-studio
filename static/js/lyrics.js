/* מילים על תווים: שורות, מליזמה, מגש, פיצול/איחוד, פירוק טקסט ופיזור. */
(() => {
"use strict";
const S = window.Shira, song = S.song;
const sorted = () => S.notes.sorted();
const isHead = n => !!n && !!n.lyric && n.lyric !== "-";

const gapBeats = () => S.const.PHRASE_GAP_SEC * song.tempo / 60;
const isGapStart = (list, i) => i === 0 || list[i].start - (list[i - 1].start + list[i - 1].len) > gapBeats();
// מחלק את התווים הממוינים לשורות: רווח ארוך או סימון שורה חדשה מהטקסט
function getLines() {
  const list = sorted(), lines = [];
  list.forEach((n, i) => {
    if (isGapStart(list, i) || n.lineStart) lines.push([]);
    lines[lines.length - 1].push(n);
  });
  return lines;
}
function lineOf(note) {
  for (const l of getLines()) { const i = l.indexOf(note); if (i >= 0) return { line: l, index: i }; }
  return null;
}
// תווים בלי הברה: ריקים, או '-' שאין לפניו הברה באותה שורה
function orphanIds() {
  const out = new Set();
  for (const l of getLines()) {
    let has = false;
    for (const n of l) {
      if (isHead(n)) has = true;
      else if (!n.lyric) { has = false; out.add(n.id); }
      else if (!has) out.add(n.id);
    }
  }
  return out;
}
// המילה שהתו שייך אליה: התווים שנושאים הברות (והמליזמות שביניהם ואחריהם)
function wordOf(note) {
  const info = note && lineOf(note);
  if (!info) return [];
  let word = [], closed = false;
  for (const n of info.line) {
    if (n.lyric === "-" && word.length) { word.push(n); continue; }
    if (!isHead(n) || closed) {
      if (word.includes(note)) return word;
      word = []; closed = false;
      if (!isHead(n)) continue;
    }
    word.push(n);
    closed = n.wordEnd !== false;
  }
  return word.includes(note) ? word : [note];
}

// ---------- פעולות על תוכן שורה (ההברות זזות, התווים נשארים) ----------
// שדות ששייכים להברה (ולא לתו) ונעים איתה
const SYL_KEYS = ["wordEnd", "ph"];
const cell = (lyric, wordEnd, extra) => Object.assign({}, extra, { lyric: lyric || "", wordEnd });
const EMPTY = () => cell("");
const cellOf = n => {
  const c = { lyric: n.lyric };
  for (const k of SYL_KEYS) c[k] = n[k];
  return c;
};
const readLine = line => line.map(cellOf);
function writeCell(n, c) {
  n.lyric = c.lyric;
  for (const k of SYL_KEYS) if (isHead(n) && c[k] !== undefined) n[k] = c[k]; else delete n[k];
}
const writeLine = (line, cells) => line.forEach((n, i) => writeCell(n, cells[i] || EMPTY()));
function toTray(c) {
  if (!c.lyric || c.lyric === "-") return;
  const item = { text: c.lyric, wordEnd: c.wordEnd };
  for (const k of SYL_KEYS) if (k !== "wordEnd" && c[k] !== undefined) item[k] = c[k];
  song.tray.push(item);
}
const fromTray = item => { const { text, ...rest } = item; return Object.assign(rest, { lyric: text }); };
function groupLen(cells, i) { let k = 1; while (i + k < cells.length && cells[i + k].lyric === "-") k++; return k; }
// קיצוץ חזרה לאורך השורה: קודם נספגים תאים ריקים אחרי from, ואחרי כן הסוף עובר למגש
function trimLine(cells, len, from) {
  while (cells.length > len) {
    let k = -1;
    for (let i = from; i < cells.length; i++) if (!cells[i].lyric) { k = i; break; }
    if (k >= 0) cells.splice(k, 1); else toTray(cells.pop());
  }
}
// קביעת אורך המליזמה של הברה במקום i
function opSetSpan(cells, i, span) {
  const len = cells.length, old = groupLen(cells, i);
  span = Math.max(1, Math.min(len - i, span));
  if (span > old) {
    cells.splice(i + old, 0, ...Array.from({ length: span - old }, () => cell("-")));
    trimLine(cells, len, i + span);
  } else if (span < old) {
    cells.splice(i + span, old - span);
    while (cells.length < len) cells.push(EMPTY());
  }
}
// הזזת כל ההברות מהמקום i ועד סוף השורה ב-delta תווים
function opShift(cells, i, delta) {
  const len = cells.length;
  if (delta > 0) {
    cells.splice(i, 0, ...Array.from({ length: delta }, EMPTY));
    while (cells.length > len) toTray(cells.pop());
  } else if (delta < 0) {
    const d = Math.min(i, -delta);
    cells.splice(i - d, d).forEach(toTray);
    for (let k = 0; k < d; k++) cells.push(EMPTY());
  }
}
// פירוק טקסט לאותיות עם הניקוד שלהן; פונמות בסוגריים מרובעים הן יחידה אחת
function clusters(text) {
  if (text.startsWith("[")) return [text];
  return text.match(/[^֑-ֽֿ-ׇ'׳][֑-ֽֿ-ׇ'׳]*|./g) || [];
}
// פיצול בשורת ההברות: ההברות שאחרי זזות תו אחד
function splitSyllable(note, at) {
  const info = lineOf(note); if (!info) return;
  const parts = clusters(note.lyric);
  if (at <= 0 || at >= parts.length) return;
  const cells = readLine(info.line), i = info.index, span = groupLen(cells, i), len = cells.length;
  const a = cell(parts.slice(0, at).join(""), false), b = cell(parts.slice(at).join(""), cells[i].wordEnd);
  cells[i] = a;
  if (span > 1) cells[i + 1] = b;
  else { cells.splice(i + 1, 0, b); trimLine(cells, len, i + 2); }
  writeLine(info.line, cells);
  S.history.commit();
}
function mergeSyllables(first, second) {
  first.lyric += second.lyric;
  if (second.wordEnd === undefined) delete first.wordEnd; else first.wordEnd = second.wordEnd;
  delete first.ph;
  writeCell(second, cell("-"));
  S.history.commit();
}
// חציית לבנה לשתיים: החצי השני ממשיך את אותה הברה. מחזיר את התו החדש (בלי commit)
function halveNote(n) {
  if (n.len < 0.25 - 1e-9) return null;
  const half = n.len / 2;
  n.len = half;
  return S.notes.add({ start: n.start + half, len: half, pitch: n.pitch, lyric: n.lyric ? "-" : "" });
}
// פיצול הברה "כמו לגו": הלבנה נחצית, בלי להזיז הברות אחרות
function splitBrick(note, at) {
  const info = lineOf(note); if (!info || !isHead(note)) return false;
  const parts = clusters(note.lyric);
  if (at <= 0 || at >= parts.length) return false;
  const next = info.line[info.index + 1];
  const target = next && next.lyric === "-" ? next : halveNote(note);
  if (!target) { S.say("התו קצר מדי לפיצול — להאריך אותו קודם"); return false; }
  const end = note.wordEnd;
  writeCell(note, cell(parts.slice(0, at).join(""), false));
  writeCell(target, cell(parts.slice(at).join(""), end));
  S.history.commit();
  return true;
}

function deleteNote(n) {
  if (!n || !song.notes.includes(n)) return;
  S.emit("beforedelete", n);
  const info = lineOf(n);
  if (info && isHead(n)) {
    const next = info.line[info.index + 1];
    // אם יש מליזמה, ההברה עוברת לתו הבא; אחרת היא ממתינה במגש
    if (next && next.lyric === "-") writeCell(next, cellOf(n));
    else toTray(cellOf(n));
  }
  if (n.lineStart && info && info.line[info.index + 1]) info.line[info.index + 1].lineStart = true;
  song.notes = song.notes.filter(x => x !== n);
  S.history.commit();
}

// טקסט שהוקלד בתו אחד; מילה עם מקפים נפרסת על התו הזה והבאים אחריו, בלי להזיז כלום
function applyTyped(n, value) {
  const v = value.trim();
  if (!v) { writeCell(n, EMPTY()); return 1; }
  const items = parseText(v);
  if (!items.length) { writeCell(n, EMPTY()); return 1; }
  if (items.length === 1) {
    const it = items[0];
    if (it.kind === "mel") writeCell(n, cell("-"));
    else if (it.kind === "skip") writeCell(n, EMPTY());
    else {
      const keep = isHead(n) ? n.wordEnd : true;
      writeCell(n, cell(it.text, /[-–—]$/.test(v) ? false : keep));
    }
    return 1;
  }
  const list = sorted(), i = list.indexOf(n);
  items.forEach((it, k) => {
    const t = list[i + k];
    const c = it.kind === "mel" ? cell("-") : it.kind === "skip" ? EMPTY() : cell(it.text, it.wordEnd);
    // הברה קיימת בתו שאחרי שנדרסת עוברת למגש ולא נעלמת
    if (t && k && isHead(t) && t.lyric !== c.lyric) toTray(cellOf(t));
    if (t) writeCell(t, c); else toTray(c);
  });
  return Math.min(items.length, list.length - i);
}

// ---------- מילים בכמות ----------
// מפרק טקסט מנוקד ומפוצל במקפים לרשימת פריטים: הברה / מליזמה / דילוג (·)
function parseText(text) {
  const items = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const first = items.length;
    const toks = rawLine.match(/(?:\[[^\]]*\]|\[|[^\s\[־])+/g) || [];
    for (const tk of toks) {
      if (/^[-–—]+$/.test(tk)) { items.push({ kind: "mel" }); continue; }
      if (tk === "·") { items.push({ kind: "skip" }); continue; }
      const segs = tk.split(/[-–—](?![^\[\]]*\])/)
        .map(s => s.startsWith("[") ? s : s.replace(/[.,;:!?"״“”()׀׃…]/g, ""));
      if (segs.every(s => !s)) continue;
      while (segs.length && !segs[0]) segs.shift();
      let continues = false;
      while (segs.length && !segs[segs.length - 1]) { segs.pop(); continues = true; }
      let lastSyl = null;
      for (const s of segs) {
        if (!s) { items.push({ kind: "mel" }); continue; }
        lastSyl = { kind: "syl", text: s, wordEnd: false };
        items.push(lastSyl);
      }
      if (lastSyl) lastSyl.wordEnd = !continues;
    }
    if (items.length > first) items[first].lineStart = true;
  }
  return items;
}
const itemCell = it => it.kind === "mel" ? cell("-") : it.kind === "skip" ? EMPTY() : cell(it.text, it.wordEnd);
// מציב פריטים על התווים לפי הסדר, מהתו הראשון. שורה חדשה בטקסט קופצת לתחילת
// המשפט המוזיקלי הבא אם נשארו עד אליו 3 תווים לכל היותר (הם נשארים ריקים).
// הברות שלא נשאר להן תו ממתינות במגש. תווים שאחרי סוף הטקסט לא משתנים.
function placeItems(items) {
  const list = sorted();
  let i = 0, placed = 0;
  const dropped = song.tray.length;     // הפיזור מתחיל מגש חדש, ומודיעים על כך
  song.tray = [];
  for (const it of items) {
    if (it.lineStart && i > 0) {
      let p = i;
      while (p < list.length && !isGapStart(list, p)) p++;
      if (p < list.length && p - i <= 3) for (; i < p; i++) { writeCell(list[i], EMPTY()); delete list[i].lineStart; }
    }
    const c = itemCell(it);
    const n = list[i];
    if (!n) { toTray(c); continue; }
    writeCell(n, c);
    if (it.lineStart && i > 0) n.lineStart = true; else delete n.lineStart;
    if (isHead(n)) placed++;
    i++;
  }
  return { placed, dropped, untouched: Math.max(0, list.length - i) };
}
function distributeItems(items) {
  S.emit("beforeaction");
  const r = placeItems(items);
  S.history.commit();
  S.say(`${r.placed} הברות הוצבו` +
    (song.tray.length ? ` · ${song.tray.length} ממתינות במגש` : "") +
    (r.dropped ? ` · ${r.dropped} הברות שהמתינו קודם הוסרו מהמגש (Ctrl+Z להחזרה)` : "") +
    (r.untouched ? ` · ${r.untouched} תווים לא שונו` : ""));
}
const distributeText = text => { S.emit("beforefill"); return distributeItems(parseText(text)); };

// לבנה לכל פריט, אחרי סוף השיר (שורה חדשה = הפסקה)
function appendBricks(items) {
  let at = Math.max(0, ...song.notes.map(n => n.start + n.len));
  const gap = Math.max(1, Math.ceil(gapBeats() + 0.01));
  let pitch = song.notes.length ? sorted()[song.notes.length - 1].pitch : 62;
  let first = true;
  for (const it of items) {
    if (it.lineStart && at > 0) at = Math.ceil(at + gap - 1e-9);
    const n = S.notes.add({ start: at, len: 1, pitch });
    writeCell(n, itemCell(it));
    if (it.lineStart && !first) n.lineStart = true;
    first = false;
    at += n.len;
  }
}
// "צור לבנים מהמילים": על תווים קיימים, ומה שלא נשאר לו תו מקבל לבנה חדשה
function makeBricks(text) {
  S.emit("beforeaction");
  const items = parseText(text);
  if (!items.length) return false;
  S.emit("beforefill");
  if (!song.notes.length) { song.tray = []; appendBricks(items); }
  else {
    placeItems(items);
    if (song.tray.length) {
      const rest = song.tray.map(t => ({ kind: "syl", text: t.text, wordEnd: t.wordEnd }));
      song.tray = [];
      appendBricks(rest);
    }
  }
  S.history.commit();
  return true;
}
// distribute(words, lines): words = [{syllables:[מחרוזת]}] (מחרוזת '-' = מליזמה),
// lines = אופציונלי: אינדקסים של מילים שפותחות שורה חדשה.
function distribute(words, lines) {
  const starts = new Set([0, ...(Array.isArray(lines) ? lines.filter(Number.isInteger) : [])]);
  const items = [];
  (words || []).forEach((w, wi) => {
    const first = items.length;
    let lastSyl = null;
    for (const s of w.syllables || []) {
      if (!s) continue;
      if (/^[-–—]+$/.test(s)) { items.push({ kind: "mel" }); continue; }
      lastSyl = { kind: "syl", text: s, wordEnd: false };
      items.push(lastSyl);
    }
    if (lastSyl) lastSyl.wordEnd = true;
    if (starts.has(wi) && items[first]) items[first].lineStart = true;
  });
  distributeItems(items);
}
// מרכיב את הטקסט מהתווים בפורמט ש-parseText קורא בחזרה
function grabText() {
  return getLines().map(line => {
    let out = "", glue = false;
    for (const n of line) {
      if (n.lyric === "-") { if (glue) out += "-"; else out += (out ? " " : "") + "-"; continue; }
      if (!n.lyric) { out += (out ? " " : "") + "·"; glue = false; continue; }
      out += (glue ? "-" : out ? " " : "") + n.lyric;
      glue = n.wordEnd === false;
    }
    return out + (glue ? "-" : "");
  }).join("\n");
}

S.lyrics = {
  SYL_KEYS, registerSyllableKey: k => { if (!SYL_KEYS.includes(k)) SYL_KEYS.push(k); },
  isHead, getLines, lineOf, wordOf, orphanIds, isGapStart, gapBeats,
  cell, EMPTY, cellOf, readLine, writeCell, writeLine, toTray, fromTray, groupLen, trimLine, opSetSpan, opShift,
  clusters, splitSyllable, mergeSyllables, splitBrick, halveNote, deleteNote, applyTyped,
  parseText, distributeItems, distributeText, distribute, makeBricks, grabText,
};
})();
