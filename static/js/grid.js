/* משטח הלבנים: כל לבנה היא תו והברה יחד. ציור וירטואלי (רק החלק הנראה) ועבודה בעכבר. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song, view = S.view;
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const PLAIN_NAMES = ["דו", "דו♯", "רה", "רה♯", "מי", "פה", "פה♯", "סול", "סול♯", "לה", "לה♯", "סי"];
// תווים כגלולות כהות ורכות: שני גוונים לסירוגין, כדי לראות היכן מתחילה מילה
const WORD_COLORS = ["#27272c", "#37373e"];
const NIQQUD = /[\u0591-\u05c7]/;
const FONT = '"Assistant", "Segoe UI", sans-serif';
const isBlack = p => [1, 3, 6, 8, 10].includes(p % 12);

const canvas = $("grid"), keys = $("keys"), scroller = $("scroller"), content = $("content"), tools = $("brickTools");
const g = canvas.getContext("2d"), k = keys.getContext("2d");
const layers = [];      // {fn(ctx, info), order}
const mouseTools = [];  // {name, priority, down(ctx) -> handler|true|null}
let lastLen = 1, queued = false;

function size(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; cv.style.width = w + "px"; cv.style.height = h + "px"; }
  cv.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
}
function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  if (c.roundRect) c.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); else c.rect(x, y, w, h);
}
// צבע לכל מילה, ותווית לכל לבנה
function brickStyles() {
  const out = new Map();
  let color = 0;
  for (const line of S.lyrics.getLines()) {
    let sounding = false, last = null;
    for (const n of line) {
      if (S.lyrics.isHead(n)) {
        if (last && last.wordEnd !== false) color++;
        last = n; sounding = true;
        out.set(n.id, { color: WORD_COLORS[color % WORD_COLORS.length], label: n.lyric, over: !!n.ph });
      } else if (n.lyric === "-" && sounding) {
        out.set(n.id, { color: WORD_COLORS[color % WORD_COLORS.length], label: "ـــ", cont: true });
      } else {
        sounding = false;
        out.set(n.id, { color: null, label: n.lyric === "-" ? "—" : "?" });
      }
    }
    color++;
  }
  return out;
}
function drawBrick(c, n, st) {
  const x = view.xOf(n.start), w = Math.max(8, n.len * view.bw), y = view.yOf(n.pitch), h = view.rowH;
  const selected = S.selection.has(n);
  const pill = () => roundRect(c, x + 1, y + 1, w - 2, h - 2, 7);
  if (selected) {
    const grad = c.createLinearGradient(x, y, x + w, y);
    grad.addColorStop(0, "#ff8a3d"); grad.addColorStop(1, "#ff3d8b");
    c.fillStyle = grad;
  } else c.fillStyle = st.color || "#24121a";
  pill(); c.fill();
  // המשך הברה: אותה גלולה, כהה יותר
  if (st.cont && !selected) { c.fillStyle = "rgba(0,0,0,.35)"; pill(); c.fill(); }
  if (!st.color && !selected) {
    c.setLineDash([4, 3]); c.strokeStyle = "#ff3d8b"; roundRect(c, x + 1.5, y + 1.5, w - 3, h - 3, 7); c.stroke(); c.setLineDash([]);
  }
  if (selected && n === S.selection.primary && S.selection.ids.length > 1) {
    c.strokeStyle = "#fff"; c.lineWidth = 1.5; pill(); c.stroke(); c.lineWidth = 1;
  }
  // ידית שינוי האורך
  if (w > 18) { c.fillStyle = selected ? "rgba(255,255,255,.8)" : "rgba(255,255,255,.22)"; c.fillRect(x + w - 6, y + 7, 2, h - 14); }
  // ההברה: אות מנוקדת מעט גדולה יותר כדי שהניקוד ייקרא; מקטינים עד 14 ורק אז חותכים
  const room = w - (w > 40 ? 12 : 4);
  let font = NIQQUD.test(st.label) ? 18 : 15;
  c.textAlign = "center"; c.textBaseline = "alphabetic"; c.direction = "rtl";
  c.font = `700 ${font}px ${FONT}`;
  const tw = c.measureText(st.label).width;
  if (tw > room) { font = Math.max(14, Math.floor(font * room / tw)); c.font = `700 ${font}px ${FONT}`; }
  c.save(); c.beginPath(); c.rect(x + 1, y - 2, w - 2, h + 5); c.clip();
  c.fillStyle = selected ? "#fff" : st.color ? "#f7f4ef" : "#ff8ab8";
  // קו הבסיס מעט מעל התחתית, כדי שגם ניקוד שמתחת לאות יישאר בתוך הגלולה
  c.fillText(st.label, x + w / 2, y + h - 8);
  c.restore();
  if (st.over) { c.fillStyle = selected ? "#fff" : "#ff8a3d"; c.beginPath(); c.arc(x + 6, y + 7, 2.5, 0, 7); c.fill(); }
  c.direction = "ltr";
}

function draw() {
  queued = false;
  const w = scroller.clientWidth, h = scroller.clientHeight;
  if (!w || !h) return;     // המשטח מוסתר בשלב אחר
  size(canvas, w, h);
  const sx = scroller.scrollLeft, sy = scroller.scrollTop, W = view.width, c = g;
  c.clearRect(0, 0, w, h);
  c.save(); c.translate(-sx, -sy);
  const from = view.beatAt(sx), to = view.beatAt(sx + w), total = song.totalBeats();
  c.fillStyle = "#0b0b0d"; c.fillRect(sx, sy, w, h);
  for (let p = view.low; p <= view.high; p++) {
    const y = view.yOf(p);
    if (y + view.rowH < sy || y > sy + h) continue;
    c.fillStyle = isBlack(p) ? "#09090b" : "#0b0b0d"; c.fillRect(0, y, W, view.rowH);
    c.fillStyle = p % 12 === 11 ? "#2a2a30" : "#151518"; c.fillRect(0, y, W, 1);
  }
  // קווי רשת ותיבות
  const first = S.time.barAt(Math.max(0, from));
  const bars = [];
  for (let bar = first.bar; bar < song.bars; bar++) {
    const start = S.time.barToBeat(bar);
    if (start > to) break;
    bars.push({ bar, start, len: S.time.barLength(bar), sig: S.time.sigAtBar(bar) });
  }
  for (const b of bars) {
    const step = view.snap * view.bw >= 6 ? view.snap : 1;
    for (let i = 0; i * step < b.len - 1e-9; i++) {
      const at = i * step, unit = 4 / b.sig.den;
      c.fillStyle = i === 0 ? "#2c2c32" : Math.abs(at / unit - Math.round(at / unit)) < 1e-9 ? "#18181c" : "#111114";
      c.fillRect(Math.round(view.xOf(b.start + at)) + 0.5, sy, 1, h);
    }
  }
  c.fillStyle = "#4a484f"; c.fillRect(Math.round(view.xOf(total)), sy, 1, h);

  const styles = brickStyles();
  for (const n of song.notes) {
    if (n.start > to || n.start + n.len < from) continue;
    drawBrick(c, n, styles.get(n.id) || { color: null, label: "?" });
  }
  const info = { view, from, to, scrollX: sx, scrollY: sy, width: w, height: h };
  for (const l of layers) { c.save(); try { l.fn(c, info); } catch (e) { console.error(e); } c.restore(); }
  // סרגל דביק למעלה
  c.fillStyle = "#141417"; c.fillRect(sx, sy, w, view.RULER);
  c.font = `600 11px ${FONT}`; c.textBaseline = "middle"; c.textAlign = "left";
  for (const b of bars) {
    const x = view.xOf(b.start);
    c.fillStyle = "#4a484f"; c.fillRect(x, sy + 4, 1, view.RULER - 4);
    c.fillStyle = "#8b898f"; c.fillText(String(b.bar + 1), x + 4, sy + 12);
    for (let at = 4 / b.sig.den; at < b.len - 1e-9; at += 4 / b.sig.den) {
      c.fillStyle = "#34333a"; c.fillRect(view.xOf(b.start + at), sy + 14, 1, view.RULER - 14);
    }
  }
  // ראש ניגון / נקודת התחלה
  const T = S.transport || {}, playing = T.position != null;
  const px = view.xOf(playing ? T.position : T.startBeat || 0);
  c.fillStyle = playing ? "#f7f4ef" : "#ff8a3d";
  c.fillRect(px, sy, playing ? 1.5 : 1, h);
  c.beginPath(); c.moveTo(px - 6, sy); c.lineTo(px + 8, sy); c.lineTo(px + 1, sy + 9); c.fill();
  c.restore();
  drawKeys(h);
  placeTools();
}
function drawKeys(h) {
  size(keys, view.KEYW, h);
  const c = k, sy = scroller.scrollTop;
  c.fillStyle = "#101012"; c.fillRect(0, 0, view.KEYW, h);
  c.font = `600 11px ${FONT}`; c.textBaseline = "middle"; c.textAlign = "right";
  const adv = S.mode.advanced;
  for (let p = view.low; p <= view.high; p++) {
    const y = view.yOf(p) - sy, blk = isBlack(p);
    if (y + view.rowH < view.RULER || y > h) continue;
    c.fillStyle = blk ? "#101012" : "#1b1b1e"; c.fillRect(0, y, view.KEYW, view.rowH);
    c.fillStyle = "#0b0b0d"; c.fillRect(0, y + view.rowH - 1, view.KEYW, 1);
    if (p % 12 === 0 || !blk) {
      c.fillStyle = p % 12 === 0 ? "#f7f4ef" : blk ? "#5c5a60" : "#8b898f";
      c.fillText(adv ? NAMES[p % 12] + (Math.floor(p / 12) - 1) : PLAIN_NAMES[p % 12], view.KEYW - 6, y + view.rowH / 2);
    }
  }
  c.fillStyle = "#141417"; c.fillRect(0, 0, view.KEYW, view.RULER);
}
function requestDraw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(draw);
}
// שלושה כפתורים קטנים מעל הלבנה הנבחרת
function placeTools() {
  const n = S.selection.primary;
  if (!n || S.drag.busy() || S.selection.ids.length > 1 || S.transport.playing) { tools.style.display = "none"; return; }
  tools.style.display = "flex";
  const x = view.xOf(n.start), y = view.yOf(n.pitch);
  // נשאר בתוך החלק הנראה, כדי שלא ייחתך בקצה
  const sx = scroller.scrollLeft, right = Math.min(view.width, sx + scroller.clientWidth);
  const left = Math.max(0, x + view.bw * n.len < sx || x > right ? x : Math.max(sx, Math.min(right - tools.offsetWidth, x)));
  const above = y - tools.offsetHeight - 5;
  tools.style.left = left + "px";
  tools.style.top = (above >= scroller.scrollTop + view.RULER ? above : y + view.rowH + 3) + "px";
}

// ---------- עכבר ----------
function hit(x, y) {
  const notes = song.notes;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i], x0 = view.xOf(n.start), w = Math.max(8, n.len * view.bw), y0 = view.yOf(n.pitch);
    if (x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + view.rowH) return { n, edge: x > x0 + w - Math.min(10, w / 3) };
  }
  return null;
}
function moveDrag(mode, n, e, p, fresh) {
  const off = view.beatAt(p.x) - n.start, x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  S.drag.start({
    move(ev) {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      const q = view.pos(ev), snap = view.snap, total = song.totalBeats();
      if (mode === "resize") {
        n.len = Math.max(snap, view.snapBeat(view.beatAt(q.x) - n.start));
        n.len = Math.min(n.len, total - n.start);
        lastLen = n.len;
      } else {
        const start = Math.max(0, Math.min(total - n.len, view.snapBeat(view.beatAt(q.x) - off)));
        const pitch = view.pitchAt(q.y);
        if (pitch !== n.pitch) S.transport.ping(pitch);
        n.start = start; n.pitch = pitch;
      }
      requestDraw(); S.emit("dragmove", n);
    },
    up() {
      if (moved || fresh) S.history.commit();
      else { draw(); S.emit("brickclick", n); }     // לחיצה בלי גרירה = עריכת הלבנה
    },
    lost() { if (moved || fresh) S.history.commit(); else draw(); },
    cancel() { S.history.revert(); },
  });
}
// preventDefault משאיר את המיקוד בתיבת טקסט, ואז Ctrl+Z ו-Delete היו פועלים עליה
function dropFocus() { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); }

content.addEventListener("contextmenu", e => {
  if (e.target !== canvas && e.target !== content) return;
  e.preventDefault();
  const p = view.pos(e), h = hit(p.x, p.y);
  if (h) S.lyrics.deleteNote(h.n);
});
content.addEventListener("mousedown", e => {
  if (e.button !== 0 || (e.target !== canvas && e.target !== content)) return;
  const cr = canvas.getBoundingClientRect();
  if (e.clientX - cr.left > scroller.clientWidth || e.clientY - cr.top > scroller.clientHeight) return;
  e.preventDefault();
  const had = S.selection.primary;
  S.emit("beforeaction");
  dropFocus();
  const p = view.pos(e);
  if (p.y - scroller.scrollTop < view.RULER) {
    S.transport.seek(Math.max(0, Math.min(song.totalBeats(), view.snapBeat(view.beatAt(p.x)))));
    return;
  }
  const h = hit(p.x, p.y), ctx = { event: e, point: p, hit: h, view };
  for (const t of mouseTools) {
    const handler = t.down(ctx);
    if (handler) { if (typeof handler === "object") S.drag.start(handler); requestDraw(); return; }
  }
  if (h) {
    if (!S.selection.has(h.n) || S.selection.ids.length < 2) S.selection.set(h.n);
    else S.selection.set(S.selection.notes(), h.n);
    if (!h.edge) S.transport.ping(h.n.pitch);
    moveDrag(h.edge ? "resize" : "move", h.n, e, p, false);
  } else if (had) {
    S.selection.clear();
  } else {
    const len = lastLen, total = song.totalBeats();
    const start = Math.max(0, Math.min(total - len, view.snapBeat(view.beatAt(p.x) - view.snap / 2)));
    const n = S.notes.add({ start, len, pitch: view.pitchAt(p.y) });
    S.selection.set(n); S.transport.ping(n.pitch);
    moveDrag("move", n, e, p, true);
  }
  draw();
});
keys.addEventListener("mousedown", e => {
  const y = e.clientY - keys.getBoundingClientRect().top;
  if (y >= view.RULER) S.transport.ping(view.pitchAt(y + scroller.scrollTop));
});

scroller.addEventListener("scroll", () => {
  placeTools();
  $("lane").style.transform = `translateX(${-scroller.scrollLeft}px)`;
  requestDraw();
});
for (const name of ["change", "select", "layout", "zoom", "phonemes", "mode", "transport", "draw"]) S.on(name, requestDraw);
S.on("step", () => requestAnimationFrame(draw));
if (window.ResizeObserver) new ResizeObserver(() => { S.view.autoZoom(); requestDraw(); }).observe(scroller);

S.grid = {
  draw, requestDraw, hit,
  get lastLen() { return lastLen; }, set lastLen(v) { lastLen = v; },
  registerLayer(fn, order = 100) { layers.push({ fn, order }); layers.sort((a, b) => a.order - b.order); requestDraw(); },
  registerTool(tool) { mouseTools.push(tool); mouseTools.sort((a, b) => (b.priority || 0) - (a.priority || 0)); },
  noteName: p => PLAIN_NAMES[p % 12],
};
})();
