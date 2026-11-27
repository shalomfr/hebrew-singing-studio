/* כרטיס הלבנה: אותיות וניקוד, הצעות ניקוד, פיצול ואיחוד הברות, איך זה נשמע ותיקון הגייה. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el, song = S.song;
const L = S.lyrics;
const card = $("card"), inp = $("lyricInput");
const strip = s => String(s).replace(/[֑-ׇֽֿׁׂׅׄ]/g, "");

let editing = null, editOrig = "", shown = null;
let kb = null, letters = null;

const dirty = () => !!editing && inp.value.trim() !== editOrig;
const current = () => S.selection.primary;

// ---------- עריכת הטקסט של הלבנה ----------
function openBox(n) {
  if (editing && editing !== n) closeBox(true);
  if (!n || !song.notes.includes(n)) return;
  S.selection.set(n);
  if (S.steps.current !== 2) S.steps.set(2);
  begin(n);
  show();
  inp.focus({ preventScroll: true }); inp.select();
  if (kb) kb.sync();
  S.view.scrollToNote(n);
  S.grid.requestDraw();
  S.emit("noteedit", { id: n.id, inputElement: inp, anchorRect: inp.getBoundingClientRect() });
}
function begin(n) { editing = n; editOrig = n.lyric; inp.value = n.lyric; }
// שומר את מה שהוקלד; מחזיר כמה תווים תפס הטקסט
function closeBox(save) {
  if (!editing) return 1;
  const n = editing, value = inp.value, orig = editOrig;
  editing = null;
  if (document.activeElement === inp) inp.blur();
  let used = 1;
  if (save && value.trim() !== orig && song.notes.includes(n)) { used = L.applyTyped(n, value); S.history.commit(); }
  else if (song.notes.includes(n) && n === shown) inp.value = n.lyric;
  S.emit("noteclose", { id: n.id });
  return used;
}
function stepBox(dir) {
  const cur = editing || current();
  if (!cur) return;
  const i = S.notes.sorted().indexOf(cur);
  const used = editing ? closeBox(true) : 1;
  const next = S.notes.sorted()[i + (dir > 0 ? used : -1)];
  if (next) openBox(next);
}
inp.addEventListener("focus", () => {
  const n = current();
  if (n && editing !== n) begin(n);
});
inp.addEventListener("keydown", e => {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  const insideBracket = inp.value.trim().startsWith("[") && !inp.value.includes("]");
  if (e.key === "Enter" || e.key === "Tab" || (e.code === "Space" && !insideBracket)) {
    e.preventDefault(); stepBox(e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") { e.preventDefault(); closeBox(false); }
  else if (e.key === "Delete" && (mod || inp.value === "")) { e.preventDefault(); L.deleteNote(editing || current()); }
  else if (mod && (e.code === "KeyZ" || e.code === "KeyY") && inp.value === editOrig) {
    e.preventDefault(); closeBox(false);
    if (e.code === "KeyY" || e.shiftKey) S.history.redo(); else S.history.undo();
  }
});
// איבוד מיקוד שומר, אלא אם המיקוד עבר למקלדת או לכפתור בתוך הכרטיס
inp.addEventListener("blur", () => setTimeout(() => {
  if (!editing || document.activeElement === inp) return;
  const a = document.activeElement;
  if (a && a.closest && a.closest("[data-keep-note-edit]")) return;
  closeBox(true);
}, 0));
inp.addEventListener("input", () => schedulePronunciation());

// במסך מלא הכרטיס מוסתר: הוא נפתח רק בכפתור "ניקוד והגייה"
S.on("brickclick", n => { if (!S.shell || !S.shell.cardHidden()) openBox(n); });
S.on("step", n => { if (n === 2) show(); });
S.on("beforeaction", () => closeBox(true));
S.on("beforeundo", () => closeBox(true));
S.on("beforeload", () => { closeBox(false); });
S.on("beforedelete", n => { if (editing === n) closeBox(false); });
S.on("select", () => {
  if (editing && editing !== current()) closeBox(true);
  show();
});
S.on("change", () => {
  if (editing && !song.notes.includes(editing)) editing = null;
  // שינוי מבחוץ (למשל ניקוד) מעדכן את התיבה
  if (editing && editing.lyric !== editOrig) begin(editing);
  show();
});
S.on("settings", () => { syncHavara(); if (kb) kb.refresh(); schedulePronunciation(); });

// ---------- חלקי הכרטיס ----------
function section(id, title) {
  const d = el("details", "card-sec");
  d.id = id; d.open = S.store.get("shir-card-" + id) !== "0";
  d.addEventListener("toggle", () => S.store.set("shir-card-" + id, d.open ? "1" : "0"));
  const body = el("div", "card-sec-body");
  d.append(el("summary", "", title), body);
  return body;
}
const head = el("div", "card-head");
const title = el("b", "card-title");
head.append(
  S.btn("→", () => stepBox(-1), "", "התו הקודם"),
  title,
  S.btn("←", () => stepBox(1), "", "התו הבא"),
  el("span", "grow"),
  S.btn("לפצל", () => S.actions.run("brick.split"), "", "פיצול התו לשניים"),
  S.btn("להכפיל", () => S.actions.run("brick.duplicate"), "", "שכפול התו"),
  S.btn("למחוק", () => S.actions.run("brick.delete"), "danger", "מחיקת התו"),
);
head.children[0].id = "cardPrev"; head.children[2].id = "cardNext";
const inputRow = el("div", "card-input");
const hearSyl = S.btn("ההברה", () => { closeBox(true); const n = current(); if (n) S.sing.preview(groupOf(n)); }, "", "השמעת ההברה בקול הנבחר");
const hearWord = S.btn("המילה", () => { closeBox(true); const n = current(); if (n) S.sing.preview(L.wordOf(n)); }, "", "השמעת המילה בקול הנבחר");
hearSyl.id = "hearSyl"; hearWord.id = "hearWord";
inputRow.append(inp, hearSyl, hearWord);
// הברה והתווים שממשיכים אותה
function groupOf(n) {
  const info = L.lineOf(n), out = [n];
  if (!info) return out;
  for (let i = info.index + 1; i < info.line.length && info.line[i].lyric === "-"; i++) out.push(info.line[i]);
  return out;
}

const kbHost = section("cardKeys", "מקלדת אותיות וניקוד");
kbHost.classList.add("card-kb");
kbHost.dataset.keepNoteEdit = "";
const sylBody = section("cardSyl", "הברות");
const sndBody = section("cardSound", "איך זה נשמע");
const altBody = section("cardAlt", "ניקוד אחר למילה");

const havaraRow = el("label", "card-havara");
const havara = el("select"); havara.id = "cardHavara";
havaraRow.append(document.createTextNode("סוג הברה לכל השיר "), havara);
function syncHavara() {
  const main = $("havara");
  if (!havara.options.length) for (const o of main.options) havara.add(new Option(o.textContent, o.value));
  havara.value = main.value;
}
havara.onchange = () => {
  $("havara").value = havara.value;
  $("havara").dispatchEvent(new Event("change", { bubbles: true }));
};

const body = el("div", "card-body");
body.id = "cardBody";
// קפיצה מהירה לחלקי הכרטיס: פותחת את החלק וגוללת אליו
const jumps = el("div", "card-jumps");
jumps.id = "cardJumps";
for (const [target, text, tip] of [[kbHost, "ניקוד ואותיות", "מקלדת אותיות וסימני ניקוד"], [sylBody, "הברות", "פיצול ואיחוד הברות"],
  [sndBody, "איך נשמע", "איך ההברה נשמעת, ותיקון ההגייה"], [altBody, "ניקוד אחר", "הצעות הנקדן למילה ושמירה במילון"]]) {
  const b = S.btn(text, () => {
    const d = target.parentNode;
    d.open = true;
    // גוללים בתוך הכרטיס; בלי גלילה פנימית (מסך צר) גוללים את הדף
    if (card.scrollHeight > card.clientHeight + 2) card.scrollTop += d.getBoundingClientRect().top - jumps.getBoundingClientRect().bottom - 4;
    else d.scrollIntoView({ block: "start" });
  }, "", tip);
  b.dataset.help = tip;
  jumps.append(b);
}
body.append(head, inputRow, jumps, kbHost.parentNode, sylBody.parentNode, sndBody.parentNode, altBody.parentNode, havaraRow);
const empty = el("div", "card-empty", "לחצו על תו כדי לתקן את ההברה שלו: אותיות, ניקוד, פיצול ואיך היא נשמעת.");
card.dataset.keepNoteEdit = "";
card.replaceChildren(empty, body);

function buildKeyboards() {
  if (letters) return;
  letters = S.keyboard.create({
    target: () => inp,
    onNext: () => stepBox(1),
    onEnter: () => stepBox(1),
    isWordEnd: () => { const n = editing || current(); return !n || n.wordEnd !== false; },
  });
  kbHost.append(letters.root);
  if (window.ShiraNakdan && window.ShiraNakdan.bindInput) {
    kb = window.ShiraNakdan.bindInput(inp, { final: () => { const n = editing || current(); return !!n && n.wordEnd === true; } }, false);
    kb.root.classList.add("card-niqqud");
    kbHost.append(kb.root);
  }
}

function show() {
  const n = current();
  card.classList.toggle("has-note", !!n);
  body.hidden = !n;
  empty.hidden = !!n;
  if (!n) { shown = null; return; }
  buildKeyboards();
  syncHavara();
  const changed = shown !== n;
  shown = n;
  if (editing !== n && document.activeElement !== inp) inp.value = n.lyric;
  else if (changed && editing !== n) begin(n);
  title.textContent = `צליל ${S.grid.noteName(n.pitch)}`;
  if (kb) kb.sync();
  if (changed) altBody.dataset.word = "";
  renderSyllables(n);
  renderAlternativesShell(n);
  schedulePronunciation();
}

// ---------- הברות: פיצול ואיחוד ----------
function renderSyllables(n) {
  const word = L.wordOf(n), heads = word.filter(L.isHead);
  const row = el("div", "syl-row");
  heads.forEach((h, i) => {
    if (i) row.append(S.btn("+", () => { closeBox(true); L.mergeSyllables(heads[i - 1], h); S.selection.set(heads[i - 1]); }, "syl-merge", "איחוד שתי ההברות"));
    const chip = el("span", "syl-chip" + (h === n ? " on" : ""));
    chip.dataset.id = h.id;
    L.clusters(h.lyric).forEach((c, k) => {
      if (k) chip.append(S.btn("✂", () => { closeBox(true); S.selection.set(h); L.splitBrick(h, k); }, "syl-cut", "פיצול כאן"));
      chip.append(S.btn(c, () => openBox(h), "syl-letter"));
    });
    row.append(chip);
  });
  if (!heads.length) row.append(el("span", "hint", n.lyric === "-" ? "תו שממשיך את ההברה שלפניו" : "אין עדיין הברה — כתבו למעלה"));
  const actions = el("div", "row");
  if (n.lyric) actions.append(S.btn("עוד צליל לאותה הברה", () => S.actions.run("brick.extend"), "", "ההברה תושר על שני צלילים"));
  if (L.isHead(n)) {
    const t = S.btn(n.wordEnd === false ? "‿ המילה ממשיכה" : "␣ כאן נגמרת המילה", () => {
      closeBox(true); n.wordEnd = n.wordEnd === false; S.history.commit();
    }, "", "לחיצה מחליפה בין סוף מילה להמשך");
    t.id = "cardWordEnd";
    actions.append(t);
  }
  sylBody.replaceChildren(row, el("div", "hint", "✂ בין אותיות מפצל להברות · + בין הברות מאחד"), actions);
}

// ---------- איך זה נשמע ותיקון הגייה ----------
let pronTimer = 0, pronSeq = 0;
function schedulePronunciation() { clearTimeout(pronTimer); pronTimer = setTimeout(renderPronunciation, 150); }
const VOWEL_CHOICES = ["a", "eh", "iy", "oh", "uw", "ey", "ay", "oy", ""];
const SWAPS = { b: "v", v: "b", k: "hx", hx: "k", p: "f", f: "p", t: "s", s: "t", sh: "s", dx: "rx", rx: "dx" };
const isVowel = p => S.phonemes.vowels.has(p);
// מחליף (או מוסיף / מסיר) את התנועה של ההברה
function withVowel(list, vowel) {
  const out = list.slice(), at = out.findIndex(isVowel);
  if (at >= 0) { if (vowel) out[at] = vowel; else out.splice(at, 1); }
  else if (vowel) out.splice(Math.min(1, out.length), 0, vowel);
  return out;
}
function setOverride(n, phon, all) {
  closeBox(true);
  const targets = all ? song.notes.filter(x => L.isHead(x) && x.lyric === n.lyric) : [n];
  for (const t of targets) { if (phon) t.ph = phon; else delete t.ph; }
  S.history.commit();
}
async function renderPronunciation() {
  const n = current();
  if (!n || card.offsetParent === null) return;
  const seq = ++pronSeq;
  const textOf = h => (h === n ? inp.value.trim() : h.lyric);
  const word = L.wordOf(n).filter(h => L.isHead(h) || h === n);
  const heads = word.filter(h => { const t = textOf(h); return t && t !== "-"; });
  if (!heads.length) { sndBody.replaceChildren(el("div", "hint", "אין עדיין הברה להשמיע")); return; }
  let items;
  try { items = await S.phonemes.lookup(heads.map(textOf), heads.map(h => h.wordEnd === true)); }
  catch (e) { if (seq === pronSeq) sndBody.replaceChildren(el("div", "hint", e.message)); return; }
  if (seq !== pronSeq || current() !== n) return;
  const lists = heads.map((h, i) => (h.ph || (items[i] && items[i].phonemes) || "").split(/\s+/).filter(Boolean));
  const line = el("div", "sound-word");
  line.dir = "rtl";
  heads.forEach((h, i) => {
    if (i) line.append(document.createTextNode("־"));
    line.append(el("span", (h === n ? "on" : "") + (h.ph ? " over" : ""), S.phonemes.plain(lists[i])));
  });
  const kids = [line];
  const at = heads.indexOf(n);
  if (at >= 0) {
    const warnings = !n.ph && items[at] ? items[at].warnings : [];
    if (warnings.length) kids.push(el("div", "warnbox", warnings.join(" · ")));
    const now = lists[at], auto = (items[at].phonemes || "").split(/\s+/).filter(Boolean);
    const allBox = el("input"); allBox.type = "checkbox"; allBox.id = "pronAll";
    const choose = phon => setOverride(n, phon.join(" ") === auto.join(" ") ? "" : phon.join(" "), allBox.checked);
    const pick = el("div", "row pron-choices");
    const seen = new Set();
    for (const v of VOWEL_CHOICES) {
      const next = withVowel(now, v);
      const label = v ? S.phonemes.plain(next) : S.phonemes.plain(next) + " (בלי תנועה)";
      if (!next.length || seen.has(label)) continue;
      seen.add(label);
      const b = S.btn(label, () => choose(next), "pron-choice" + (next.join(" ") === now.join(" ") ? " on" : ""));
      b.dataset.ph = next.join(" ");
      pick.append(b);
    }
    now.forEach((p, i) => {
      if (!SWAPS[p]) return;
      const next = now.slice(); next[i] = SWAPS[p];
      const label = p === "dx" || p === "rx" ? (p === "dx" ? "ר׳ גרונית" : "ר׳ מתגלגלת") : "↔ " + S.phonemes.plain(next);
      const b = S.btn(label, () => choose(next), "pron-choice", "החלפת עיצור");
      b.dataset.ph = next.join(" ");
      pick.append(b);
    });
    kids.push(el("div", "hint", "לא נשמע נכון? בחרו איך ההברה תישמע:"), pick);
    const row = el("div", "row");
    const allLabel = el("label");
    allLabel.append(allBox, document.createTextNode("בכל ההברות הזהות בשיר"));
    row.append(allLabel);
    const reset = S.btn("אוטומטי", () => setOverride(n, "", allBox.checked), "", "ביטול התיקון");
    reset.id = "pronAuto"; reset.disabled = !n.ph;
    row.append(reset);
    if (/[ָׇ]/.test(inp.value)) {
      const katan = inp.value.includes("ׇ");
      const b = S.btn(katan ? "קמץ רגיל (a)" : "קמץ קטן (o)", () => {
        closeBox(true);
        n.lyric = katan ? n.lyric.replace(/ׇ/g, "ָ") : n.lyric.replace(/ָ/g, "ׇ");
        delete n.ph;
        S.history.commit();
      }, "", "משנה את הניקוד");
      b.id = "pronQamats";
      row.append(b);
    }
    kids.push(row);
    // קלט פונמות ישיר: למתקדמים
    const raw = el("div", "row adv");
    const field = el("input"); field.type = "text"; field.dir = "ltr"; field.value = n.ph || ""; field.placeholder = auto.join(" ");
    field.id = "pronRaw"; field.setAttribute("aria-label", "פונמות");
    raw.append(el("span", "hint", "פונמות:"), field, S.btn("החל", () => setOverride(n, field.value.replace(/[\[\]]/g, "").trim(), allBox.checked)));
    kids.push(raw);
  }
  sndBody.replaceChildren(...kids);
}

// ---------- הצעות ניקוד אחרות ומילון ----------
function wordInfo(n) {
  const heads = L.wordOf(n).filter(L.isHead);
  const voc = heads.map(h => h.lyric).join("").replace(/[-–]/g, "");
  return { heads, voc, plain: strip(voc) };
}
function renderAlternativesShell(n) {
  const { heads, voc, plain } = wordInfo(n);
  const key = heads.map(h => h.lyric).join("|");
  if (altBody.dataset.word === key && altBody.childElementCount) return;
  altBody.dataset.word = key;
  const options = el("div", "row alt-options");
  const suggest = S.btn("הצע ניקוד אחר", () => loadOptions(n, options), "", "הצעות הנקדן למילה");
  suggest.id = "altSuggest";
  const save = S.btn("שמור במילון שלי", async () => {
    closeBox(true);
    const w = wordInfo(n);
    try {
      await S.api.post("/api/dictionary", { word: w.plain, vocalized: w.voc });
      S.say(`'${w.voc}' נשמר במילון`);
      if (window.ShiraNakdan.reloadDictionary) window.ShiraNakdan.reloadDictionary();
    } catch (e) { S.say("שגיאת מילון: " + e.message); }
  }, "", "הניקוד של המילה יוצע כך גם בשירים הבאים");
  save.id = "altSave";
  const usable = /[א-ת]/.test(plain) && !voc.startsWith("[");
  suggest.disabled = !usable;
  save.disabled = !usable || voc === plain;
  const row = el("div", "row");
  row.append(suggest, save);
  altBody.replaceChildren(el("div", "alt-word", voc || "—"), row, options);
}
async function loadOptions(n, box) {
  closeBox(true);
  const { plain } = wordInfo(n);
  box.replaceChildren(el("span", "hint", "מחפש…"));
  try {
    const r = await S.api.post("/api/nakdan/words", { text: plain, genre: $("nakdanGenre").value });
    const options = (r.words && r.words[0] && r.words[0].options) || [];
    box.replaceChildren(...options.map(o => {
      const clean = o.replace(/[|\-–]/g, "");
      return S.btn(clean, () => applyVocalization(n, clean), "alt-option");
    }));
    if (!options.length) box.replaceChildren(el("span", "hint", "אין הצעות נוספות"));
  } catch (e) {
    box.replaceChildren(el("span", "hint", e.message));
  }
}
// מחלק את הניקוד החדש בין ההברות לפי מספר האותיות בכל הברה
function applyVocalization(n, voc) {
  closeBox(true);
  const heads = L.wordOf(n).filter(L.isHead);
  const isLetter = c => /^[א-ת]/.test(c);
  const counts = heads.map(h => L.clusters(h.lyric).filter(isLetter).length);
  const parts = L.clusters(voc);
  if (parts.filter(isLetter).length !== counts.reduce((a, b) => a + b, 0)) {
    S.say("בהצעה יש מספר אותיות שונה — יש לתקן את ההברות ידנית: " + voc);
    return;
  }
  let at = 0;
  heads.forEach((h, i) => {
    let text = "", got = 0;
    while (at < parts.length && (got < counts[i] || (!isLetter(parts[at]) && i === heads.length - 1) || (!isLetter(parts[at]) && got === counts[i]))) {
      if (isLetter(parts[at])) got++;
      text += parts[at++];
    }
    if (h.lyric !== text) { h.lyric = text; delete h.ph; }
  });
  S.history.commit();
}

S.card = { open: openBox, flush: closeBox, step: stepBox, refresh: show, applyVocalization, withVowel, sections: { syllables: sylBody, sound: sndBody, alternatives: altBody }, get editing() { return editing; } };
})();
