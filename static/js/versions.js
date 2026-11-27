/* גרסאות: כל שירה שנוצרה (רינדור, מיקס) עם האזנה, עריכה והורדה.
   נשמרות בדפדפן במפתח נפרד (shir-versions), בלי לגעת בשמירה האוטומטית; הקבצים עצמם בתיקיית out. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song;
const KEY = "shir-versions", MAX_ITEMS = 20, MAX_CHARS = 1500000;
const list = $("outs");

let records = [];      // מהחדשה לישנה: {file, label, title, desc, when, secs, meta, project}
try {
  const saved = JSON.parse(S.store.get(KEY) || "[]");
  records = (Array.isArray(saved) ? saved : []).filter(r => r && typeof r.file === "string" && r.meta);
} catch (e) { records = []; }
const nodes = new Map();      // רשומה -> {box, audio}

const url = file => `${S.api.base}/out/${encodeURIComponent(file)}`;
const clock = secs => { const t = Math.max(0, Math.round(secs || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
function persist() {
  let keep = records.slice(0, MAX_ITEMS);
  let text = JSON.stringify(keep);
  while (keep.length && (text.length > MAX_CHARS || !S.store.set(KEY, text))) {
    keep = keep.slice(0, -1);
    text = JSON.stringify(keep);
  }
}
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
const optionText = id => { const s = $(id), o = s && s.selectedOptions[0]; return o ? o.textContent.replace(/\s*\(.*\)\s*$/, "") : ""; };
// תיאור קצר בשפה פשוטה: מי שר, איזו הגייה ובאיזה קצב
const describe = () => [`קול ${optionText("dsSpeaker")}`, `הגייה ${optionText("havara")}`, `${Math.round(song.tempo)} פעימות בדקה`].join(", ");
function art(file) {
  let h = 0;
  for (const c of file) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `radial-gradient(circle at ${25 + h % 50}% 28%, hsl(${h} 90% 72%), hsl(${(h + 320) % 360} 55% 42%) 55%, hsl(${(h + 290) % 360} 45% 10%))`;
}

function build(rec) {
  const box = el("div", "out");
  const audio = el("audio");
  audio.preload = "none";
  audio.src = url(rec.file);
  S.transport.attachSync(audio, rec.meta);
  const cover = S.btn("", () => {
    if (audio.paused) audio.play().catch(() => S.say("אי אפשר לנגן: הקובץ לא נמצא בתיקיית out"));
    else audio.pause();
  }, "art");
  cover.style.background = art(rec.file);
  cover.setAttribute("aria-label", "לנגן את הגרסה");
  const time = el("i", "", clock(rec.secs));
  cover.append(time);
  audio.addEventListener("play", () => { box.classList.add("playing"); cover.setAttribute("aria-label", "לעצור"); });
  for (const name of ["pause", "ended"]) audio.addEventListener(name, () => { box.classList.remove("playing"); cover.setAttribute("aria-label", "לנגן את הגרסה"); });
  audio.addEventListener("loadedmetadata", () => { if (Number.isFinite(audio.duration)) time.textContent = clock(audio.duration); });
  audio.addEventListener("error", () => box.classList.add("missing"));

  const info = el("div", "info");
  const title = el("div", "ver-title");
  title.append(el("b", "", rec.title), el("span", "tag"));
  const desc = el("div", "hint", `${rec.label}: ${rec.desc}`);
  desc.title = desc.textContent;
  const actions = el("div", "ver-actions");
  const edit = S.btn("לערוך", () => restore(rec), "ver-edit", "חוזרים לתווים ולהגדרות של הגרסה הזאת");
  edit.disabled = !rec.project;
  const download = el("a", "download", "להוריד");
  download.href = audio.src; download.download = rec.file; download.title = rec.file;
  actions.append(edit, download);
  info.append(title, desc, actions);
  box.append(cover, info, audio);
  const node = { box, audio };
  nodes.set(rec, node);
  return node;
}
const day = iso => {
  const d = new Date(iso), today = new Date(), yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "היום";
  if (d.toDateString() === yesterday.toDateString()) return "אתמול";
  return d.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
};
// מסדרים מחדש בלי לבנות את הנגנים מחדש, כדי שהאזנה לא תיקטע
function render() {
  const kids = [];
  let last = "";
  records.forEach((rec, i) => {
    const name = day(rec.when);
    if (name !== last) { kids.push(el("h3", "date", name)); last = name; }
    const { box } = nodes.get(rec) || build(rec);
    box.querySelector(".tag").textContent = i === 0 ? "עדכני" : "";
    kids.push(box);
  });
  list.replaceChildren(...kids);
  $("verEmpty").hidden = !!records.length;
  S.emit("versions", records);
}

function add(label, file, meta) {
  const known = records.find(r => r.file === file);
  if (known) return (nodes.get(known) || build(known)).audio;
  const ends = song.notes.map(n => n.start + n.len);
  const secs = ends.length ? S.time.beatToSec(Math.max(...ends)) - S.time.beatToSec(meta.offsetBeats || 0) : 0;
  const rec = { file, label, title: songName(), desc: describe(), when: new Date().toISOString(), secs, meta, project: null };
  records.unshift(rec);
  for (const old of records.splice(MAX_ITEMS)) nodes.delete(old);
  const node = build(rec);
  render();
  // אחרי שהמאזינים ל-rendered רשמו את השירה בפרויקט
  setTimeout(() => {
    rec.project = S.project.serialize();
    node.box.querySelector(".ver-edit").disabled = false;
    persist();
  }, 0);
  return node.audio;
}
// השירה עודכנה אחרי שינוי בתווים: אותה גרסה, קובץ חדש
function rename(audio, file) {
  for (const [rec, node] of nodes) {
    if (node.audio !== audio) continue;
    rec.file = file;
    if (!rec.label.endsWith("(מעודכנת)")) rec.label += " (מעודכנת)";
    rec.project = S.project.serialize();
    const desc = node.box.querySelector(".hint");
    desc.textContent = `${rec.label}: ${rec.desc}`;
    const link = node.box.querySelector("a.download");
    link.href = url(file); link.download = file; link.title = file;
    persist();
    S.emit("versions", records);
    return;
  }
}
function restore(rec) {
  if (!rec.project || !S.exports.okToReplace()) return;
  try {
    S.exports.openProject(JSON.parse(JSON.stringify(rec.project)), "restore");
    if (S.shell) S.shell.view("notes");
    S.say("הגרסה נפתחה לעריכה (Ctrl+Z מחזיר)");
  } catch (e) {
    console.warn(e);
    S.say("פתיחת הגרסה נכשלה: " + e.message);
  }
}

S.on("ready", () => {
  render();
});

S.versions = { add, rename, list: () => records.slice() };
})();
