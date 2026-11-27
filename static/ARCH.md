# מבנה כלי השירה — מדריך למי שמרחיב

סקריפטים רגילים, בלי שלב בנייה, בלי CDN ובלי התקנות. הכול תלוי ב-`window.Shira` (להלן `S`).
טקסטים והערות בעברית, שפה פשוטה למשתמש.

## קבצים וסדר טעינה

| קובץ | תפקיד |
|---|---|
| `js/core.js` | כלים, אירועים, מצב השיר, ערוצים, זמן, תווים, בחירה, היסטוריה, גרירה |
| `js/registry.js` | פעולות, סרגלים, תפריטים, לוחות, קיצורים, עזרה, מתקדם, שלבים |
| `js/project.js` | שמירה/טעינה, הרחבות, שמירה אוטומטית, עותק לרינדור |
| `js/api.js` | `S.api` (שרת), `S.phonemes` |
| `js/lyrics.js` | הברות, שורות, מגש, פיצול/איחוד, פירוק טקסט |
| `js/view.js` | זום, גלילה, המרות פיקסלים |
| `js/grid.js` | משטח הלבנים (canvas וירטואלי) ועכבר |
| `js/lane.js` | שורת ההברות והמגש (מתקדם) |
| `js/audio.js` | `S.transport` |
| `js/files.js` `js/record.js` `js/sing.js` | MIDI וקבצים, הקלטה, שירה |
| `js/letters.js` `js/card.js` `js/lego.js` `js/main.js` | מקלדת אותיות, כרטיס לבנה, שלבים/הדרכה, חיבור והפעלה |
| `js/edit.js` | כלי עריכה, בחירה מרובה, לוח העתקה, סולם, עקומות, תפריט ימני, קיצורים לשינוי (`S.edit`) |
| `js/transport.js` | מחליף את `S.transport`: ניגון השירה, עדכון קטעים, לולאה, מטרונום, מפת קצב, גל קול |
| `js/input.js` | פסנתר, MIDI, הקלטה, בתים, מבנה השיר, מפה קטנה (`S.input`) |
| `js/voices.js` | ערוצים, הרמוניה, ליווי, מיקס, נשימות (`S.voices`) |
| `js/export.js` | ספרייה, גרסאות, תווים, MusicXML, קריוקי, אזהרות (`S.exports`) |
| `js/pron.js` | הקשר שווא, עורך צלילים, תיקוני הגייה במילון (`S.pron`) |
| `js/versions.js` | רשימת ה"גרסאות" (כל שירה שנוצרה): `localStorage["shir-versions"]` (`S.versions`); נטען לפני `sing.js` |
| `js/shell.js` | המעטפת: תפריט צד, לשוניות, תווים/גרסאות, מסך מלא (F), כלי עריכה, נגן תחתון (`S.shell`) |
| `app.css` | כל העיצוב: צבעים כמשתנים ב-`:root`; לפי `עיצוב-ממשק.html` |
| `nakdan.js` | נקדן; חושף `window.ShiraNakdan` מרגע DOMContentLoaded |

מודולי ההרחבה נטענים אחרי `main.js` אבל **לפני** ההפעלה (`DOMContentLoaded` ואז `setTimeout 0`),
ולכן רישומים (הרחבות פרויקט, סרגלים, קיצורים) נעשים ישירות בגוף הקובץ. מה שתלוי בפרויקט טעון: `S.on("ready", ...)`.
`ShiraNakdan` זמין רק אחרי `ready`. עיצוב חדש: להוסיף CSS משלכם (`static/<name>.css`) ולקשר ב-HTML, או להוסיף בסוף `app.css`.

## אירועים — `S.on(name, fn)` (מחזיר ביטול), `S.emit(name, detail)`

