/* כלי עריכה בסגנון Cubase (מתקדם): כלים, בחירה מרובה, לוח העתקה, פעולות תווים,
   נעילת סולם, שורת עוצמה ועקומות, תפריט ימני וקיצורים שאפשר לשנות.
   שדות תו שהמודול מוסיף: muted (מושתק), gain (עוצמה ב-dB), curves {pitch, vib, dyn} - נקודות [x, y] עם x בין 0 ל-1. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song, L = S.lyrics, view = S.view;
const scroller = $("scroller"), content = $("content");
const EPS = 1e-6, MIN_LEN = 0.125;


const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const sorted = () => S.notes.sorted();
const endOf = n => n.start + n.len;
const selected = () => S.selection.notes();
// הנבחרים, ואם אין בחירה - כל השיר
const targets = () => { const s = selected(); return s.length ? s : song.notes.slice(); };
const scopeText = list => selected().length ? `${list.length} תווים נבחרים` : "כל השיר";
const snapUp = b => Math.ceil(b / view.snap - EPS) * view.snap;
const snapDown = b => Math.floor(b / view.snap + EPS) * view.snap;
const dropFocus = () => { const a = document.activeElement; if (a && a !== document.body) a.blur(); };

function finish(msg) {
  S.notes.fitBars();
  S.history.commit();
  if (msg) S.say(msg);
}

// ---------- סולם ----------
const SCALES = {
  major: ["מז'ור", [0, 2, 4, 5, 7, 9, 11]],
  minor: ["מינור טבעי", [0, 2, 3, 5, 7, 8, 10]],
  harmonic: ["מינור הרמוני", [0, 2, 3, 5, 7, 8, 11]],
  freygish: ["אהבה רבה (פריגיש)", [0, 1, 4, 5, 7, 8, 10]],
  misheberach: ["מי שברך", [0, 2, 3, 6, 7, 9, 10]],
  dorian: ["דורי", [0, 2, 3, 5, 7, 9, 10]],
  pentaMajor: ["פנטטוני מז'ורי", [0, 2, 4, 7, 9]],
  pentaMinor: ["פנטטוני מינורי", [0, 3, 5, 7, 10]],
};
const ROOTS = ["דו", "דו♯", "רה", "מי♭", "מי", "פה", "פה♯", "סול", "לה♭", "לה", "סי♭", "סי"];
const scale = { root: 2, type: "minor", lock: false, show: false };
const inScale = p => SCALES[scale.type][1].includes(((p - scale.root) % 12 + 12) % 12);
// הגובה הקרוב בסולם; dir קובע את הכיוון בתיקו (ובתזוזה)
function toScale(p, dir = -1) {
  for (let d = 0; d < 7; d++) {
    for (const q of [p + d * dir, p - d * dir]) if (q >= 0 && q <= 127 && inScale(q)) return q;
  }
  return p;
}
const locked = (p, dir) => scale.lock ? toScale(p, dir) : p;
function stepPitch(p, dir) {
  if (!scale.lock) return p + dir;
  for (let q = p + dir; q >= 0 && q <= 127; q += dir) if (inScale(q)) return q;
  return p;
}

// ---------- עקומות ----------
function valueAt(pts, x) {
  if (!pts || !pts.length) return 0;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (x <= x1) { const [x0, y0] = pts[i - 1]; return x1 - x0 < EPS ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  }
  return pts[pts.length - 1][1];
}
const round = v => Math.round(v * 1000) / 1000;
// חלק מעקומה, בין a ל-b, נפרס מחדש על 0..1
function slicePts(pts, a, b) {
  const out = [[0, round(valueAt(pts, a))]];
  for (const [x, y] of pts) if (x > a + EPS && x < b - EPS) out.push([round((x - a) / (b - a)), y]);
  out.push([1, round(valueAt(pts, b))]);
  return out;
}
function setCurve(n, name, pts) {
  const curves = Object.assign({}, n.curves);
  if (pts && pts.some(p => Math.abs(p[1]) > EPS)) curves[name] = pts; else delete curves[name];
  if (Object.keys(curves).length) n.curves = curves; else delete n.curves;
}
function sliceCurves(curves, a, b) {
  if (!curves) return undefined;
  const o = {};
  for (const [name, pts] of Object.entries(curves)) o[name] = slicePts(pts, a, b);
  return o;
}

// ---------- מחיקה ----------
// מוחק כמה תווים בלי לאבד הברות: ההברה עוברת לתו המשך ששרד, ואחרת למגש. בלי commit
function removeNotes(list, keepLyrics = true) {
  const gone = new Set(list);
  const lines = L.getLines();
  for (const n of list) S.emit("beforedelete", n);
  for (const line of lines) {
    line.forEach((n, i) => {
      if (!gone.has(n)) return;
      if (L.isHead(n)) {
        let heir = null;
        for (let k = i + 1; k < line.length && line[k].lyric === "-"; k++) if (!gone.has(line[k])) { heir = line[k]; break; }
        if (heir) L.writeCell(heir, L.cellOf(n));
        else if (keepLyrics) L.toTray(L.cellOf(n));
      }
      if (n.lineStart) { const next = line.slice(i + 1).find(x => !gone.has(x)); if (next) next.lineStart = true; }
    });
  }
  song.notes = song.notes.filter(n => !gone.has(n));
}
function deleteSelection() {
  const list = selected();
  if (!list.length) return;
  removeNotes(list);
  range = null;
  finish(`${list.length} תווים נמחקו (אפשר לבטל)`);
}

// ---------- לוח העתקה ----------
let clipboard = null;       // {items, span}
let range = null;           // {from, to} מכלי הטווח
let withWords = true;

function snapshotNotes(list) {
  const base = range ? Math.min(range.from, ...list.map(n => n.start)) : Math.min(...list.map(n => n.start));
  const end = range ? Math.max(range.to, ...list.map(endOf)) : Math.max(...list.map(endOf));
  return {
    items: S.notes.sorted(list).map(n => Object.assign(clone(S.notes.out(n)), { start: n.start - base })),
    base, span: end - base,
  };
}
function stripWords(o) {
  for (const k of L.SYL_KEYS) delete o[k];
  delete o.lineStart;
  o.lyric = "";
}
// מוסיף עותקים החל מ-at; מחזיר את התווים החדשים
function place(snap, at, words) {
  return snap.items.map(item => {
    const o = clone(item);
    o.start = round6(at + item.start);
    if (!words) stripWords(o);
    return S.notes.add(o);
  });
}
const round6 = v => Math.round(v * 1e6) / 1e6;
const occupied = (from, to) => song.notes.some(n => n.start < to - EPS && endOf(n) > from + EPS);

function copy() {
  const list = selected();
  if (!list.length) { S.say("אין תווים נבחרים להעתקה"); return false; }
  clipboard = snapshotNotes(list);
  S.say(`${list.length} תווים הועתקו`);
  return true;
}
function cut() {
  const list = selected();
  if (!copy()) return;
  removeNotes(list, false);
  range = null;
  finish(`${list.length} תווים נגזרו`);
}
// בלי מקום מפורש: בסמן ההתחלה; אם הסמן בתחילת השיר והמקום תפוס - בסוף השיר
function paste(at, words = withWords) {
  if (!clipboard) { S.say("אין מה להדביק — קודם מעתיקים"); return; }
  if (at === undefined) {
    at = S.transport.startBeat;
    if (at < EPS && occupied(0, clipboard.span)) at = snapUp(Math.max(0, ...song.notes.map(endOf)));
  }
  const overlap = occupied(at, at + clipboard.span);
  const added = place(clipboard, at, words);
  S.selection.set(added);
  range = null;
  finish(`${added.length} תווים הודבקו${words ? "" : " בלי מילים"}` + (overlap ? " · יש חפיפה: אפשר 'תקן חפיפות'" : ""));
  view.scrollToBeat(at);
}
// שכפול מיד אחרי הבחירה; מה שבא אחרי זז כדי לפנות מקום
function repeat(times, words = withWords) {
  const list = selected();
  if (!list.length) { S.say("אין תווים נבחרים לשכפול"); return; }
  times = Math.round(S.clampNum(times, 1, 64, 1));
  const snap = snapshotNotes(list), at = snap.base + snap.span, total = snap.span * times;
  if (occupied(at, at + total)) for (const n of song.notes) if (n.start >= at - EPS) n.start = round6(n.start + total);
  let added = [];
  for (let i = 0; i < times; i++) added = added.concat(place(snap, at + i * snap.span, words));
  S.selection.set(added);
  range = null;
  finish(`נוספו ${added.length} תווים`);
}

// ---------- פעולות על תווים ----------
function moveBy(list, dBeat, dPitch) {
  if (!list.length) return;
  dBeat = Math.max(dBeat, -Math.min(...list.map(n => n.start)));
  for (const n of list) {
    n.start = round6(n.start + dBeat);
    if (dPitch) n.pitch = Math.max(0, Math.min(127, n.pitch + dPitch));
  }
}
function nudge(dir) { const list = selected(); moveBy(list, dir * view.snap, 0); finish(); }
function nudgePitch(dir) {
  const list = selected();
  for (const n of list) n.pitch = Math.max(0, Math.min(127, stepPitch(n.pitch, dir)));
  if (S.selection.primary) S.transport.ping(S.selection.primary.pitch);
  finish();
}
function transpose(semi) {
  const list = targets();
  semi = Math.round(S.clampNum(semi, -48, 48, 0));
  if (!semi || !list.length) return;
  for (const n of list) n.pitch = locked(Math.max(0, Math.min(127, n.pitch + semi)), Math.sign(semi));
  finish(`${scopeText(list)}: הוזזו ${semi > 0 ? "+" : ""}${semi} חצאי טונים`);
}
function quantize(grid, lengths) {
  const list = targets();
  grid = +grid || view.snap;
  for (const n of list) {
    n.start = round6(Math.round(n.start / grid) * grid);
    if (lengths) n.len = round6(Math.max(grid, Math.round(n.len / grid) * grid));
  }
  finish(`${scopeText(list)}: יושרו לרשת`);
}
// כל תו נמשך עד תחילת הבא
function legato() {
  const list = targets(), all = sorted();
  for (const n of list) {
    const next = all.find(x => x.start > n.start + EPS);
    if (next) n.len = round6(next.start - n.start);
  }
  finish(`${scopeText(list)}: לגאטו`);
}
function fixedLength(len) {
  const list = targets();
  len = S.clampNum(len, MIN_LEN, 64, 1);
  for (const n of list) n.len = len;
  finish(`${scopeText(list)}: אורך אחיד`);
}
// שום תו לא נמחק: הקודם מתקצר, ואם שניהם מתחילים יחד השני נדחה
function fixOverlaps() {
  const list = sorted();
  let fixed = 0, prev = null;
  for (const n of list) {
    if (prev && endOf(prev) > n.start + EPS) {
      if (n.start - prev.start >= MIN_LEN - EPS) prev.len = round6(n.start - prev.start);
      else n.start = round6(endOf(prev));
      fixed++;
    }
    prev = n;
  }
  finish(fixed ? `תוקנו ${fixed} חפיפות` : "אין חפיפות");
}
function snapSongToScale() {
  const list = targets();
  let changed = 0;
  for (const n of list) { const p = toScale(n.pitch); if (p !== n.pitch) { n.pitch = p; changed++; } }
  finish(`${changed} תווים הוזזו לתוך הסולם`);
}
function toggleMute(list = selected()) {
  if (!list.length) { S.say("אין תווים נבחרים"); return; }
  const on = !list.every(n => n.muted);
  for (const n of list) if (on) n.muted = true; else delete n.muted;
  finish(on ? `${list.length} תווים הושתקו` : "ההשתקה בוטלה");
}
function splitAt(n, beat) {
  if (!n || beat - n.start < MIN_LEN - EPS || endOf(n) - beat < MIN_LEN - EPS) { S.say("אין מקום לחתוך כאן"); return false; }
  const f = (beat - n.start) / n.len;
  const second = { start: round6(beat), len: round6(endOf(n) - beat), pitch: n.pitch, lyric: n.lyric ? "-" : "" };
  for (const k of ["velocity", "gain", "muted"]) if (n[k] !== undefined) second[k] = n[k];
  if (n.curves) {
    second.curves = sliceCurves(n.curves, f, 1);
    n.curves = sliceCurves(n.curves, 0, f);
  }
  n.len = round6(beat - n.start);
  S.selection.set(S.notes.add(second));
  S.selection.set(n);
  finish();
  return true;
}
// מדביק את התו הבא לתו הזה
function glue(n) {
  const list = sorted(), next = list[list.indexOf(n) + 1];
  if (!n || !next) { S.say("אין תו שאפשר להדביק אליו"); return false; }
  const end = Math.max(endOf(n), endOf(next)), len = end - n.start;
  const names = new Set([...Object.keys(n.curves || {}), ...Object.keys(next.curves || {})]);
  const merged = {};
  for (const name of names) {
    const part = (t) => ((t.curves && t.curves[name]) || [[0, 0], [1, 0]]).map(([x, y]) => [round(Math.min(1, (t.start - n.start + x * t.len) / len)), y]);
    merged[name] = part(n).concat(part(next).filter(p => p[0] > (n.len / len) + EPS));
  }
  let said = "";
  if (L.isHead(next)) {
    if (!n.lyric) L.writeCell(n, L.cellOf(next));
    else { L.toTray(L.cellOf(next)); said = `ההברה «${next.lyric}» עברה למגש`; }
  }
  S.emit("beforedelete", next);
  song.notes = song.notes.filter(x => x !== next);
  n.len = round6(len);
  for (const [name, pts] of Object.entries(merged)) setCurve(n, name, pts);
  S.selection.set(n);
  finish(said);
  return true;
}
function selectAll() { range = null; S.selection.set(song.notes.slice()); S.say(`${song.notes.length} תווים נבחרו`); S.grid.requestDraw(); }

// ---------- כלים ----------
const TOOLS = [
  ["arrow", "חץ", "בחירה והזזה. גרירה על מקום ריק = מלבן בחירה · Shift/Ctrl = הוספה · Alt+גרירה = העתקה"],
  ["range", "טווח", "גרירה בוחרת קטע זמן שלם, להעתקה ולשכפול"],
  ["split", "חיתוך", "לחיצה על תו חותכת אותו במקום"],
  ["glue", "הדבקה", "לחיצה על תו מדביקה אליו את התו הבא"],
  ["erase", "מחק", "לחיצה או גרירה מוחקות תווים"],
  ["zoom", "זום", "גרירה מגדילה קטע · לחיצה מגדילה · Shift+לחיצה מקטינה"],
  ["mute", "השתקה", "לחיצה משתיקה תו או מבטלת השתקה"],
  ["draw", "עיפרון", "גרירה מציירת תו באורך רצוי"],
  ["line", "קו", "גרירה יוצרת שורת תווים לאורך קו"],
  ["trim", "קיצוץ", "לחיצה או גרירה מזיזות את ההתחלה או הסוף של תו"],
];
const TOOL_KEYS = { arrow: 1, range: 2, split: 3, glue: 4, erase: 5, zoom: 6, mute: 7, draw: 8, line: 9, trim: 0 };
let tool = "arrow", overlay = null;     // overlay: {type:"rect"|"line", x0,y0,x1,y1}
function setTool(name) {
  if (!TOOLS.some(t => t[0] === name)) return;
  tool = name;
  document.body.dataset.editTool = name;
  for (const b of document.querySelectorAll("[data-tool]")) {
    const on = b.dataset.tool === name;
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
  }
  if (name !== "range") range = null;
  S.grid.requestDraw();
}

// גרירה משותפת: מדווחת נקודה בקואורדינטות תוכן, וגוללת כשיוצאים מהמשטח
function dragging(e0, { move, end, cancel, autoScroll = true }) {
  let moved = false, at = view.pos(e0);
  return {
    move(e) {
      if (!moved && Math.hypot(e.clientX - e0.clientX, e.clientY - e0.clientY) < 4) return;
      moved = true;
      if (autoScroll) {
        const r = scroller.getBoundingClientRect();
        if (e.clientX > r.right - 12) scroller.scrollLeft += 18; else if (e.clientX < r.left + 12) scroller.scrollLeft -= 18;
        if (e.clientY > r.bottom - 12) scroller.scrollTop += 14; else if (e.clientY < r.top + view.RULER) scroller.scrollTop -= 14;
      }
      at = view.pos(e);
      move(at, e);
      S.grid.requestDraw();
    },
    up(e) { overlay = null; end(moved, at, e); S.grid.requestDraw(); },
    lost() { overlay = null; end(moved, at, null); S.grid.requestDraw(); },
    cancel() { overlay = null; if (cancel) cancel(); else S.history.revert(); S.grid.requestDraw(); },
  };
}
const notesInRect = (x0, y0, x1, y1) => song.notes.filter(n =>
  view.xOf(n.start) < Math.max(x0, x1) && view.xOf(endOf(n)) > Math.min(x0, x1) &&
  view.yOf(n.pitch) < Math.max(y0, y1) && view.yOf(n.pitch) + view.rowH > Math.min(y0, y1));

function newNote(beat, pitch, len) {
  const total = song.totalBeats();
  len = Math.min(len, total);
  return S.notes.add({ start: Math.max(0, Math.min(total - len, beat)), len, pitch: locked(pitch) });
}

function marquee(e, point, additive) {
  const had = selected(), primary = S.selection.primary;
  return dragging(e, {
    move(q) {
      overlay = { type: "rect", x0: point.x, y0: point.y, x1: q.x, y1: q.y };
      const inside = notesInRect(point.x, point.y, q.x, q.y);
      S.selection.set(additive ? [...new Set([...had, ...inside])] : inside);
    },
    end(moved) {
      range = null;
      if (moved || additive) return;
      // לחיצה בלי גרירה: כמו תמיד - מבטלת בחירה, ובלי בחירה יוצרת לבנה
      if (had.length) { S.selection.clear(); return; }
      const n = newNote(view.snapBeat(view.beatAt(point.x) - view.snap / 2), view.pitchAt(point.y), S.grid.lastLen);
      S.selection.set(n); S.transport.ping(n.pitch);
      S.history.commit();
    },
    cancel() { S.selection.set(had, primary); },
  });
}

// הזזה / שינוי אורך של קבוצה, והעתקה בגרירה עם Alt
function moveGroup(e, point, hit, alt) {
  const main = hit.n;
  let list = selected();
  const resize = hit.edge && !alt;
  let origin = list.map(n => ({ n, start: n.start, len: n.len, pitch: n.pitch }));
  let copied = false, lastPitch = main.pitch;
  const base = { start: main.start, len: main.len, pitch: main.pitch };
  const off = view.beatAt(point.x) - main.start;
  const handler = dragging(e, {
    move(q) {
      if (alt && !copied) {
        copied = true;
        let primary = null;
        const copies = origin.map(o => {
          const c = clone(S.notes.out(o.n));
          delete c.lineStart;
          const added = S.notes.add(c);
          if (o.n === main) primary = added;
          return { n: added, start: o.start, len: o.len, pitch: o.pitch };
        });
        origin = copies;
        S.selection.set(copies.map(c => c.n), primary);
        list = copies.map(c => c.n);
      }
      const total = song.totalBeats();
      if (resize) {
        const delta = view.snapBeat(view.beatAt(q.x)) - (base.start + base.len);
        for (const o of origin) o.n.len = Math.max(Math.min(view.snap, o.len), Math.min(total - o.start, o.len + delta));
        S.grid.lastLen = main.len;
      } else {
        const minStart = Math.min(...origin.map(o => o.start)), maxEnd = Math.max(...origin.map(o => o.start + o.len));
        let d = view.snapBeat(view.beatAt(q.x) - off) - base.start;
        d = Math.max(-minStart, Math.min(total - maxEnd, d));
        const dp = view.pitchAt(q.y) - base.pitch;
        for (const o of origin) {
          o.n.start = round6(o.start + d);
          o.n.pitch = dp ? locked(Math.max(0, Math.min(127, o.pitch + dp)), Math.sign(dp)) : o.pitch;
        }
        const now = base.pitch + dp;
        if (now !== lastPitch) { lastPitch = now; S.transport.ping(locked(now)); }
      }
      S.emit("dragmove", S.selection.primary || main);
    },
    end(moved) {
      if (moved) { S.history.commit(); return; }
      // לחיצה בלי גרירה על לבנה: בוחרים רק אותה ופותחים את הכרטיס
      S.selection.set(main);
      S.emit("brickclick", main);
    },
  });
  return handler;
}

function mouseDown({ event: e, point, hit }) {
  const mod = e.shiftKey || e.ctrlKey || e.metaKey;
  const beat = view.beatAt(point.x);
  if (tool === "arrow") {
    if (hit) {
      if (mod) { range = null; S.selection.toggle(hit.n); return true; }
      range = S.selection.has(hit.n) ? range : null;
      if (!S.selection.has(hit.n)) S.selection.set(hit.n);
      else S.selection.set(selected(), hit.n);
      if (!e.altKey && selected().length < 2 && !scale.lock) return null;    // ברירת המחדל של המשטח
      if (!hit.edge) S.transport.ping(hit.n.pitch);
      return moveGroup(e, point, hit, e.altKey);
    }
    if (!mod && !S.mode.advanced) {
      if (!scale.lock || S.selection.primary) return null;
    }
    return marquee(e, point, mod);
  }
  if (tool === "range") {
    const a = Math.max(0, view.snapBeat(beat));
    const pick = (from, to) => {
      range = { from, to };
      S.selection.set(song.notes.filter(n => n.start < to - EPS && endOf(n) > from + EPS));
    };
    S.selection.clear(); range = null;
    return dragging(e, {
      move(q) { const b = Math.max(0, view.snapBeat(view.beatAt(q.x))); pick(Math.min(a, b), Math.max(a, b)); },
      end(moved) { if (!moved) { const bar = S.time.barAt(a); pick(bar.start, bar.start + bar.len); } },
      cancel() { range = null; S.selection.clear(); },
    });
  }
  if (tool === "split") { if (hit) splitAt(hit.n, view.snapBeat(beat) > hit.n.start + EPS && view.snapBeat(beat) < endOf(hit.n) - EPS ? view.snapBeat(beat) : hit.n.start + hit.n.len / 2); return true; }
  if (tool === "glue") { if (hit) glue(hit.n); return true; }
  if (tool === "mute") { if (hit) toggleMute(S.selection.has(hit.n) ? selected() : [hit.n]); return true; }
  if (tool === "erase") {
    const doomed = new Set(hit ? [hit.n] : []);
    return dragging(e, {
      move(q) { const h = S.grid.hit(q.x, q.y); if (h) doomed.add(h.n); S.selection.set([...doomed]); },
      end() { if (doomed.size) { removeNotes([...doomed]); S.selection.clear(); finish(`${doomed.size} תווים נמחקו`); } },
      cancel() { S.selection.clear(); },
    });
  }
  if (tool === "draw") {
    let n = hit && hit.n;
    if (!n) {
      n = newNote(snapDown(beat), view.pitchAt(point.y), view.snap);
      S.transport.ping(n.pitch);
    }
    S.selection.set(n);
    const fresh = !hit;
    const handler = dragging(e, {
      move(q) {
        n.len = Math.max(view.snap, Math.min(song.totalBeats() - n.start, snapUp(view.beatAt(q.x)) - n.start));
        S.grid.lastLen = n.len;
        S.emit("dragmove", n);
      },
      end(moved) { if (moved || fresh) S.history.commit(); },
    });
    return handler;
  }
  if (tool === "line") {
    return dragging(e, {
      move(q) { overlay = { type: "line", x0: point.x, y0: point.y, x1: q.x, y1: q.y }; },
      end(moved, q) { if (moved) drawLine(point, q); },
      cancel() {},
    });
  }
  if (tool === "trim") {
    if (!hit) return true;
    const n = hit.n, start0 = n.start, end0 = endOf(n), fromStart = beat < n.start + n.len / 2;
    const apply = x => {
      const b = view.snapBeat(view.beatAt(x));
      if (fromStart) {
        n.start = Math.max(0, Math.min(end0 - MIN_LEN, b));
        n.len = round6(end0 - n.start);
      } else n.len = round6(Math.max(MIN_LEN, Math.min(song.totalBeats(), b) - start0));
    };
    S.selection.set(n);
    apply(point.x);
    S.grid.requestDraw();
    return dragging(e, { move(q) { apply(q.x); S.emit("dragmove", n); }, end() { S.history.commit(); } });
  }
  if (tool === "zoom") {
    const out = e.shiftKey || e.altKey;
    return dragging(e, {
      autoScroll: false,
      move(q) { overlay = { type: "rect", x0: point.x, y0: scroller.scrollTop + view.RULER, x1: q.x, y1: scroller.scrollTop + scroller.clientHeight }; },
      end(moved, q) {
        const a = view.beatAt(Math.min(point.x, q.x)), b = view.beatAt(Math.max(point.x, q.x));
        if (moved && b - a > 0.1) {
          view.setZoom(scroller.clientWidth / (b - a), true);
          scroller.scrollLeft = a * view.bw;
        } else {
          const at = view.beatAt(point.x), shift = point.x - scroller.scrollLeft;
          view.setZoom(view.bw * (out ? 1 / 1.5 : 1.5), true);
          scroller.scrollLeft = at * view.bw - shift;
        }
      },
      cancel() {},
    });
  }
  return null;
}
// שורת תווים לאורך קו; מקומות תפוסים מדולגים
function drawLine(a, b) {
  const [p, q] = a.x <= b.x ? [a, b] : [b, a];
  const len = Math.max(view.snap, Math.min(S.grid.lastLen, 1));
  const from = snapDown(view.beatAt(p.x)), to = Math.min(song.totalBeats(), view.beatAt(q.x));
  const added = [];
  const count = Math.max(1, Math.ceil((to - from) / len - 0.25));
  for (let i = 0; i < count; i++) {
    const start = round6(from + i * len);
    if (start + len > song.totalBeats() + EPS) break;
    if (occupied(start, start + len)) continue;
    const t = count > 1 ? i / (count - 1) : 0;
    added.push(S.notes.add({ start, len, pitch: locked(view.pitchAt(p.y + (q.y - p.y) * t)) }));
  }
  if (!added.length) { S.say("אין מקום פנוי לאורך הקו"); return; }
  S.selection.set(added);
  finish(`נוצרו ${added.length} תווים`);
}
S.grid.registerTool({ name: "edit", priority: 10, down: mouseDown });

// ---------- ציור על המשטח ----------
S.grid.registerLayer((ctx, info) => {
  if (!scale.show) return;
  const { scrollX, width } = info;
  for (let p = view.low; p <= view.high; p++) {
    const y = view.yOf(p), root = (((p - scale.root) % 12) + 12) % 12 === 0;
    if (inScale(p) && !root) continue;
    ctx.save();
    // לא מכסים את הלבנים עצמן
    ctx.beginPath();
    ctx.rect(scrollX, y, width, view.rowH);
    for (const n of song.notes) if (n.pitch === p) ctx.rect(view.xOf(n.start), y, n.len * view.bw, view.rowH);
    ctx.clip("evenodd");
    ctx.fillStyle = root ? "rgba(255,138,61,.16)" : "rgba(0,0,0,.45)";
    ctx.fillRect(scrollX, y, width, view.rowH);
    ctx.restore();
  }
}, 10);
S.grid.registerLayer(ctx => {
  for (const n of song.notes) {
    const x = view.xOf(n.start), w = Math.max(8, n.len * view.bw), y = view.yOf(n.pitch), h = view.rowH;
    if (n.muted) {
      ctx.fillStyle = "rgba(16,18,24,.68)"; ctx.fillRect(x + 1, y + 2, w - 2, h - 3);
      ctx.strokeStyle = "#8b898f"; ctx.beginPath(); ctx.moveTo(x + 3, y + h - 3); ctx.lineTo(x + w - 3, y + 5); ctx.stroke();
    }
    const bend = n.curves && n.curves.pitch;
    if (bend && S.mode.advanced) {
      ctx.strokeStyle = "#ffd0a8"; ctx.lineWidth = 1.5; ctx.beginPath();
      for (let i = 0; i <= 32; i++) {
        const px = x + w * i / 32, py = y + h / 2 - valueAt(bend, i / 32) * h;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.stroke(); ctx.lineWidth = 1;
    }
  }
}, 50);
S.grid.registerLayer((ctx, info) => {
  if (range) {
    ctx.fillStyle = "rgba(255,138,61,.14)";
    ctx.fillRect(view.xOf(range.from), info.scrollY, view.xOf(range.to - range.from), info.height);
  }
  if (!overlay) return;
  const { x0, y0, x1, y1 } = overlay;
  ctx.strokeStyle = "#ff8a3d"; ctx.setLineDash([5, 4]);
  if (overlay.type === "line") { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); }
  else {
    ctx.fillStyle = "rgba(255,138,61,.1)";
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  }
}, 200);

// ---------- שורת עוצמה ועקומות ----------
const PARAMS = {
  gain: { label: "עוצמה לכל תו (dB)", min: -24, max: 6, dflt: 0, unit: "dB" },
  velocity: { label: "מהירות הגייה לכל תו", min: 0.5, max: 2, dflt: 1, unit: "×" },
  pitch: { label: "עקומת גובה (חצאי טונים)", min: -3, max: 3, dflt: 0, curve: true },
  vib: { label: "ויברטו (עומק)", min: 0, max: 1.5, dflt: 0, curve: true },
  dyn: { label: "דינמיקה לאורך התו (dB)", min: -24, max: 6, dflt: 0, curve: true },
};
const LANE_H = 96, PAD = 6;
let param = "";
const laneRow = el("div", "adv"); laneRow.id = "ctrlRow";
const laneSide = el("div"); laneSide.id = "ctrlSide";
const laneBox = el("div"); laneBox.id = "ctrlBox";
const laneCv = el("canvas"); laneCv.id = "ctrlLane";
laneBox.append(laneCv);
const paramSel = el("select"); paramSel.id = "ctrlParam";
paramSel.setAttribute("aria-label", "שורת עוצמה ועקומות");
paramSel.add(new Option("＋ עקומות", ""));
for (const [k, p] of Object.entries(PARAMS)) paramSel.add(new Option(p.label, k));
paramSel.dataset.help = "שורת עריכה מתחת לתווים. גרירה מציירת · Shift = קו ישר · Alt = איפוס";
laneSide.append(paramSel);
laneRow.append(laneSide, laneBox);
$("editorWrap").append(laneRow);

const valY = (p, v) => PAD + (p.max - v) / (p.max - p.min) * (LANE_H - 2 * PAD);
const yVal = (p, y) => Math.max(p.min, Math.min(p.max, p.max - (y - PAD) / (LANE_H - 2 * PAD) * (p.max - p.min)));
const noteValue = (n, key) => { const v = +(n[key] === undefined ? (key === "velocity" ? S.clampNum($("dsVelocity").value, 0.5, 2, 1) : 0) : n[key]); return Number.isFinite(v) ? v : PARAMS[key].dflt; };
function drawLane() {
  laneBox.hidden = !param;
  laneRow.classList.toggle("open", !!param);
  const w = scroller.clientWidth;
  if (!param || !w || !S.mode.advanced) return;
  const p = PARAMS[param], dpr = window.devicePixelRatio || 1;
  laneCv.width = Math.round(w * dpr); laneCv.height = Math.round(LANE_H * dpr);
  laneCv.style.width = w + "px"; laneCv.style.height = LANE_H + "px";
  const c = laneCv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = "#101012"; c.fillRect(0, 0, w, LANE_H);
  const zero = valY(p, p.dflt);
  c.fillStyle = "#2e2e33"; c.fillRect(0, zero, w, 1);
  c.fillStyle = "#8b898f"; c.font = "10px Assistant, Segoe UI";
  c.fillText(String(p.max), 2, 10); c.fillText(String(p.min), 2, LANE_H - 2);
  c.save(); c.direction = "rtl"; c.textAlign = "right"; c.fillText(p.label, w - 6, 11); c.restore();
  const sx = scroller.scrollLeft;
  for (const n of sorted()) {
    const x = view.xOf(n.start) - sx, nw = Math.max(3, n.len * view.bw - 2);
    if (x > w || x + nw < 0) continue;
    const color = S.selection.has(n) ? "#ff8a3d" : "#ffb36b";
    if (p.curve) {
      c.fillStyle = "rgba(255,255,255,.05)"; c.fillRect(x, 0, nw, LANE_H);
      const pts = n.curves && n.curves[param];
      c.strokeStyle = color; c.lineWidth = 2; c.beginPath();
      const steps = Math.max(2, Math.min(64, Math.round(nw / 3)));
      for (let i = 0; i <= steps; i++) {
        const y = valY(p, valueAt(pts, i / steps));
        if (i) c.lineTo(x + nw * i / steps, y); else c.moveTo(x, y);
      }
      c.stroke(); c.lineWidth = 1;
    } else {
      const y = valY(p, noteValue(n, param));
      c.fillStyle = color;
      c.fillRect(x + 1, Math.min(y, zero), 5, Math.max(2, Math.abs(zero - y)));
      c.fillRect(x + 1, y - 2, nw, 3);
    }
  }
}
function setNoteValue(n, key, v) {
  v = Math.round(v * 100) / 100;
  if (key === "gain") { if (Math.abs(v) < 0.25) delete n.gain; else n.gain = v; }
  else n.velocity = v;
}
// כותב קטע ישר (x0,v0)-(x1,v1) בקואורדינטות פיקסלים של התוכן על כל התווים שבדרך
function paintCurve(a, b, erase) {
  const [p, q] = a.x <= b.x ? [a, b] : [b, a];
  const def = PARAMS[param];
  const ba = view.beatAt(p.x), bb = view.beatAt(q.x);
  const at = beat => erase ? def.dflt : bb - ba < EPS ? q.v : p.v + (q.v - p.v) * (beat - ba) / (bb - ba);
  for (const n of song.notes) {
    if (n.start > bb || endOf(n) < ba) continue;
    if (!def.curve) {
      if (erase) delete n[param]; else setNoteValue(n, param, at(Math.max(ba, n.start)));
      continue;
    }
    const x0 = Math.max(0, Math.min(1, (ba - n.start) / n.len)), x1 = Math.max(0, Math.min(1, (bb - n.start) / n.len));
    const old = (n.curves && n.curves[param]) || [[0, 0], [1, 0]];
    const step = 1 / 64, lo = Math.floor(x0 / step) * step, hi = Math.ceil(x1 / step) * step;
    const pts = old.filter(pt => pt[0] < lo - EPS || pt[0] > hi + EPS);
    const count = Math.max(1, Math.round((hi - lo) / step));
    const stride = Math.max(1, Math.ceil(count / 16));
    for (let i = 0; ; i = Math.min(count, i + stride)) {
      const x = Math.min(1, lo + i * step);
      pts.push([round(x), round(at(n.start + x * n.len))]);
      if (i >= count) break;
    }
    pts.sort((m, k) => m[0] - k[0]);
    setCurve(n, param, pts);
  }
}
laneCv.addEventListener("mousedown", e => {
  if (e.button !== 0 || !param) return;
  e.preventDefault();
  S.emit("beforeaction");
  dropFocus();
  const point = ev => {
    const r = laneCv.getBoundingClientRect();
    return { x: ev.clientX - r.left + scroller.scrollLeft, v: yVal(PARAMS[param], ev.clientY - r.top) };
  };
  const first = point(e), line = e.shiftKey;
  const before = song.notes.map(n => ({ n, gain: n.gain, velocity: n.velocity, curves: n.curves }));
  const restore = () => before.forEach(o => { for (const k of ["gain", "velocity", "curves"]) if (o[k] === undefined) delete o.n[k]; else o.n[k] = o[k]; });
  let last = first;
  const apply = (ev, from, to) => {
    paintCurve(from, to, ev.altKey);
    drawLane(); S.grid.requestDraw();
  };
  apply(e, first, first);
  S.drag.start({
    move(ev) {
      const now = point(ev);
      if (line) { restore(); apply(ev, first, now); } else apply(ev, last, now);
      last = now;
    },
    up() { S.history.commit(); },
    lost() { S.history.commit(); },
    cancel() { S.history.revert(); },
  });
});
function resetParam() {
  if (!param) return;
  for (const n of targets()) if (PARAMS[param].curve) setCurve(n, param, null); else delete n[param];
  finish("הערכים אופסו");
}
paramSel.onchange = () => { param = paramSel.value; S.store.set("shir-edit-lane", param); paramSel.blur(); resetBtn.hidden = !param; drawLane(); };
const resetBtn = S.btn("אפס", () => { S.emit("beforeaction"); resetParam(); }, "", "איפוס הערכים בתווים הנבחרים (ובלי בחירה - בכל השיר)");
resetBtn.id = "ctrlReset";
laneSide.append(resetBtn);
param = PARAMS[S.store.get("shir-edit-lane")] ? S.store.get("shir-edit-lane") : "";
paramSel.value = param; resetBtn.hidden = !param;
scroller.addEventListener("scroll", drawLane);
for (const name of ["change", "select", "layout", "zoom", "mode", "step"]) S.on(name, () => requestAnimationFrame(drawLane));
if (window.ResizeObserver) new ResizeObserver(() => drawLane()).observe(scroller);

// ---------- פעולות וקיצורים ----------
const hasSelection = () => selected().length > 0;
// [מזהה, שם, קיצור ברירת מחדל, ביצוע, צריך בחירה]
const key = (code, ctrl, shift) => ({ code, ctrl: !!ctrl, shift: !!shift, alt: false });
const field = (id, dflt) => { const f = $(id); return f ? f.value : dflt; };
const COMMANDS = [
  ["edit.selectAll", "בחר הכול", key("KeyA", 1), selectAll],
  ["edit.copy", "העתק", key("KeyC", 1), copy, true],
  ["edit.cut", "גזור", key("KeyX", 1), cut, true],
  ["edit.paste", "הדבק", key("KeyV", 1), () => paste()],
  ["edit.pasteNotes", "הדבק בלי מילים", key("KeyV", 1, 1), () => paste(undefined, false)],
  ["edit.duplicate", "שכפל", key("KeyD", 1), () => repeat(1), true],
  ["edit.repeat", "חזור כמה פעמים", key("KeyK", 1), () => repeat(field("edRepeatN", 2)), true],
  ["edit.left", "הזז אחורה", key("ArrowLeft"), () => nudge(-1), true],
  ["edit.right", "הזז קדימה", key("ArrowRight"), () => nudge(1), true],
  ["edit.up", "צליל למעלה", key("ArrowUp"), () => nudgePitch(1), true],
  ["edit.down", "צליל למטה", key("ArrowDown"), () => nudgePitch(-1), true],
  ["edit.octaveUp", "אוקטבה למעלה", key("ArrowUp", 0, 1), () => { moveBy(selected(), 0, 12); finish(); }, true],
  ["edit.octaveDown", "אוקטבה למטה", key("ArrowDown", 0, 1), () => { moveBy(selected(), 0, -12); finish(); }, true],
  ["edit.quantize", "יישור לרשת (קוונטיזציה)", key("KeyQ"), () => quantize(field("edQuantGrid", 0), !!$("edQuantLen") && $("edQuantLen").checked)],
  ["edit.legato", "לגאטו", null, legato],
  ["edit.fixedLength", "אורך אחיד", null, () => fixedLength(field("edFixedLen", 1))],
  ["edit.fixOverlaps", "תקן חפיפות", null, fixOverlaps],
  ["edit.transpose", "טרנספוזיציה", null, () => transpose(field("edTransposeN", 0))],
  ["edit.mute", "השתק / בטל השתקה", key("KeyM", 0, 1), () => toggleMute(), true],
  ["edit.glue", "הדבק לתו הבא", null, () => { if (S.selection.primary) glue(S.selection.primary); }, true],
  ["edit.shortcuts", "קיצורי מקלדת", null, () => openKeys()],
  ...TOOLS.map(([name, label]) => ["tool." + name, "כלי: " + label, key("Digit" + TOOL_KEYS[name]), () => setTool(name)]),
];
for (const [id, label, , run] of COMMANDS) S.actions.register({ id, label, run, keepEdit: false });

// מחיקה ושכפול הקיימים עובדים גם על כמה תווים
const oldDelete = S.actions.get("brick.delete"), oldDuplicate = S.actions.get("brick.duplicate");
S.actions.register(Object.assign({}, oldDelete, { run: () => selected().length > 1 ? deleteSelection() : oldDelete.run() }));
S.actions.register(Object.assign({}, oldDuplicate, { run: () => selected().length > 1 ? repeat(1, true) : oldDuplicate.run() }));

const KEYS_STORE = "shir-edit-keys";
let custom = {};
try { custom = JSON.parse(S.store.get(KEYS_STORE)) || {}; } catch (e) { custom = {}; }
const bindingOf = id => id in custom ? custom[id] : (COMMANDS.find(c => c[0] === id) || [])[2];
let unbind = [];
const dialogOpen = () => !!document.querySelector("dialog[open]");
const onControl = () => { const a = document.activeElement; return a && ["INPUT", "SELECT", "AUDIO"].includes(a.tagName); };
function bindKeys() {
  unbind.forEach(f => f()); unbind = [];
  for (const [id, , , , needsSelection] of COMMANDS) {
    const b = bindingOf(id);
    if (!b || !b.code) continue;
    const isTool = id.startsWith("tool.");
    unbind.push(S.shortcuts.register({
      code: b.code, ctrl: !!b.ctrl, shift: !!b.shift, alt: !!b.alt, action: id,
      // כלים, יישור והשתקה: רק במתקדם, כדי שמקש בטעות לא ישנה שיר של מתחיל
      when: () => !dialogOpen() && !onControl() && (!isTool || S.mode.advanced) &&
        (!["edit.quantize", "edit.mute"].includes(id) || S.mode.advanced) && (!needsSelection || hasSelection()),
    }));
  }
}
bindKeys();

const keyName = b => {
  if (!b || !b.code) return "—";
  const names = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Space: "רווח" };
  const main = names[b.code] || b.code.replace(/^(Key|Digit)/, "");
  return [b.ctrl && "Ctrl", b.alt && "Alt", b.shift && "Shift", main].filter(Boolean).join("+");
};
const keysDialog = el("dialog"); keysDialog.id = "editKeys";
document.body.append(keysDialog);
let capturing = null;
function renderKeys() {
  const rows = COMMANDS.filter(c => c[0] !== "edit.shortcuts").map(([id, label]) => {
    const row = el("div", "ek-row");
    row.dataset.id = id;
    row.append(el("span", "ek-label", label),
      el("kbd", "", capturing === id ? "הקישו עכשיו…" : keyName(bindingOf(id))),
      S.btn("שנה", () => { capturing = id; renderKeys(); }, "ek-set"),
      S.btn("בטל קיצור", () => { custom[id] = null; saveKeys(); }, "ek-clear"));
    return row;
  });
  const foot = el("div", "row");
  foot.append(S.btn("ברירות המחדל", () => { custom = {}; saveKeys(); }), S.btn("סגור", () => keysDialog.close(), "primary"));
  const list = el("div", "ek-list");
  list.append(...rows);
  keysDialog.replaceChildren(el("h2", "", "קיצורי מקלדת לעריכה"), el("div", "hint", "לוחצים 'שנה' ואז על צירוף המקשים הרצוי. Esc מבטל."), list, foot);
}
function saveKeys() {
  capturing = null;
  S.store.set(KEYS_STORE, JSON.stringify(custom));
  bindKeys(); renderKeys();
}
function openKeys() { capturing = null; renderKeys(); keysDialog.showModal(); }
// כשהחלון פתוח, מקשים לא מגיעים לעורך שמתחתיו
window.addEventListener("keydown", e => {
  if (!keysDialog.open) return;
  e.stopImmediatePropagation();
  if (!capturing) return;
  e.preventDefault();
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
  if (e.code === "Escape") { capturing = null; renderKeys(); return; }
  const b = { code: e.code, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
  // צירוף שכבר תפוס עובר לפעולה החדשה
  for (const [id] of COMMANDS) if (id !== capturing && keyName(bindingOf(id)) === keyName(b)) custom[id] = null;
  custom[capturing] = b;
  saveKeys();
}, true);

// ---------- לוח הכלים ----------
function buildPanel(body) {
  const button = (label, id, help, domId) => {
    const b = S.btn(label, () => { S.actions.run(id); b.blur(); });
    if (help) b.dataset.help = help;
    b.id = domId || "ed-" + id.replace(".", "-");
    return b;
  };
  const labeled = (text, node) => { const l = el("label", "", text); l.append(node); return l; };
  const num = (id, value, min, max, step) => {
    const i = el("input"); i.type = "number"; i.id = id; i.value = value; i.min = min; i.max = max; i.step = step;
    return i;
  };
  const select = (id, options) => { const s = el("select"); s.id = id; for (const [v, t] of options) s.add(new Option(t, v)); return s; };
  const check = (id, text, on, change) => {
    const i = el("input"); i.type = "checkbox"; i.id = id; i.checked = on;
    i.onchange = () => { change(i.checked); i.blur(); };
    const l = el("label"); l.append(i, document.createTextNode(text));
    return l;
  };
  const row = el("div", "row ed-tools");
  row.setAttribute("role", "toolbar"); row.setAttribute("aria-label", "כלי עריכה");
  for (const [name, label, help] of TOOLS) {
    const b = S.btn(label, () => { setTool(name); b.blur(); });
    b.dataset.tool = name; b.dataset.help = `${help} (מקש ${TOOL_KEYS[name]})`;
    row.append(b);
  }
  const menu = (title, id, ...kids) => {
    const d = el("details", "ed-menu"); d.id = id;
    const items = el("div", "ed-items");
    items.append(...kids);
    d.append(el("summary", "", title), items);
    return d;
  };
  const line = (...kids) => { const r = el("div", "row"); r.append(...kids); return r; };
  const clip = menu("העתקה", "edClip",
    line(button("בחר הכול", "edit.selectAll"), button("העתק", "edit.copy"), button("גזור", "edit.cut")),
    line(button("הדבק", "edit.paste", "מדביק בסמן הירוק (לחיצה על הסרגל קובעת אותו)"), button("שכפל", "edit.duplicate"),
      button("מחק", "brick.delete", "מוחק את התווים הנבחרים", "edDelete")),
    line(button("חזור", "edit.repeat"), num("edRepeatN", 2, 1, 64, 1), el("span", "hint", "פעמים")),
    line(check("edWithWords", "להעתיק עם המילים", withWords, on => { withWords = on; })));
  const tools = menu("פעולות", "edOps",
    line(button("יישור לרשת", "edit.quantize"),
      select("edQuantGrid", [["0", "לפי הרשת"], ["1", "רבע"], ["0.5", "שמינית"], ["0.25", "שש-עשרית"], [String(1 / 3), "שלישון שמיניות"], [String(1 / 6), "שלישון 1/16"]]),
      check("edQuantLen", "גם אורך", false, () => {})),
    line(button("טרנספוזיציה", "edit.transpose"), num("edTransposeN", 2, -48, 48, 1), el("span", "hint", "חצאי טונים"),
      button("אוקטבה ▲", "edit.octaveUp"), button("אוקטבה ▼", "edit.octaveDown")),
    line(button("אורך אחיד", "edit.fixedLength"), num("edFixedLen", 1, 0.125, 16, 0.125), el("span", "hint", "רבעים")),
    line(button("לגאטו", "edit.legato", "כל תו נמשך עד הבא"), button("תקן חפיפות", "edit.fixOverlaps"), button("השתק / בטל", "edit.mute"), button("הדבק לתו הבא", "edit.glue")));
  const rootSel = select("edRoot", ROOTS.map((r, i) => [String(i), r]));
  const typeSel = select("edScale", Object.entries(SCALES).map(([k, v]) => [k, v[0]]));
  rootSel.onchange = () => { scale.root = +rootSel.value; scaleChanged(); rootSel.blur(); };
  typeSel.onchange = () => { scale.type = typeSel.value; scaleChanged(); typeSel.blur(); };
  const toScaleBtn = S.btn("העבר תווים לסולם", () => { S.emit("beforeaction"); snapSongToScale(); toScaleBtn.blur(); });
  toScaleBtn.id = "edToScale";
  const scaleMenu = menu("סולם", "edScaleMenu",
    line(labeled("טוניקה", rootSel), labeled("סוג", typeSel)),
    line(check("edScaleShow", "הדגש את הסולם", scale.show, on => { scale.show = on; scaleChanged(); }),
      check("edScaleLock", "נעל לסולם", scale.lock, on => { scale.lock = on; if (on) scale.show = true; scaleChanged(); })),
    line(toScaleBtn));
  row.append(clip, tools, scaleMenu, button("קיצורים", "edit.shortcuts"));
  body.append(row);
}
S.panels.register({ id: "edit", slot: "tools", level: "advanced", order: 10, render: buildPanel });
function syncScale() {
  if (!$("edRoot")) return;
  $("edRoot").value = String(scale.root); $("edScale").value = scale.type;
  $("edScaleShow").checked = scale.show; $("edScaleLock").checked = scale.lock;
  S.grid.requestDraw();
}
function scaleChanged() { syncScale(); S.project.persist && S.ready && S.project.persist(); }
S.project.registerSection("edit", {
  history: false,
  save: () => scale.lock || scale.show || scale.root !== 2 || scale.type !== "minor" ? Object.assign({}, scale) : undefined,
  load(d) {
    if (!d) return;
    scale.root = Number.isInteger(d.root) && d.root >= 0 && d.root < 12 ? d.root : 2;
    scale.type = SCALES[d.type] ? d.type : "minor";
    scale.lock = !!d.lock; scale.show = !!d.show;
    syncScale();
  },
  reset() { Object.assign(scale, { root: 2, type: "minor", lock: false, show: false }); syncScale(); },
});
syncScale();
document.addEventListener("mousedown", e => {
  for (const m of document.querySelectorAll("details.ed-menu[open]")) if (!m.contains(e.target)) m.open = false;
});
setTool("arrow");
S.on("mode", on => { if (!on) setTool("arrow"); });
S.on("beforeload", () => { range = null; overlay = null; });
// שורת העזרה במתקדם (נרשם אחרי lego.js ולכן גובר עליו)
function editHelp() {
  if (!S.mode.advanced || S.transport.playing) return;
  const count = selected().length;
  if (count > 1) S.help.set(`${count} תווים נבחרו: גוררים או מזיזים בחצים · Ctrl+C / Ctrl+V / Ctrl+D · Delete מוחק · לחיצה ימנית לתפריט`);
  else if (!count && song.notes.length) S.help.set("לחיצה על תו מתקנת מילה · גרירה על מקום ריק בוחרת כמה · לחיצה ימנית פותחת תפריט");
}
for (const name of ["step", "select", "change", "mode", "ready"]) S.on(name, editHelp);

// לבנה חדשה בנעילת סולם נכנסת לסולם
const oldAdd = S.actions.get("brick.add");
S.actions.register(Object.assign({}, oldAdd, { run() {
  oldAdd.run();
  const n = S.selection.primary;
  if (n && scale.lock && !inScale(n.pitch)) { n.pitch = toScale(n.pitch); S.history.commit(); }
} }));

// ---------- תפריט לחיצה ימנית (במתקדם; במצב הרגיל לחיצה ימנית מוחקת כמו קודם) ----------
const ctxMenu = el("div"); ctxMenu.id = "editCtx"; ctxMenu.hidden = true; ctxMenu.setAttribute("role", "menu");
document.body.append(ctxMenu);
const closeCtx = () => { ctxMenu.hidden = true; };
function openCtx(e, hit, beat) {
  const item = (label, run, off) => {
    const b = S.btn(label, () => { closeCtx(); S.emit("beforeaction"); run(); });
    b.disabled = !!off;
    b.setAttribute("role", "menuitem");
    return b;
  };
  const none = !selected().length, at = Math.max(0, view.snapBeat(beat));
  const kids = [];
  if (hit) kids.push(
    item("✎ מילה והגייה", () => S.card.open(hit.n)),
    item("חתוך כאן", () => splitAt(hit.n, at > hit.n.start + EPS && at < endOf(hit.n) - EPS ? at : hit.n.start + hit.n.len / 2)),
    item("הדבק לתו הבא", () => glue(hit.n)),
    el("hr"));
  kids.push(
    item("גזור", cut, none), item("העתק", copy, none),
    item("הדבק כאן", () => paste(at), !clipboard), item("הדבק כאן בלי מילים", () => paste(at, false), !clipboard),
    item("שכפל", () => repeat(1), none), item("מחק", () => selected().length > 1 ? deleteSelection() : L.deleteNote(selected()[0]), none),
    el("hr"),
    item("השתק / בטל השתקה", () => toggleMute(), none),
    item("אוקטבה למעלה", () => { moveBy(selected(), 0, 12); finish(); }, none),
    item("אוקטבה למטה", () => { moveBy(selected(), 0, -12); finish(); }, none),
    item("יישור לרשת", () => S.actions.run("edit.quantize")),
    item("בחר הכול", selectAll, !song.notes.length));
  ctxMenu.replaceChildren(...kids);
  ctxMenu.hidden = false;
  ctxMenu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - ctxMenu.offsetWidth - 4)) + "px";
  ctxMenu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - ctxMenu.offsetHeight - 4)) + "px";
}
scroller.addEventListener("contextmenu", e => {
  if (e.target !== $("grid") && e.target !== content) return;
  if (!S.mode.advanced) return;
  e.preventDefault(); e.stopPropagation();
  if (S.drag.busy()) return;
  S.emit("beforeaction");
  dropFocus();
  const p = view.pos(e), h = S.grid.hit(p.x, p.y);
  if (h) { if (!S.selection.has(h.n)) S.selection.set(h.n); else S.selection.set(selected(), h.n); }
  openCtx(e, h, view.beatAt(p.x));
}, true);
document.addEventListener("mousedown", e => { if (!ctxMenu.contains(e.target)) closeCtx(); }, true);
window.addEventListener("keydown", e => { if (!ctxMenu.hidden && e.key === "Escape") { e.stopImmediatePropagation(); closeCtx(); } }, true);
window.addEventListener("blur", closeCtx);
scroller.addEventListener("scroll", closeCtx);

S.edit = {
  setTool, get tool() { return tool; }, get range() { return range; }, get clipboard() { return clipboard; }, scale,
  selectAll, copy, cut, paste, repeat, deleteSelection, removeNotes, quantize, transpose, legato, fixedLength, fixOverlaps,
  toggleMute, splitAt, glue, toScale, valueAt,
};
})();
