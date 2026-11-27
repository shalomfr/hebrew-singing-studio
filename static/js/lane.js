/* שורת ההברות והמגש (כלי מתקדם): מליזמה בגרירה, הזזת הברות, פיצול ואיחוד. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song, view = S.view;
const L = S.lyrics;
const lane = $("lane"), bricksEl = $("bricks"), laneCursor = $("laneCursor"), trayEl = $("tray"), ghost = $("ghost");
// שני גוונים כהים לסירוגין: רואים היכן מתחילה מילה בלי צבעים צעקניים
const WORD_COLORS = ["#26262a", "#38383f"];
let dragging = false;

function renderLane() {
  if (!S.mode.advanced) { bricksEl.replaceChildren(); return; }
  const frag = document.createDocumentFragment(), bw = view.bw;
  let color = 0;
  L.getLines().forEach((line, li) => {
    if (li > 0) { const m = el("div", "linemark"); m.style.left = line[0].start * bw + "px"; frag.append(m); }
    let prevHead = null;     // ההברה שנגמרת ממש לפני התו הנוכחי
    for (let i = 0; i < line.length; i++) {
      const n = line[i];
      if (!L.isHead(n)) {
        const e = el("div", "brick empty" + (S.selection.has(n) ? " sel" : ""), n.lyric === "-" ? "—" : "?");
        e.style.left = n.start * bw + 1 + "px"; e.style.width = Math.max(8, n.len * bw - 2) + "px";
        e.title = "תו בלי הברה - לחץ כדי לכתוב, או גרור לכאן הברה מהמגש";
        e.dataset.id = n.id;
        frag.append(e); prevHead = null;
        continue;
      }
      let last = i;
      while (last + 1 < line.length && line[last + 1].lyric === "-") last++;
      const end = line[last].start + line[last].len;
      const e = el("div", "brick" + (S.selection.has(n) ? " sel" : ""));
      e.dataset.id = n.id;
      e.style.left = n.start * bw + 1 + "px";
      e.style.width = Math.max(10, (end - n.start) * bw - 2) + "px";
      e.style.setProperty("--wc", WORD_COLORS[color % WORD_COLORS.length]);
      const txt = el("div", "txt");
      L.clusters(n.lyric).forEach((ch, k) => {
        if (k) { const cut = el("span", "cut"); cut.dataset.cut = k; cut.title = "פיצול כאן"; txt.append(cut); }
        txt.append(document.createTextNode(ch));
      });
      const ph = el("div", "ph");
      const info = n.ph ? { phonemes: n.ph, warnings: [] } : S.phonemes.info(n);
      if (info) {
        const warns = info.warnings || [];
        if (warns.length) { const w = el("span", "warn", "⚠ "); w.title = warns.join("\n"); ph.append(w); }
        ph.append(document.createTextNode(String(info.phonemes)));
        e.title = `${n.lyric}  [${info.phonemes}]${warns.length ? "\n" + warns.join("\n") : ""}`;
      }
      if (!e.title) e.title = n.lyric;
      const edge = el("div", "edge"); edge.title = "גרור = מליזמה על כמה תווים";
      const we = el("button", "we", n.wordEnd === false ? "‿" : "␣");
      we.tabIndex = -1;
      we.title = n.wordEnd === false ? "המילה ממשיכה להברה הבאה (לחץ לסיים כאן)" : "כאן נגמרת המילה (לחץ לחבר להברה הבאה)";
      e.append(txt, ph, edge, we);
      frag.append(e);
      if (prevHead) {
        const s = el("div", "seam", "+");
        s.style.left = n.start * bw + "px"; s.title = "איחוד שתי ההברות";
        s.dataset.a = prevHead.id; s.dataset.b = n.id;
        frag.append(s);
      }
      prevHead = n;
      if (n.wordEnd !== false) color++;
      i = last;
    }
    color++;
  });
  bricksEl.replaceChildren(frag);
  fitBricks();
}
// לבנים צרות מוצגות בצמצום, ולבנים חופפות נערמות זו מעל זו כדי שאף אחת לא תוסתר
function fitBricks() {
  const items = [...bricksEl.querySelectorAll(".brick")]
    .map(e => ({ e, x: parseFloat(e.style.left), w: parseFloat(e.style.width), row: 0 }))
    .sort((a, b) => a.x - b.x);
  let group = [], rows = [], end = -Infinity;
  const flush = () => {
    if (rows.length > 1) for (const it of group) {
      const h = Math.floor(44 / rows.length);
      it.e.style.top = 3 + it.row * h + "px"; it.e.style.height = h - 1 + "px";
      it.e.classList.add("stacked");
      it.e.title = (it.e.title ? it.e.title + "\n" : "") + "תווים חופפים: השירה בקול אחד";
    }
    group = []; rows = [];
  };
  for (const it of items) {
    if (it.w < 52) it.e.classList.add("narrow");
    if (it.x >= end - 1) flush();
    let r = rows.findIndex(x => it.x >= x - 1);
    if (r < 0) r = rows.length;
    it.row = r; rows[r] = it.x + it.w; end = Math.max(end, it.x + it.w); group.push(it);
  }
  flush();
}
function renderTray() {
  const list = $("trayList"), tray = song.tray;
  list.replaceChildren(...tray.map((t, i) => {
    const c = el("div", "chip"); c.dataset.i = i; c.title = "גרור אל תו";
    const x = el("button", "", "✕"); x.title = "מחק מהמגש"; x.dataset.del = i;
    c.append(el("span", "", t.text), x);
    return c;
  }));
  $("btnTrayClear").hidden = !tray.length;
  const note = $("trayNote");
  note.hidden = !tray.length;
  $("trayNoteText").textContent = `יש ${tray.length} הברות שעוד אין להן תו: ${tray.slice(0, 8).map(t => t.text).join(" ")}`;
}
const render = () => { renderLane(); renderTray(); };
$("btnTrayClear").onclick = () => { S.emit("beforeaction"); song.tray = []; S.history.commit(); };
$("btnTrayBricks").onclick = () => {
  S.emit("beforeaction");
  const items = song.tray.map(t => t.text + (t.wordEnd === false ? "-" : "")).join(" ");
  song.tray = [];
  const keep = L.parseText(items);
  let at = Math.max(0, ...song.notes.map(n => n.start + n.len));
  for (const it of keep) {
    const n = S.notes.add({ start: at, len: 1, pitch: 62 });
    L.writeCell(n, L.cell(it.text, it.wordEnd));
    at += 1;
  }
  S.history.commit();
};

// ---------- גרירה בשורת ההברות ובמגש ----------
const overEl = (e, elem) => {
  const r = elem.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
};
function showGhost(e, text) {
  ghost.style.display = "block"; ghost.textContent = text;
  ghost.style.left = e.clientX + 12 + "px"; ghost.style.top = e.clientY + 8 + "px";
}
function endGhost() { ghost.style.display = "none"; trayEl.classList.remove("over"); dragging = false; }
function indexAtBeat(line, beat, margin) {
  let idx = 0;
  for (let i = 0; i < line.length; i++) if (beat >= line[i].start + line[i].len * (margin || 0)) idx = i;
  return idx;
}
function startDrag(d) {
  let moved = false;
  dragging = true;
  const x0 = d.x;
  S.drag.start({
    move(e) {
      if (!moved && Math.abs(e.clientX - x0) < 4 && d.type !== "tray") return;
      moved = true;
      if (d.type === "tray") { showGhost(e, song.tray[d.item].text); return; }
      // משחזרים את מצב תחילת הגרירה ומחילים מחדש, כך שהגרירה הפיכה תוך כדי תנועה
      song.tray = d.tray.slice();
      const cells = d.cells.map(c => Object.assign({}, c)), beat = view.beatAtClient(e.clientX);
      const overTray = d.type === "move" && overEl(e, trayEl);
      trayEl.classList.toggle("over", overTray);
      if (overTray) {
        const span = L.groupLen(cells, d.index);
        L.toTray(cells[d.index]);
        for (let k = 0; k < span; k++) cells[d.index + k] = L.EMPTY();
        showGhost(e, d.cells[d.index].lyric);
      } else {
        ghost.style.display = "none";
        if (d.type === "edge") L.opSetSpan(cells, d.index, indexAtBeat(d.line, beat, 0.3) - d.index + 1);
        else {
          const delta = indexAtBeat(d.line, beat) - indexAtBeat(d.line, d.beat);
          L.opShift(cells, d.index, Math.min(delta, d.line.length - 1 - d.index));
        }
      }
      L.writeLine(d.line, cells);
      S.grid.requestDraw(); render();
    },
    up(e) {
      endGhost();
      if (d.type === "tray") { if (moved) dropFromTray(e, d.item); return; }
      if (moved) S.history.commit();
      else if (d.type === "move") S.emit("brickclick", d.note);
    },
    lost() { endGhost(); if (moved && d.type !== "tray") S.history.commit(); else render(); },
    cancel() { endGhost(); S.history.revert(); },
  });
}
// preventDefault משאיר את המיקוד בתיבת טקסט, ואז Ctrl+Z ו-Delete היו פועלים עליה
function dropFocus() { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); }
lane.addEventListener("mousedown", e => {
  if (e.button !== 0) return;
  e.preventDefault();
  S.emit("beforeaction");
  dropFocus();
  const seam = e.target.closest(".seam");
  if (seam) { const a = S.notes.byId(+seam.dataset.a), b = S.notes.byId(+seam.dataset.b); if (a && b) L.mergeSyllables(a, b); return; }
  const brick = e.target.closest(".brick"); if (!brick) return;
  const n = S.notes.byId(+brick.dataset.id); if (!n) return;
  S.selection.set(n);
  if (e.target.classList.contains("cut")) { L.splitSyllable(n, +e.target.dataset.cut); return; }
  if (e.target.classList.contains("we")) { n.wordEnd = n.wordEnd === false; S.history.commit(); return; }
  if (!L.isHead(n)) { render(); S.emit("brickclick", n); return; }
  const info = L.lineOf(n);
  startDrag({
    type: e.target.classList.contains("edge") ? "edge" : "move",
    note: n, line: info.line, index: info.index,
    cells: L.readLine(info.line), tray: song.tray.slice(),
    x: e.clientX, beat: view.beatAtClient(e.clientX),
  });
  render();
});
$("trayList").addEventListener("mousedown", e => {
  if (e.button !== 0) return;
  e.preventDefault();
  S.emit("beforeaction");
  dropFocus();
  if (e.target.dataset.del !== undefined) { song.tray.splice(+e.target.dataset.del, 1); S.history.commit(); return; }
  const chip = e.target.closest(".chip"); if (!chip) return;
  startDrag({ type: "tray", item: +chip.dataset.i, x: e.clientX });
});
function dropFromTray(e, i) {
  if (!overEl(e, $("scroller")) && !overEl(e, $("laneWrap"))) return;
  const beat = view.beatAtClient(e.clientX);
  let target = null;
  if (overEl(e, $("scroller"))) { const p = view.pos(e), h = S.grid.hit(p.x, p.y); if (h) target = h.n; }
  if (!target) target = S.notes.sorted().find(n => beat >= n.start && beat < n.start + n.len) || null;
  if (!target) { S.say("יש לגרור את ההברה אל תו"); return; }
  const [item] = song.tray.splice(i, 1);
  const info = L.lineOf(target), cells = L.readLine(info.line), c = L.fromTray(item);
  if (L.isHead(target)) { const len = cells.length; cells.splice(info.index, 0, c); L.trimLine(cells, len, info.index + 1); }
  else cells[info.index] = c;
  L.writeLine(info.line, cells);
  S.selection.set(target);
  S.history.commit();
}

function cursor() {
  const pos = S.transport.position;
  laneCursor.style.display = pos != null ? "block" : "none";
  if (pos != null) laneCursor.style.left = view.xOf(pos) + "px";
}
for (const name of ["change", "zoom", "mode"]) S.on(name, render);
for (const name of ["select", "phonemes"]) S.on(name, () => { if (!dragging) renderLane(); });
S.on("dragmove", renderLane);
S.on("transport", cursor);
S.lane = { render, renderLane, renderTray };
})();
