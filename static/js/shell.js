/* המעטפת: תפריט צד, פאנל יצירה, אזור העריכה (תווים / גרסאות), מסך מלא לעריכה והנגן התחתון. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song, view = S.view;
const WIDE_KEY = "shir-wide", TOOLS_KEY = "shir-tools";
const shell = $("shell"), stage = $("stage"), bulk = $("bulk");
const desktop = window.matchMedia("(min-width: 901px)");
const act = id => () => S.actions.run(id);

// ---------- סמלים ----------
const SVG = "http://www.w3.org/2000/svg";
function icon(name, cls) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}
const decorate = (id, name) => { const b = $(id); if (b) b.prepend(icon(name)); };
for (const [id, name] of [["btnAdd", "plus"], ["btnUndo", "undo"], ["btnRedo", "redo"], ["btnMetro", "metro"],
  ["btnStop", "stop"], ["btnHome", "start"], ["btnPrevPhrase", "prev"], ["btnNextPhrase", "next"], ["btnLoop", "loop"]]) decorate(id, name);
$("btnPlay").prepend(icon("play", "i-play"), icon("pause", "i-pause"));
$("btnPlay").setAttribute("aria-label", "לנגן");
$("btnStop").setAttribute("aria-label", "לעצור");
const studio = document.querySelector('details[data-menu="file"] > summary');
if (studio) { studio.prepend(icon("mix")); studio.dataset.help = "קבצים, תווים להדפסה, קריוקי וייצוא"; }

// ---------- מה מוצג באזור הגדול ----------
function setView(name) {
  stage.dataset.view = name;
  $("viewNotes").hidden = name !== "notes";
  $("viewVersions").hidden = name !== "versions";
  for (const b of document.querySelectorAll("[data-view][role=tab]")) {
    const on = b.dataset.view === name;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  }
  if (name === "versions") $("verDot").hidden = true;
  else requestAnimationFrame(() => { view.refresh(); S.emit("layout"); });
}
for (const b of document.querySelectorAll("[data-view][role=tab]")) b.onclick = () => setView(b.dataset.view);

// ---------- מסך מלא לעריכה ----------
const wide = () => shell.classList.contains("wide") && desktop.matches;
function closeCard() { shell.classList.remove("card-float"); }
function setWide(on) {
  shell.classList.toggle("wide", !!on);
  closeCard();
  if (on && document.activeElement && document.activeElement.closest(".compose, .nav")) document.activeElement.blur();
  S.store.set(WIDE_KEY, on ? "1" : "0");
  const b = $("btnWide");
  b.setAttribute("aria-pressed", String(!!on));
  b.querySelector("span").textContent = on ? "להחזיר את התפריט" : "מסך מלא לעריכה";
  requestAnimationFrame(() => { view.refresh(); S.emit("layout"); });
}
$("btnWide").onclick = () => setWide(!shell.classList.contains("wide"));
S.actions.register({ id: "view.wide", label: "מסך מלא לעריכה", keepEdit: true, run: () => setWide(!shell.classList.contains("wide")) });
// קיצורים לא פועלים בזמן הקלדה (registry), ובזמן נגינה F הוא קליד
S.shortcuts.register({ code: "KeyF", ctrl: false, shift: false, action: "view.wide", when: () => desktop.matches });

// ---------- כרטיס התו ----------
const cardHidden = () => wide() && !shell.classList.contains("card-float");
function openPron() {
  const n = S.selection.primary;
  if (!n) return;
  if (wide()) shell.classList.add("card-float");
  S.card.open(n);
  if (!desktop.matches) $("card").scrollIntoView({ block: "start" });
}
S.actions.register({ id: "brick.pron", label: "ניקוד והגייה", run: openPron });
$("cardClose").onclick = () => { S.card.flush(true); closeCard(); };
$("compose").addEventListener("keydown", e => { if (e.key === "Escape" && shell.classList.contains("card-float")) closeCard(); });
S.on("select", n => { if (!n) closeCard(); });
S.on("step", n => { if (n !== 2) closeCard(); $("composeBody").scrollTop = 0; });

// ---------- תפריט צד ----------
$("navHome").onclick = act("library.templates");
$("navLib").onclick = act("library.open");
$("navMake").onclick = () => { setView("notes"); if (S.steps.current === 4) S.steps.set(1); };
$("navVoices").onclick = () => S.steps.set(4);
$("navSave").onclick = act("project.save");
function syncNav() {
  const voices = S.steps.current === 4;
  $("navVoices").classList.toggle("on", voices);
  $("navMake").classList.toggle("on", !voices);
}
S.on("step", syncNav);

// ---------- כלי עריכה (שורה מעל התווים) ----------
let toolsOpen = S.store.get(TOOLS_KEY) !== "0";
function syncTools() {
  const shown = toolsOpen && S.mode.advanced;
  $("toolStrip").hidden = !shown;
  $("btnTools").classList.toggle("on", shown);
  $("btnTools").setAttribute("aria-pressed", String(shown));
}
$("btnTools").onclick = () => {
  const shown = toolsOpen && S.mode.advanced;
  toolsOpen = !shown;
  S.store.set(TOOLS_KEY, toolsOpen ? "1" : "0");
  if (toolsOpen) { if (!S.mode.advanced) S.mode.setAdvanced(true); setView("notes"); }
  syncTools();
};
S.on("mode", syncTools);

// ---------- פאנל המילים ----------
$("addRec").onclick = act("record.toggle");
$("addAudio").onclick = act("record.melodyFile");
$("addMidi").onclick = act("midi.import");
// ההקלטה משנה את הטקסט של כפתור ההקלטה בלשונית המנגינה; משקפים אותו כאן
const recSource = $("btnRec");
if (recSource) new MutationObserver(() => {
  const on = recSource.textContent.includes("סיים");
  $("addRec").classList.toggle("on", on);
  $("addRec").querySelector("span").textContent = on ? "לסיים" : "הקלטה";
}).observe(recSource, { childList: true });
$("wordsBig").onclick = () => {
  const on = $("wordsBox").classList.toggle("big");
  $("wordsBig").setAttribute("aria-pressed", String(on));
};
$("wordsDict").onclick = () => {
  const dict = document.querySelector("#nakdanPanel .nk-dict");
  if (!dict) { S.say("המילון עוד נטען"); return; }
  dict.open = !dict.open;
  if (dict.open) dict.scrollIntoView({ block: "nearest" });
};
$("wordsSave").onclick = act("library.open");
$("wordsClear").onclick = () => {
  if (!bulk.value.trim() || !confirm("לנקות את תיבת המילים? התווים עצמם לא ישתנו.")) return;
  bulk.value = "";
  bulk.dispatchEvent(new Event("input", { bubbles: true }));
  bulk.focus();
};
$("footClear").onclick = act("project.clear");

// סגנון קול: ארבעה לבחירה מהירה, והשאר בלשונית "קול"
const short = o => o.textContent.replace(/\s*\(.*\)\s*$/, "");
function renderChips() {
  const select = $("dsSpeaker"), options = [...select.options];
  const shown = options.slice(0, 4);
  if (!shown.some(o => o.value === select.value) && select.selectedOptions[0]) shown[3] = select.selectedOptions[0];
  const chips = shown.map(o => {
    const b = S.btn(short(o), () => {
      select.value = o.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, o.value === select.value ? "on" : "");
    b.setAttribute("aria-pressed", String(o.value === select.value));
    return b;
  });
  const more = S.btn("עוד קולות", () => S.steps.set(3), "more");
  $("voiceChips").replaceChildren(...chips, more);
  updateSong();
}
$("dsSpeaker").addEventListener("change", renderChips);

// ---------- נגן ----------
const clock = secs => { const t = Math.max(0, Math.round(secs || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
const lastBeat = () => Math.max(0, ...song.tracks.flatMap(t => t.notes.map(n => n.start + n.len)));
function songName() {
  const title = S.exports && S.exports.info().title;
  if (title) return title;
  let words = "", joined = false, count = 0;
  for (const n of S.notes.sorted()) {
    if (!S.lyrics.isHead(n) || n.lyric.startsWith("[")) continue;
    if (!joined && ++count > 3) break;
    words += (joined ? "" : " ") + n.lyric;
    joined = n.wordEnd === false;
  }
  return words.trim() || "שיר חדש";
}
function updateSong() {
  const voice = $("dsSpeaker").selectedOptions[0];
  $("songName").textContent = songName();
  $("songSub").textContent = voice ? "קול " + short(voice) : "";
}
function updateSeek() {
  const end = lastBeat(), T = S.transport;
  const at = Math.max(0, Math.min(end, T.position != null ? T.position : T.startBeat || 0));
  const now = S.time.beatToSec(at), all = S.time.beatToSec(end);
  $("timeNow").textContent = clock(now);
  $("timeAll").textContent = clock(all);
  $("seek").style.setProperty("--at", (end ? at / end * 100 : 0) + "%");
  $("seek").setAttribute("aria-valuemax", Math.round(all));
  $("seek").setAttribute("aria-valuenow", Math.round(now));
  $("seek").setAttribute("aria-valuetext", `${clock(now)} מתוך ${clock(all)}`);
}
const seekAt = e => {
  const r = $("seek").getBoundingClientRect();
  S.transport.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * lastBeat());
  updateSeek();
  S.grid.requestDraw();
};
$("seek").addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  e.preventDefault();
  seekAt(e);
  const move = ev => seekAt(ev);
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
});
$("seek").addEventListener("keydown", e => {
  const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (!dir) return;
  e.preventDefault(); e.stopPropagation();
  const at = S.transport.position != null ? S.transport.position : S.transport.startBeat;
  S.transport.seek(Math.max(0, Math.min(lastBeat(), at + dir * 4)));
  updateSeek();
});
$("volume").value = S.transport.volume == null ? 1 : S.transport.volume;
$("volume").oninput = e => S.transport.setVolume(+e.target.value);

let newest = "";
S.on("versions", records => {
  const rec = records[0], link = $("lastDownload");
  link.hidden = !rec;
  if (!rec) return;
  link.href = `${S.api.base}/out/${encodeURIComponent(rec.file)}`;
  link.download = rec.file;
  link.title = "להוריד: " + rec.label;
  // גרסה חדשה תוך כדי העבודה: נקודה על הלשונית, בלי לעזוב את התווים
  if (S.ready && newest !== rec.file && stage.dataset.view !== "versions") $("verDot").hidden = false;
  newest = rec.file;
});

for (const name of ["change", "load", "history"]) S.on(name, () => { updateSong(); updateSeek(); });
S.on("transport", updateSeek);
S.on("settings", renderChips);
S.on("commit", () => requestAnimationFrame(updateSong));
desktop.addEventListener("change", () => { closeCard(); view.refresh(); });
S.on("ready", () => {
  renderChips();
  setView("notes");
  setWide(S.store.get(WIDE_KEY) === "1");
  syncTools();
  syncNav();
  updateSeek();
});

S.shell = { view: setView, setWide, cardHidden, openPron, icon };
})();
