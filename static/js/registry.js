/* רישום פעולות, סרגלי כלים, תפריטים, לוחות וקיצורים; שורת מצב, שורת עזרה, מתקדם ושלבים. */
(() => {
"use strict";
const S = window.Shira, $ = S.$, el = S.el;

S.say = msg => { const s = $("status"); s.textContent = msg; s.title = msg; };

// ---------- פעולות ----------
const actions = new Map();
S.actions = {
  register(def) { actions.set(def.id, def); return def; },
  get: id => actions.get(id),
  run(id, arg) {
    const a = actions.get(id);
    if (!a) { console.error("פעולה לא קיימת: " + id); return; }
    if (a.enabled && !a.enabled()) return;
    if (!a.keepEdit) S.emit("beforeaction");     // שומר טקסט שעוד בתיבה
    return a.run(arg);
  },
};

function actionButton(item) {
  const a = item.action ? actions.get(item.action) : null;
  const label = item.label || (a && a.label) || item.id;
  const b = S.btn(label, null, item.cls || "", item.title || (a && a.title) || "");
  if (item.id) b.id = item.id;
  b.onclick = () => item.action ? S.actions.run(item.action) : item.run();
  const help = item.help || (a && a.help);
  if (help) b.dataset.help = help;
  return b;
}
function insertOrdered(box, node, order) {
  node.dataset.order = order == null ? 100 : order;
  const next = [...box.children].find(c => +(c.dataset.order || 100) > +node.dataset.order);
  box.insertBefore(node, next || null);
}

// ---------- סרגלי כלים: group = שם ב-data-toolbar ----------
S.toolbar = {
  add(item) {
    const box = document.querySelector(`[data-toolbar="${item.group || "tools"}"]`);
    if (!box) { console.error("אין סרגל " + item.group); return null; }
    const node = item.el || actionButton(item);
    if (item.level === "advanced") node.classList.add("adv");
    if (item.steps) node.dataset.steps = item.steps.join(" ");
    insertOrdered(box, node, item.order);
    return node;
  },
};

// ---------- תפריטים נפתחים (details) ----------
S.menu = {
  ensure(id, label, group, level, order) {
    let m = document.querySelector(`details[data-menu="${id}"]`);
    if (m) return m;
    m = el("details", "menu"); m.dataset.menu = id;
    m.append(el("summary", "", label), el("div", "menu-items"));
    S.toolbar.add({ el: m, group: group || "tools", level, order: order == null ? 200 : order });
    return m;
  },
  add(item) {
    const m = S.menu.ensure(item.menu || "file", item.menuLabel || item.menu || "קובץ", item.group, item.menuLevel);
    const node = item.el || actionButton(item);
    if (item.level === "advanced") node.classList.add("adv");
    node.addEventListener("click", () => { m.open = false; });
    insertOrdered(m.querySelector(".menu-items"), node, item.order);
    return node;
  },
};
document.addEventListener("mousedown", e => {
  for (const m of document.querySelectorAll("details.menu[open]")) if (!m.contains(e.target)) m.open = false;
});

// ---------- לוחות: נכנסים למקום (slot) לפי data-panels ----------
S.panels = {
  register(def) {
    const slot = def.slot || "step" + (def.step || 2);
    const box = document.querySelector(`[data-panels="${slot}"]`);
    if (!box) { console.error("אין מקום ללוח: " + slot); return null; }
    const sec = el("section", "panel");
    sec.id = "panel-" + def.id;
    const body = el("div", "panel-body");
    // fold: לוח מקופל עם כותרת לחיצה; המצב נזכר
    if (def.fold) {
      const fold = el("details", "panel-fold"), key = "shir-fold-" + def.id;
      fold.open = S.store.get(key) === "1";
      fold.addEventListener("toggle", () => S.store.set(key, fold.open ? "1" : "0"));
      fold.append(el("summary", "", def.title || def.id), body);
      sec.classList.add("folding");
      sec.append(fold);
    } else {
      if (def.title) sec.append(el("h2", "", def.title));
      sec.append(body);
    }
    if (def.level === "advanced") sec.classList.add("adv");
    insertOrdered(box, sec, def.order);
    if (def.el) body.append(def.el);
    if (def.render) def.render(body);
    return body;
  },
};

// ---------- קיצורי מקלדת ----------
const shortcuts = [];
S.shortcuts = {
  // def: {code | key, ctrl, alt, shift (true/false/undefined=לא משנה), action | run(e), when(e), inInput}
  register(def) {
    shortcuts.unshift(def);
    return () => { const i = shortcuts.indexOf(def); if (i >= 0) shortcuts.splice(i, 1); };
  },
  list: () => shortcuts.slice(),
};
window.addEventListener("keydown", e => {
  // בזמן גרירה: Escape מבטל אותה, ושום קיצור או מקש אחר לא משנה את התווים
  if (S.drag.busy()) {
    if (e.key === "Escape") S.drag.cancel();
    e.preventDefault(); e.stopPropagation();
    return;
  }
  const a = document.activeElement;
  const typing = a && (a.tagName === "TEXTAREA" || a.isContentEditable ||
    (a.tagName === "INPUT" && !["range", "file", "checkbox", "button", "radio"].includes(a.type)));
  const mod = e.ctrlKey || e.metaKey;
  if (document.querySelector("dialog[open]")) return;     // חלון פתוח: המקשים שייכים לו, לא לעורך
  for (const s of shortcuts) {
    if (typing && !s.inInput) continue;
    if (s.code ? e.code !== s.code : e.key !== s.key) continue;
    if (!!s.ctrl !== mod || e.altKey !== !!s.alt) continue;
    if (s.shift !== undefined && e.shiftKey !== s.shift) continue;
    if (!s.ctrl && a && a.tagName === "SELECT") continue;
    if (s.when && !s.when(e)) continue;
    e.preventDefault();
    if (s.action) S.actions.run(s.action); else s.run(e);
    return;
  }
});

// ---------- שורת עזרה אחת ----------
let baseHelp = "", hoverHelp = "";
const showHelp = () => { const h = $("helpText"); if (h) h.textContent = hoverHelp || baseHelp; };
S.help = {
  set(text) { baseHelp = text || ""; showHelp(); },
  get: () => hoverHelp || baseHelp,
};
document.addEventListener("mouseover", e => {
  const t = e.target.closest ? e.target.closest("[data-help]") : null;
  const next = t ? t.dataset.help : "";
  if (next !== hoverHelp) { hoverHelp = next; showHelp(); }
});

// ---------- מתקדם (נזכר) ----------
const ADV_KEY = "shir-advanced";
S.mode = {
  get advanced() { return document.body.classList.contains("advanced"); },
  setAdvanced(on) {
    document.body.classList.toggle("advanced", !!on);
    S.store.set(ADV_KEY, on ? "1" : "0");
    const b = $("btnAdvanced");
    if (b) { b.setAttribute("aria-pressed", String(!!on)); b.classList.toggle("on", !!on); }
    const simple = $("btnSimple");
    if (simple) { simple.setAttribute("aria-pressed", String(!on)); simple.classList.toggle("on", !on); }
    S.emit("mode", !!on);
  },
  init() { S.mode.setAdvanced(S.store.get(ADV_KEY) === "1"); },
};

// ---------- שלושת השלבים ----------
const STEP_KEY = "shir-step";
S.steps = {
  current: 2,
  set(n) {
    n = [1, 2, 3, 4].includes(+n) ? +n : 2;
    S.emit("beforeaction");
    S.steps.current = n;
    document.body.dataset.step = n;
    for (const b of document.querySelectorAll("[data-step-tab]")) {
      const on = +b.dataset.stepTab === n;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
    }
    S.store.set(STEP_KEY, String(n));
    S.emit("step", n);
  },
  saved: () => +S.store.get(STEP_KEY) || 0,
};
})();
