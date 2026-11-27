/* תצוגה: זום (כולל זום אוטומטי), גלילה והמרות בין פיקסלים לזמן/גובה. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, song = S.song;
const RULER = 24, KEYW = 46;
const MIN_ZOOM = 24, MAX_ZOOM = 400, MIN_BRICK_PX = 46;
const AUTO_KEY = "shir-autozoom";
const view = S.view = {
  RULER, KEYW, MIN_ZOOM, MAX_ZOOM,
  rowH: 25, bw: 80, low: 52, high: 79, snap: 0.5,
  auto: S.store.get(AUTO_KEY) !== "0",
  get height() { return RULER + (this.high - this.low + 1) * this.rowH; },
  get width() { return Math.ceil(song.totalBeats() * this.bw); },
  xOf: beat => beat * view.bw,
  beatAt: x => x / view.bw,
  yOf: p => RULER + (view.high - p) * view.rowH,
  pitchAt: y => Math.max(view.low, Math.min(view.high, view.high - Math.floor((y - RULER) / view.rowH))),
  snapBeat: b => Math.round(b / view.snap) * view.snap,
  // נקודה בקואורדינטות התוכן (כולל גלילה)
  pos(e) { const r = $("content").getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; },
  beatAtClient: x => (x - $("content").getBoundingClientRect().left) / view.bw,
  setZoom(z, manual) {
    z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
    if (manual) view.setAuto(false);
    $("zoom").value = Math.round(z);
    if (z === view.bw) return;
    const sc = $("scroller"), center = (sc.scrollLeft + sc.clientWidth / 2) / view.bw;
    view.bw = z;
    view.layout();
    if (manual) sc.scrollLeft = Math.max(0, center * z - sc.clientWidth / 2);
    S.emit("zoom", z);
  },
  setAuto(on) {
    view.auto = !!on;
    S.store.set(AUTO_KEY, on ? "1" : "0");
    const box = $("autoZoom");
    if (box) box.checked = view.auto;
    if (on) view.autoZoom();
  },
  // הלבנה הקצרה ביותר נשארת קריאה, ושיר קצר ממלא את המסך
  autoZoom() {
    const w = $("scroller").clientWidth;
    if (!view.auto || !w || S.drag.busy()) return;
    const notes = song.notes;
    if (!notes.length) { view.setZoom(80); return; }
    const end = Math.max(...notes.map(n => n.start + n.len));
    const shortest = Math.max(0.125, Math.min(...notes.map(n => n.len)));
    const fit = Math.min(140, (w - 12) / Math.max(4, end + 1));
    view.setZoom(Math.floor(Math.max(fit, MIN_BRICK_PX / shortest)));
  },
  // טווח הגבהים וגודל התוכן
  layout() {
    const pitches = song.notes.map(n => n.pitch);
    view.low = Math.max(0, Math.min(52, ...pitches.map(p => p - 2)));
    view.high = Math.min(127, Math.max(79, ...pitches.map(p => p + 2)));
    const content = $("content");
    content.style.width = view.width + "px";
    content.style.height = view.height + "px";
    $("lane").style.width = view.width + "px";
    S.emit("layout");
  },
  scrollToBeat(beat, margin = 60) {
    const sc = $("scroller"), x = beat * view.bw;
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - margin) sc.scrollLeft = Math.max(0, x - 80);
  },
  scrollToNote(n) {
    if (!n) return;
    view.scrollToBeat(n.start);
    const sc = $("scroller"), y = view.yOf(n.pitch);
    if (y < sc.scrollTop + RULER || y > sc.scrollTop + sc.clientHeight - view.rowH) sc.scrollTop = Math.max(0, y - sc.clientHeight / 2);
  },
  // גלילה אנכית אל מרכז התווים
  centerPitch() {
    const sc = $("scroller"), p = song.notes.map(n => n.pitch).sort((a, b) => a - b);
    const mid = p.length ? (p[0] + p[p.length - 1]) / 2 : 65;
    sc.scrollTop = Math.max(0, view.yOf(mid) + view.rowH / 2 - sc.clientHeight / 2);
  },
};
let centerPending = true;
S.on("load", () => { centerPending = true; });
function refresh() {
  view.layout();
  view.autoZoom();
  if (centerPending && $("scroller").clientHeight) { centerPending = false; view.centerPitch(); S.emit("layout"); }
}
view.refresh = refresh;
S.on("change", refresh);
S.on("step", refresh);
S.on("mode", refresh);
window.addEventListener("resize", refresh);
})();
