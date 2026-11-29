"use strict";
/* «Входящие»: Google-таблица, в которую Gemini дописывает строки (добавить / изменить / готово / удалить)
   для любого текстового раздела. Приложение читает новые строки и применяет их, потом пишет в строке результат.
   Таблицу создаёт приложение, поэтому видит её даже при доступе drive.file. В репозитории только этот код. */
(function(){
const IK = "wiki-inbox", SHEET = "Входящие", DRV = "drive/v3/files", MIME = "application/vnd.google-apps.spreadsheet";
const COLS = ["Раздел","Действие","Название","Новое название","Тип","Заметка","Ингредиенты","Статус","Оценка","Избранное","Цена","Ссылка","Срок","Обработано"];
let I = {fileId:"", link:"", status:""};
try { const v = JSON.parse(localStorage.getItem(IK)); if (v) I = {fileId:v.fileId || "", link:v.link || "", status:v.status || ""}; } catch(e) {}
const isave = () => { try { localStorage.setItem(IK, JSON.stringify(I)); } catch(e) {} };
const norm = s => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
let busy = false;

function parseCsv(t){
  const out = []; let row = [], cur = "", q = false;
  for (let i = 0; i < t.length; i++){
    const ch = t[i];
    if (q){ if (ch === '"'){ if (t[i + 1] === '"'){ cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r"){ if (ch === "\r" && t[i + 1] === "\n") i++; row.push(cur); out.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur !== "" || row.length){ row.push(cur); out.push(row); }
  return out;
}
const cell = v => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = rows => rows.map(r => r.map(cell).join(",")).join("\n") + "\n";

async function ensureSheet(tk){
  if (I.fileId){
    try { const r = await (await drive(`${DRV}/${I.fileId}?fields=id,trashed,webViewLink`, {}, tk)).json(); if (!r.trashed){ I.link = r.webViewLink || I.link; return I.fileId; } } catch(e) { if (e.status !== 404) throw e; }
    I.fileId = "";
  }
  const fid = await ensureFile(tk);
  const folder = (await (await drive(`${DRV}/${fid}?fields=parents`, {}, tk)).json()).parents[0];
  let id = await findOldest(`mimeType='${MIME}' and name='${SHEET}' and '${folder}' in parents and trashed=false`, tk);
  if (!id){
    const b = "wi" + Math.random().toString(36).slice(2);
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name:SHEET, mimeType:MIME, parents:[folder]})}\r\n--${b}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${toCsv([COLS])}\r\n--${b}--`;
    id = (await (await drive("upload/drive/v3/files?uploadType=multipart&fields=id", {method:"POST", headers:{"Content-Type":"multipart/related; boundary=" + b}, body}, tk)).json()).id;
  }
  I.fileId = id; isave();
  try { I.link = (await (await drive(`${DRV}/${id}?fields=webViewLink`, {}, tk)).json()).webViewLink || ""; isave(); } catch(e) {}
  return id;
}
const readCsv = async (tk, id) => parseCsv(await (await drive(`${DRV}/${id}/export?mimeType=text/csv`, {}, tk)).text());

/* ---------- применение одной строки ---------- */
const listOf = s => { const n = norm(s); return LISTS.find(l => !l.view && (norm(l.name) === n || l.id === n)); };
const DONE = ["готово","сделано","куплено","просмотрено","прочитано","done","выполнено","посмотрел","купил"], WANT = ["хочу","вернуть","want","запланировано","в планах"], NOW = ["сейчас","смотрю","делаю","читаю"];
const yes = v => ["да","1","true","yes","+","✓","избранное","♥"].includes(norm(v));
function findItem(c, title){
  const n = norm(title); if (!n) return null;
  const pool = items.filter(i => !i.deleted && i.list === c.id);
  return pool.find(i => norm(i.title) === n) || (() => { const m = pool.filter(i => norm(i.title).includes(n) || n.includes(norm(i.title))); return m.sort((a, b) => (b.updated || 0) - (a.updated || 0))[0]; })() || null;
}
function apply(r, idx){
  const g = k => String(r[idx[norm(k)]] ?? "").trim();
  const c = listOf(g("Раздел")); if (!c) return "✗ нет такого раздела: " + g("Раздел") + " (Чеки, Здоровье и Дневник сюда не пишутся)";
  const act = norm(g("Действие")) || "добавить", title = g("Название");
  if (!title) return "✗ пустое название";
  const note = g("Заметка"), ing = g("Ингредиенты"), st = norm(g("Статус")), type = g("Тип"), warn = [];
  const setCommon = it => {
    if (type && c.types){ it.types = [...new Set([...(it.types || []), norm(type)])]; }
    if (c.price && g("Цена")) it.price = g("Цена");
    if (c.link && g("Ссылка")) it.link = g("Ссылка");
    if (c.due && g("Срок")) it.due = g("Срок");
    if (c.rating || c.okRate){ const n = parseInt(g("Оценка"), 10); if (n >= 1 && n <= 5) it.rating = n; if (g("Избранное") && c.rating) it.fav = yes(g("Избранное")); }
    if (st){
      if (DONE.includes(st)){ if (c.st.length > 1){ it.status = "done"; it.now = false; } else warn.push("статус «готово» тут не нужен"); }
      else if (WANT.includes(st)){ it.status = "want"; }
      else if (NOW.includes(st)){ if (c.now){ it.status = "want"; it.now = true; } else warn.push("статуса «сейчас» тут нет"); }
      else warn.push("неизвестный статус «" + st + "»");
    }
  };
  const tail = warn.length ? " (" + warn.join(", ") + ")" : "";
  if (act === "добавить" || act === "add"){
    const it = {id:newId(), list:c.id, title, note, status:"want", now:false, poster:"", types:[], created:new Date().toISOString(), rating:0};
    if (c.recipe && ing) it.ing = ing;
    setCommon(it); touch(it); items.push(it); return "✓ добавлено в «" + c.name + "»" + tail;
  }
  const it = findItem(c, title); if (!it) return "✗ не нашёл «" + title + "» в «" + c.name + "»";
  if (act === "удалить" || act === "убрать" || act === "delete"){ it.deleted = true; touch(it); return "✓ убрано: " + it.title; }
  if (["изменить","готово","edit","обновить"].includes(act)){
    if (act === "готово" && !st){ if (c.st.length > 1){ it.status = "done"; it.now = false; } else warn.push("статус «готово» тут не нужен"); }
    if (g("Новое название")) it.title = g("Новое название");
    if (note) it.note = it.note ? it.note + "\n" + note : note;
    if (ing && c.recipe) it.ing = it.ing ? it.ing + "\n" + ing : ing;
    setCommon(it); touch(it);
    return "✓ обновлено: " + it.title + (warn.length ? " (" + warn.join(", ") + ")" : "");
  }
  return "✗ неизвестное действие: " + g("Действие");
}

/* ---------- синхронизация ---------- */
async function sync(tk){
  if (busy || typeof items === "undefined") return; busy = true;
  try {
    tk = tk || await getToken(false);
    const id = await ensureSheet(tk);
    let rows = await readCsv(tk, id); if (!rows.length) rows = [COLS];
    const head = rows[0].map(norm); COLS.forEach(c => { if (!head.includes(norm(c))) { rows.forEach((r, i) => r.push(i === 0 ? c : "")); head.push(norm(c)); } });
    const idx = {}; head.forEach((h, i) => idx[h] = i); const done = idx["обработано"];
    const todo = [];
    rows.slice(1).forEach((r, k) => { if (!String(r[done] ?? "").trim() && r.some((v, j) => j !== done && String(v).trim())) todo.push({k:k + 1, r:[...r]}); });
    if (todo.length){
      const results = todo.map(t => ({...t, res:apply(t.r, idx)}));
      save(); render();
      const fresh = await readCsv(tk, id), fh = fresh[0].map(norm);
      const fidx = {}; fh.forEach((h, i) => fidx[h] = i);
      let fd = fidx["обработано"]; if (fd === undefined){ fresh[0].push("Обработано"); fd = fresh[0].length - 1; }
      const used = new Set();
      results.forEach(t => {
        const key = t.r.join("\u0001"); // тот же текст строки; пустой хвост допускаем
        for (let j = 1; j < fresh.length; j++){
          if (used.has(j) || String(fresh[j][fd] ?? "").trim()) continue;
          const same = idx && COLS.every(cn => String(fresh[j][fidx[norm(cn)]] ?? "") === String(t.r[idx[norm(cn)]] ?? "") || norm(cn) === "обработано");
          if (same){ used.add(j); while (fresh[j].length <= fd) fresh[j].push(""); fresh[j][fd] = t.res; break; }
        }
      });
      fresh.forEach(r => { while (r.length < fresh[0].length) r.push(""); });
      await drive(`upload/drive/v3/files/${id}?uploadType=media`, {method:"PATCH", headers:{"Content-Type":"text/csv; charset=UTF-8"}, body:toCsv(fresh)}, tk);
      I.status = "Обработано строк: " + results.length + ", " + new Date().toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"});
    } else I.status = "Новых строк нет, " + new Date().toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"});
    isave();
  } catch(e) { I.status = e.message === "auth" ? "Нужно войти" : "Ошибка: " + e.message; isave(); }
  finally { busy = false; }
}

/* ---------- инструкция для Gem ---------- */
window.GEM_ALL = `Ты мой голосовой помощник для приложения wikivazr. Я диктую тебе, а ты записываешь в мои Google-таблицы, которые лежат на моём Google Диске в папке wikivazr. Ничего не удаляй, не переименовывай и не трогай первую строку с заголовками. Чего я не говорил — оставляй пустым, ничего не выдумывай.

ТАБЛИЦА 1: «Входящие» (для всех разделов, кроме дневника). Колонки по порядку: Раздел | Действие | Название | Новое название | Тип | Заметка | Ингредиенты | Статус | Оценка | Избранное | Цена | Ссылка | Срок | Обработано.
Каждое моё распоряжение — ОДНА новая строка в конец таблицы. Колонку «Обработано» всегда оставляй пустой: её заполняет приложение. Уже заполненные строки не меняй.
- Раздел: Смотреть (фильмы, сериалы, книги, игры), Затеи (планы и дела), Мысли (заметки), Хотелки (что хочу купить), Рецепты.
- Действие: добавить, изменить, готово или удалить.
- Название: как называется запись. Для «изменить», «готово» и «удалить» пиши название так, как оно было, приложение найдёт запись само.
- Тип (только Смотреть): фильм, сериал, мульт, книга или игра.
- Заметка: текст заметки (для рецептов — как готовить). При «изменить» заметка ДОБАВЛЯЕТСЯ к существующей.
- Ингредиенты (только Рецепты): по одному в строке ячейки. При «изменить» добавляются к существующим.
- Статус: готово (просмотрено, сделано, куплено), хочу (вернуть обратно) или сейчас (смотрю, делаю).
- Оценка: число от 1 до 5 (в Смотреть и Рецептах). Избранное: «да», если мне очень понравилось (Смотреть).
- Цена и Ссылка (Хотелки), Срок в формате ГГГГ-ММ-ДД (Затеи), Новое название (если прошу переименовать).
Примеры: «добавь в Смотреть фильм Дюна» → Смотреть | добавить | Дюна | | фильм. «Посмотрел Дюну, 5, в избранное» → Смотреть | готово | Дюна | | | | | | 5 | да. «Купил наушники» → Хотелки | готово | наушники.
После записи ответь одной короткой строкой, что внёс.

ТАБЛИЦА 2: «Дневник» (состояние дня, еда, давление). Колонки: Дата | Подъём | Отбой | Самочувствие | Энергия | Настроение | Ккал | Белки | Жиры | Углеводы | Заметка | Давление. Одна строка = один день, дата в формате ГГГГ-ММ-ДД.
- Когда я говорю «итог дня» или рассказываю, как прошёл день: найди строку за сегодня; нет — добавь новую в конец; есть — обнови только то, что я назвал.
- Подъём и Отбой — время ЧЧ:ММ (Отбой — во сколько ложусь спать сегодня ночью, после полуночи пиши как есть, например 00:30).
- Самочувствие, Энергия, Настроение — целые числа от 1 до 5.
- Ккал, Белки, Жиры, Углеводы — итог за день из твоих подсчётов еды, только числа.
- Заметка — одна короткая фраза.
- Давление я мерю в случайное время и могу сказать в любой момент. Каждое измерение: «ЧЧ:ММ верхнее/нижнее пульс N», например «08:30 125/80 пульс 72». Все измерения дня лежат в ОДНОЙ ячейке «Давление» строки за сегодня через «; ». Новое измерение ДОБАВЛЯЙ в конец ячейки, старые не стирай. Если строки за сегодня нет, создай её только с датой и этим измерением. Если время не назвал, поставь текущее.
Если записать в таблицу не вышло, не повторяй попытки: выведи строку для вставки в приложение: ГГГГ-ММ-ДД | подъём | отбой | самочувствие | энергия | настроение | ккал | Б | Ж | У | заметка | давление`;

window.Inbox = {
  sync,
  info:() => ({link:I.link, status:I.status}),
  async run(){ try { await sync(await getToken(true)); } catch(e) { I.status = "Ошибка: " + e.message; isave(); } }
};
})();
