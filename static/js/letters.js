/* מקלדת אותיות עברית: כל האותיות והסופיות, גרש, גרשיים, מקף, רווח=הבא, מחיקה, Enter,
   אותיות סופיות אוטומטיות; אפשר לכווץ, והבחירה נזכרת. */
(() => {
"use strict";
const S = window.Shira, el = S.el;
const ROWS = [
  ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י", "כ", "ך"],
  ["ל", "מ", "ם", "נ", "ן", "ס", "ע", "פ", "ף", "צ", "ץ"],
  ["ק", "ר", "ש", "ת", "׳", "״", "־"],
];
const TO_FINAL = { "כ": "ך", "מ": "ם", "נ": "ן", "פ": "ף", "צ": "ץ" };
const FROM_FINAL = Object.fromEntries(Object.entries(TO_FINAL).map(([a, b]) => [b, a]));
const LAST_LETTER = /([א-ת])([֑-ֽֿ-ׇ]*)$/;
const FOLD_KEY = "shir-kb-letters", FINAL_KEY = "shir-kb-autofinal";

// מחליף את האות האחרונה לפני הסמן לפי המפה (סופית / רגילה)
function swapLast(before, map) {
  return before.replace(LAST_LETTER, (all, letter, marks) => (map[letter] || letter) + marks);
}
/** פעולה טהורה: מחזירה {value, caret} אחרי לחיצה על מקש. */
function press(value, start, end, key, autoFinal, wordEnd) {
  let before = value.slice(0, start);
  const after = value.slice(end);
  if (key === "backspace") {
    if (start === end) before = before.slice(0, -1);
  } else if (key === "boundary") {
    if (autoFinal && wordEnd) before = swapLast(before, TO_FINAL);
  } else {
    if (autoFinal) {
      if (/[א-ת]/.test(key)) before = swapLast(before, FROM_FINAL);
      else if (key === " " || key === "־") before = swapLast(before, TO_FINAL);
    }
    before += key;
  }
  return { value: before + after, caret: before.length };
}

const boards = new Set();
const folded = () => S.store.get(FOLD_KEY) === "1";
const autoFinal = () => S.store.get(FINAL_KEY) !== "0";
const refreshAll = () => boards.forEach(b => b.refresh());

/** opts: {target: () => input|textarea, onNext(), onEnter(), isWordEnd()} */
function create(opts) {
  const root = el("div", "lk");
  root.dataset.keepNoteEdit = "";
  const head = el("div", "lk-head");
  const toggle = S.btn("", () => { S.store.set(FOLD_KEY, folded() ? "0" : "1"); refreshAll(); }, "lk-toggle");
  const finalBox = el("input"); finalBox.type = "checkbox";
  const finalLabel = el("label", "lk-final");
  finalLabel.append(finalBox, document.createTextNode("אותיות סופיות לבד"));
  finalBox.onchange = () => { S.store.set(FINAL_KEY, finalBox.checked ? "1" : "0"); refreshAll(); };
  head.append(toggle, finalLabel);
  const keys = el("div", "lk-keys");

  function apply(key) {
    const t = opts.target();
    if (!t) return;
    if (document.activeElement !== t) t.focus({ preventScroll: true });
    const wordEnd = opts.isWordEnd ? opts.isWordEnd() : true;
    const r = press(t.value, t.selectionStart, t.selectionEnd, key, autoFinal(), wordEnd);
    if (r.value === t.value) return;
    t.value = r.value;
    t.setSelectionRange(r.caret, r.caret);
    t.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const key = (label, run, cls, name) => {
    const b = S.btn(label, run, "lk-key " + (cls || ""), name);
    if (name) b.setAttribute("aria-label", name);
    b.dataset.key = label;
    return b;
  };
  for (const row of ROWS) {
    const r = el("div", "lk-row");
    for (const ch of row) r.append(key(ch, () => apply(ch), "", ch === "׳" ? "גרש" : ch === "״" ? "גרשיים" : ch === "־" ? "מקף" : ""));
    keys.append(r);
  }
  const last = el("div", "lk-row");
  last.append(
    key("- פיצול הברה", () => apply("-"), "wide", "מקף פיצול להברות"),
    key(opts.onNext ? "רווח / הבא" : "רווח", () => { if (opts.onNext) { apply("boundary"); opts.onNext(); } else apply(" "); }, "space", "רווח"),
    key("⌫", () => apply("backspace"), "wide", "מחיקה"),
    key("⏎ Enter", () => { apply("boundary"); if (opts.onEnter) opts.onEnter(); else apply("\n"); }, "wide", "Enter"),
  );
  keys.append(last);
  root.append(head, keys);
  // לחיצה על המקלדת לא גונבת מיקוד מתיבת הטקסט
  root.addEventListener("mousedown", e => { if (e.target.tagName !== "INPUT" && e.target.tagName !== "LABEL") e.preventDefault(); });

  const board = {
    root, press: apply,
    refresh() {
      keys.hidden = folded();
      finalLabel.hidden = folded();
      finalBox.checked = autoFinal();
      toggle.textContent = folded() ? "הצג מקלדת אותיות" : "הסתר מקלדת";
      toggle.setAttribute("aria-expanded", String(!folded()));
    },
  };
  boards.add(board);
  board.refresh();
  return board;
}

S.keyboard = { create, press, autoFinal };
})();