| אירוע | מתי |
|---|---|
| `ready` | ההפעלה הסתיימה |
| `change` | אחרי commit / undo / החלפת ערוץ — לצייר מחדש |
| `commit` | אחרי שינוי שנרשם (כאן נשמרת השמירה האוטומטית) |
| `restore` / `history` | undo-redo / איפוס היסטוריה |
| `beforeaction` | לפני פעולה: מי שמחזיק קלט פתוח שומר אותו |
| `beforeundo`, `beforeload`, `beforedelete(note)` | כמו שנשמע |
| `load` | נטען פרויקט |
| `select(note)` | הבחירה השתנתה |
| `brickclick(note)` | לחיצה בלי גרירה על לבנה |
| `dragmove(note)` | תוך גרירה |
| `step(n)`, `mode(advanced)`, `zoom`, `layout`, `track(index)` | תצוגה |
| `transport({playing, position})`, `metronome(on)` | ניגון |
| `phonemes`, `settings`, `serverstatus` | נתונים |
| `rendered({file,meta,label,audio,kind?,trackId?,payload?,pitchShiftApplied?})` | רינדור הסתיים; `kind` = `song`/`line` מתעדכן עם הלבנים |
| `output({file,meta,label,audio})` | כל קובץ שנוסף לרשימת התוצאות |
| `beforefill` | לפני פיזור מילים מהתיבה על הלבנים |
| `beforeimport(oldNotes)` | לפני שייבוא מחליף את תווי הערוץ |
| `noteedit`, `noteclose` | עריכת טקסט בכרטיס |

## מצב השיר — `S.song`

```
tracks: [{id, name, notes, tray, mute, solo, volume, ext}]   // ערוץ 0 = השיר, לא נמחק
active, track, notes, tray                                    // של הערוץ הפעיל
tempoMap: [{beat, bpm}]   timeSigs: [{bar, num, den}]   bars  // עד S.const.MAX_BARS (2000)
tempo (= tempoMap[0].bpm), totalBeats()
```
- יחידת הזמן: רבע. תו: `{id, start, len, pitch, lyric, wordEnd?, lineStart?, velocity?, ph?, ...}`.
  כל שדה נוסף (JSON) נשמר, נטען ונכנס להיסטוריה. `lyric`: `""` ריק, `"-"` המשך הברה.
- שדה ששייך ל**הברה** (ונע איתה בין תווים): `S.lyrics.registerSyllableKey("x")`. `wordEnd`, `ph` כבר רשומים.
- `ph` = תיקון הגייה: מחרוזת פונמות; ברינדור ההברה נשלחת כ-`[ph]`. שינוי הטקסט מוחק אותו.
- `S.tracks.add(name, props)`, `.remove(i)`, `.setActive(i)`, `.audible()`. אחרי שינוי: `S.history.commit()`.
- `S.time`: `barToBeat, barAt(beat), barsFor(beat), barLength(bar), sigAtBar, bpmAt, beatToSec, secToBeat, setTempoAt, removeTempoAt, setTimeSig, removeTimeSig`.
- `S.notes`: `add(props)` (בלי commit), `byId`, `sorted(list?)`, `out(note)`, `fitBars()`.

## שינוי נתונים — היסטוריה אחת

משנים את `S.song` ואז **פעם אחת** `S.history.commit()` (צעד ביטול, ציור, שמירה). שינוי שלא השתנה כלום לא יוצר צעד.
`undo() / redo() / revert()` (ביטול שינוי שטרם נרשם) `/ canUndo / canRedo`. אין לבנות היסטוריה נוספת.

`S.history.beforeCommit(fn)` — תוספת אוטומטית שנכנסת לאותו צעד ביטול.

## בחירה — `S.selection`
`primary` (תו או null), `ids`, `notes()`, `has(n)`, `set(noteOrList, primary?)`, `toggle(n)`, `clear()`.
כרטיס הלבנה מציג את `primary`. **מחיקה/גרירה קיימות פועלות על `primary` בלבד** — פעולות על כמה תווים הן של `edit.js`
(אפשר לרשום פעולה באותו id, למשל `brick.delete`, כדי להחליף).

## שדות תו של ההרחבות
`muted` (לא מושר, לא מיוצא), `gain` (dB), `velocity` (מהירות הגייה 0.5–2, **לא** עוצמת MIDI), `curves`, `breath`, `vs` (בתים לא פעילים).
להשמעה: `S.tracks.audibleNotes(track)`. שדה חדש שמשפיע על הרינדור: להוסיף ל-`ENGINE_KEYS` ב-`transport.js`.

## תצוגה ומשטח
- `S.view`: `bw` (פיקסלים לרבע), `rowH`, `snap`, `xOf, yOf, beatAt, pitchAt, snapBeat, pos(event), setZoom(z, manual), setAuto, scrollToBeat, scrollToNote`.
  זום אוטומטי: הלבנה הקצרה לפחות 46 פיקסלים; זום ידני מכבה אותו.
- `S.grid.registerLayer((ctx, {view,from,to,scrollX,scrollY,width,height}) => {}, order)` — ציור מעל הלבנים, בקואורדינטות תוכן.
- `S.grid.registerTool({priority, down({event, point, hit, view})})` — להחזיר אובייקט גרירה `{move,up,lost,cancel}` או `true`
  כדי לתפוס את הלחיצה; `null` ממשיך לברירת המחדל. (בחירה במלבן וכו').
- `S.grid.hit(x,y)`, `requestDraw()`, `lastLen`.
- גרירה מותאמת מחוץ למשטח: `S.drag.start({move,up,lost,cancel})`. בזמן גרירה כל הקיצורים חסומים ו-Escape קורא `cancel`.

## רישום ממשק

```js
S.actions.register({ id:"edit.copy", label:"העתק", help:"משפט עזרה", enabled:()=>true, keepEdit:false, run(){} });
S.actions.run("edit.copy");
S.toolbar.add({ id:"btnCopy", action:"edit.copy", group:"tools", level:"advanced", order:70 });
S.menu.add({ menu:"export", menuLabel:"⬇ ייצוא", group:"tools", action:"export.wav" });
const body = S.panels.register({ id:"voices", step:3, title:"ערוצים", level:"basic", order:50, render(el){} });
S.shortcuts.register({ code:"KeyC", ctrl:true, shift:false, action:"edit.copy", when:()=>true, inInput:false });
```
- קבוצות סרגל (`data-toolbar`): `head` (מעל התווים), `player` (הנגן), `nav` (תפריט הצד), `tools` (שורת הכלים, מתקדם), `melody` (לשונית מנגינה), `save` (לשונית קול).
- מקומות ללוחות: `step`: 1/2/3, או `slot`: `"step4"` (ליווי), `"tools"` (מעל התווים), `"main"` (תחתית הפאנל, בכל לשונית).
- ארבע לשוניות (`body[data-step]`: 1 מילים, 2 מנגינה, 3 קול, 4 ליווי). התווים מוצגים תמיד, בכל לשונית.
- `fold: true` בלוח = כותרת מקופלת שזוכרת את מצבה. מתחילים לא צריכים לראות לוח פתוח.
- כשיש `dialog[open]` אף קיצור לא פועל.
- `level:"advanced"` או class `adv` = מוסתר כשמתקדם כבוי. `data-steps="2 3"` = מוצג רק בשלבים אלה.
- קיצורים: האחרון שנרשם קודם. `shift` לא מוגדר = לא משנה.
- `S.say(msg)` הודעה חולפת. שורת העזרה אחת: `data-help="..."` על אלמנט, או `S.help.set(text)` (נדרס בשינוי בחירה/שלב).
- `S.mode.advanced`, `S.steps.current / set(n)`. העדפות בדפדפן: `S.store.get/set`.

## פרויקט — `S.project`

```js
S.project.registerSection("voices", { save: () => data, load: d => {}, reset: () => {}, history: true });
S.project.registerSetting("myInputId");     // ערך input/select שנשמר עם הפרויקט
S.project.addRenderFilter((out, note, index, source) => {});   // שינוי העותק שנשלח לרינדור
S.project.serialize(); S.project.load(obj); S.project.forRender({trackIndex, notes, offset});
S.project.importNotes(list, tempo, {tempoMap, timeSigs});
```
פורמט: `version: 2` כמו קודם (`notes`,`tray`,`tempo`,`bars`,`settings`,`bulk`,`bulkFlags`) ובתוספת, רק כשצריך:
`tempoMap`, `timeSigs`, `tracks` (פרטי ערוץ 1 + ערוצים נוספים במלואם), `activeTrack`, `ext.<section>`.
שדות לא מוכרים והרחבות של מודול חסר נשמרים כמו שהם. שמירה אוטומטית: `localStorage["shir-tool"]`.
**אין לשנות את המפתח או את `version`, ואין לדרוס שמירה קיימת.**
`save()` של הרחבה צריך להחזיר `undefined` כשאין מה לשמור, ו-`reset` מנקה בטעינת פרויקט בלי ההרחבה.

## ניגון — `S.transport`
`play(from?)`, `stop()`, `toggle()`, `seek(beat)`, `playing`, `position`, `startBeat`, `setMetronome`, `ping(pitch)`,
`context()`, `voice(pitch, time, dur, dest, level)`, `attachSync(audio, meta)`,
`addHook({onStart(info), onTick(beat), onStop()})` (לולאה: ב-`onTick` לקרוא `S.transport.play(from)`),
`addSource(info => [nodes עם stop()])` — `info = {ac, from, timeOf(beat), dest}`.

## מילים, שירה והגייה
- `S.lyrics`: `isHead, getLines, lineOf, wordOf, parseText, makeBricks, distributeText, applyTyped, splitBrick, splitSyllable, mergeSyllables, halveNote, deleteNote, clusters, ...`
- `S.card`: `open(note)`, `flush(save)`, `step(dir)`, `sections.{syllables, sound, alternatives}` (גופי הכרטיס; מתרעננים, לכן להוסיף תוכן קבוע כאח של ה-`details`).
- `S.keyboard.create({target, onNext, onEnter, isWordEnd})` → `{root, refresh}`.
- `window.ShiraNakdan`: `createKeyboard, bindInput, buildText, vocalize, nextDoubtful, reloadDictionary, applyMark, units, ...`
- `S.phonemes`: `options(), info(note), lookup(texts, finals), plain(phonemes), setContext({textFor(note), list(texts, finals)})`.
- `S.sing`: `render, preview(notes, speaker?), sample(speaker), runJob, renderPayload, addOut, lastGuide`.
- `window.ShiraEditor` — ממשק תאימות ישן.

## שרת: נתיבים חדשים

קובץ `routes_<name>.py` ליד `server.py` נרשם אוטומטית:

```python
from flask import Blueprint, jsonify
import server

bp = Blueprint("name", __name__)
UPLOAD_PATHS = {"/api/name/upload"}          # רק לנתיבי multipart

@bp.post("/api/name")
def handler():
    payload = server.json_body()             # ApiError, number, clamped, choice, text_field, bool_field, launch_job
    return jsonify(ok=True)
```
בדיקות האבטחה חלות אוטומטית: Host מקומי, Origin, וכל שיטה שאינה GET/HEAD/OPTIONS חייבת JSON (או multipart בנתיב העלאה) —
גם `DELETE`. נתיבים תחת `/api/`. לגשת לתיקיות דרך `server.OUT_DIR` / `server.HERE` בזמן הבקשה (כדי שבדיקות יוכלו להחליף).
קובץ שנכשל בטעינה נרשם ביומן ולא מפיל את השרת.

## בדיקות
`python -m pytest` (ה-`pytest.ini` מגביל ל-`tests/`). בדפדפן: להריץ שרת על **פורט אחר** (לא 8765), עם `OUT_DIR`,
`engine.PHRASE_CACHE_DIR`, `nakdan.USER_DICTIONARY_NAME` זמניים.

## ספרייה ונתיבים של ההרחבות
`library/` ליד `server.py` (שירים, תבניות, `history`, `trash`). בבדיקות: `server.LIBRARY_DIR` או `SHIRA_LIBRARY_DIR` — **חובה**.
נתיבים: `/api/library/*`, `/api/export/*`, `/api/voices/*`, `/api/transport/splice`. הליווי צריך `GeneralUser-GS.sf2` ב-`models/` או `SF2_PATH`.
