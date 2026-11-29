"use strict";
/* Раздел «Дневник»: состояние за день + итоги еды. Данные лежат в Google-таблице «Дневник» в папке wikivazr на твоём Диске.
   Таблицу создаёт приложение, а Gemini (Gem) дописывает в неё по строке в день. В репозитории только этот код. */
(function(){
const DK = "wiki-diary", SHEET = "Дневник", DRV = "drive/v3/files", MIME = "application/vnd.google-apps.spreadsheet";
const COLS = ["Дата","Подъём","Отбой","Самочувствие","Энергия","Настроение","Ккал","Белки","Жиры","Углеводы","Заметка","Давление"];
const q$ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const fmtD = d => d.slice(8, 10) + "." + d.slice(5, 7);
const wd = d => ["вс","пн","вт","ср","чт","пт","сб"][new Date(d + "T12:00:00").getDay()];

let D = {rows:[], pending:[], fileId:"", link:""};
try { const v = JSON.parse(localStorage.getItem(DK)); if (v) D = {rows:v.rows || [], pending:v.pending || [], fileId:v.fileId || "", link:v.link || ""}; } catch(e) {}
const dsave = () => { try { localStorage.setItem(DK, JSON.stringify(D)); } catch(e) {} };
let status = "", syncing = false, again = false;

/* ---------- разбор таблицы ---------- */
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
const csvCell = v => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function toCsv(rows){
  return [COLS, ...rows.map(r => [r.d, r.up, r.bed, r.feel, r.energy, r.mood, r.kcal, r.p, r.f, r.c, r.note, r.bp])].map(r => r.map(csvCell).join(",")).join("\n") + "\n";
}
function pDate(s){
  s = String(s || "").trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/))) return m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))){ let a = +m[1], b = +m[2]; if (a > 12){ const x = a; a = b; b = x; } return m[3] + "-" + String(a).padStart(2, "0") + "-" + String(b).padStart(2, "0"); }
  return "";
}
function pTime(s){
  const m = String(s || "").trim().match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(AM|PM)?$/i); if (!m) return "";
  let h = +m[1]; if (m[3]){ const pm = m[3].toUpperCase() === "PM"; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  return h > 23 || +m[2] > 59 ? "" : String(h).padStart(2, "0") + ":" + m[2];
}
const pNum = s => { const n = parseFloat(String(s ?? "").replace(",", ".").replace(/[^\d.\-]/g, "")); return isFinite(n) ? n : ""; };
const p5 = s => { const n = pNum(s); return n === "" ? "" : Math.min(5, Math.max(1, Math.round(n))); };
function rowsFromCsv(t){
  const all = parseCsv(t); if (all.length < 2) return [];
  const idx = {}; all[0].forEach((h, i) => idx[String(h).trim().toLowerCase()] = i);
  const g = (r, k) => r[idx[k.toLowerCase()]] ?? "";
  const byD = new Map();
  all.slice(1).forEach(r => {
    const d = pDate(g(r, "Дата")); if (!d) return;
    byD.set(d, {d, up:pTime(g(r, "Подъём")), bed:pTime(g(r, "Отбой")), feel:p5(g(r, "Самочувствие")), energy:p5(g(r, "Энергия")), mood:p5(g(r, "Настроение")),
      kcal:pNum(g(r, "Ккал")), p:pNum(g(r, "Белки")), f:pNum(g(r, "Жиры")), c:pNum(g(r, "Углеводы")), note:String(g(r, "Заметка")).trim(), bp:String(g(r, "Давление")).trim()});
  });
  return [...byD.values()].sort((a, b) => a.d.localeCompare(b.d));
}
const upsert = (rows, r) => { const i = rows.findIndex(x => x.d === r.d); if (i >= 0) rows[i] = r; else rows.push(r); rows.sort((a, b) => a.d.localeCompare(b.d)); return rows; };

/* ---------- Диск ---------- */
async function ensureSheet(tk){
  if (D.fileId){
    try { const r = await (await drive(`${DRV}/${D.fileId}?fields=id,trashed,webViewLink`, {}, tk)).json(); if (!r.trashed){ D.link = r.webViewLink || D.link; return D.fileId; } } catch(e) { if (e.status !== 404) throw e; }
    D.fileId = "";
  }
  const fid = await ensureFile(tk);
  const folder = (await (await drive(`${DRV}/${fid}?fields=parents`, {}, tk)).json()).parents[0];
  let id = await findOldest(`mimeType='${MIME}' and name='${SHEET}' and '${folder}' in parents and trashed=false`, tk);
  if (!id){
    const b = "wd" + Math.random().toString(36).slice(2);
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name:SHEET, mimeType:MIME, parents:[folder]})}\r\n--${b}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${toCsv(D.rows)}\r\n--${b}--`;
    id = (await (await drive("upload/drive/v3/files?uploadType=multipart&fields=id", {method:"POST", headers:{"Content-Type":"multipart/related; boundary=" + b}, body}, tk)).json()).id;
  }
  D.fileId = id; dsave();
  try { D.link = (await (await drive(`${DRV}/${id}?fields=webViewLink`, {}, tk)).json()).webViewLink || ""; dsave(); } catch(e) {}
  return id;
}
const readRemote = async (tk, id) => { const t = await (await drive(`${DRV}/${id}/export?mimeType=text/csv`, {}, tk)).text(); const h = (parseCsv(t)[0] || []).map(x => String(x).trim().toLowerCase()); return {rows:rowsFromCsv(t), full:h.includes("давление")}; };
const writeRemote = (tk, id, rows) => drive(`upload/drive/v3/files/${id}?uploadType=media`, {method:"PATCH", headers:{"Content-Type":"text/csv; charset=UTF-8"}, body:toCsv(rows)}, tk);

async function dSync(interactive){
  if (syncing){ again = true; return; }
  if (!navigator.onLine){ status = "Нет сети, показываю сохранённое"; render(); return; }
  syncing = true; status = "Синхронизирую…"; render();
  try {
    const tk = await getToken(interactive);
    const id = await ensureSheet(tk);
    const rr = await readRemote(tk, id); let rows = rr.rows, rewrite = !rr.full;
    if (rewrite) await writeRemote(tk, id, rows);
    if (D.pending.length){ D.pending.forEach(p => { if (p.del) rows = rows.filter(x => x.d !== p.d); else rows = upsert(rows, p); }); await writeRemote(tk, id, rows); D.pending = []; }
    D.rows = rows; dsave();
    status = "Синхронизировано в " + new Date().toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"});
  } catch(e) {
    status = e.message === "auth" ? "Нужно войти: нажми на кружок сверху" : e.message === "Failed to fetch" ? "Не удалось связаться с Google" : "Ошибка: " + e.message;
  } finally { syncing = false; if (again){ again = false; setTimeout(() => dSync(false), 300); } }
  render();
}
function change(r, del){
  if (del){ D.rows = D.rows.filter(x => x.d !== r.d); D.pending.push({d:r.d, del:true}); }
  else { D.rows = upsert([...D.rows], r); D.pending.push(r); }
  dsave(); render(); if (tokenValid()) dSync(false); else { status = "Сохранено на устройстве, отправлю в таблицу после входа"; render(); }
}

/* ---------- давление: несколько измерений в одной ячейке ---------- */
function bpList(s){
  return String(s || "").split(/[;\n]+/).map(t => t.trim()).filter(Boolean).map(t => {
    const m = t.match(/(\d{2,3})\s*[\/\\]\s*(\d{2,3})/); if (!m) return null;
    const tt = t.match(/(\d{1,2})[:.](\d{2})(?!\s*[\/\\])/), pl = t.match(/(?:пульс|п|p|pulse)\s*[:=]?\s*(\d{2,3})/i);
    return {t:tt ? String(+tt[1]).padStart(2, "0") + ":" + tt[2] : "", s:+m[1], d:+m[2], p:pl ? +pl[1] : null};
  }).filter(Boolean);
}
const bpAvg = s => { const a = bpList(s); return a.length ? {s:Math.round(avg(a.map(x => x.s))), d:Math.round(avg(a.map(x => x.d))), n:a.length} : null; };

/* ---------- расчёты ---------- */
const tm = s => { const m = String(s || "").match(/^(\d{2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; };
function sleepOf(i, rows){
  const r = rows[i], prev = rows[i - 1]; if (!prev || !r.up || !prev.bed) return null;
  const dayGap = (new Date(r.d) - new Date(prev.d)) / 864e5; if (dayGap !== 1) return null;
  let b = tm(prev.bed), w = tm(r.up); if (b === null || w === null) return null;
  if (b < 720) b += 1440; const h = (1440 + w - b) / 60; return h >= 2 && h <= 14 ? Math.round(h * 10) / 10 : null;
}
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
function insights(rows){
  const out = [], sl = rows.map((r, i) => ({r, s:sleepOf(i, rows)})).filter(x => x.s !== null);
  const sc = r => avg([r.feel, r.energy, r.mood].filter(v => v !== ""));
  const grp = (f) => { const a = sl.filter(x => f(x)).map(x => sc(x.r)).filter(v => v !== null), b = sl.filter(x => !f(x)).map(x => sc(x.r)).filter(v => v !== null); return [a, b]; };
  const [lo, hi] = grp(x => x.s < 7);
  if (lo.length >= 3 && hi.length >= 3) out.push(`После сна меньше 7 ч среднее самочувствие ${avg(lo).toFixed(1)} против ${avg(hi).toFixed(1)} после 7 ч и больше (дней: ${lo.length} и ${hi.length}).`);
  const late = rows.map((r, i) => ({r, n:rows[i + 1]})).filter(x => x.n && tm(x.r.bed) !== null && sc(x.n) !== null);
  const L = late.filter(x => { const b = tm(x.r.bed); return b >= 60 && b < 600; }).map(x => sc(x.n)), E = late.filter(x => { const b = tm(x.r.bed); return !(b >= 60 && b < 600); }).map(x => sc(x.n));
  if (L.length >= 3 && E.length >= 3) out.push(`Если отбой после часа ночи, на следующий день в среднем ${avg(L).toFixed(1)}, иначе ${avg(E).toFixed(1)}.`);
  return out;
}
function spark(vals, lo, hi, color, extra){
  if (extra) return `<div style="position:relative">${spark(vals, lo, hi, color)}<div style="position:absolute;inset:0">${spark(extra, lo, hi, "#e0699b")}</div></div>`;
  const W = 300, H = 56, n = vals.length; if (!n) return "";
  const x = i => n === 1 ? W / 2 : 6 + i * (W - 12) / (n - 1), y = v => H - 6 - (v - lo) / (hi - lo || 1) * (H - 12);
  let d = "", pen = false, dots = "";
  vals.forEach((v, i) => { if (v === null){ pen = false; return; } d += (pen ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1) + " "; pen = true; dots += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.4" fill="${color}"/>`; });
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:56px"><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${dots}</svg>`;
}

/* ---------- стили ---------- */
const css = document.createElement("style");
css.textContent = `
#diary{flex:1;min-height:0;overflow-y:auto;padding:4px 16px 24px;-webkit-overflow-scrolling:touch}
#diary .dtop{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0 6px}
#diary .dst{color:var(--muted);font-size:13px;margin:2px 0 10px}
.dbtn{border:2px solid var(--line);background:var(--surface);color:var(--ink);border-radius:10px;padding:7px 12px;font-weight:600;font-size:14px;text-decoration:none;display:inline-flex;align-items:center;transition:background-color .18s,border-color .18s,transform .1s}
.dbtn:active{transform:scale(.95)}
.dbtn.pri{background:linear-gradient(var(--surface),var(--surface)) padding-box,var(--stroke) border-box;border-color:transparent;font-weight:700}
.dcharts{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:8px 0 12px}
.dch{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:10px 12px}
.dch .h{display:flex;justify-content:space-between;gap:6px;font-size:12.5px;color:var(--muted)}.dch .h b{color:var(--ink);white-space:nowrap}.dch .h span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dins{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:10px 12px;margin:0 0 12px;font-size:14px;line-height:1.4}
.dins p{margin:4px 0}
.dlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.dday{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:10px 12px;cursor:pointer;display:flex;flex-direction:column;gap:6px;text-align:left;color:var(--ink);font:inherit}
.dday .dd{font-weight:700;display:flex;justify-content:space-between}.dday .dd span{color:var(--muted);font-weight:500;font-size:13px}
.dday .chips{display:flex;flex-wrap:wrap;gap:5px}
.dchip{border-radius:999px;padding:1px 9px;font-size:12.5px;background:var(--bg);color:var(--muted)}
.dday .nt{font-size:13px;color:var(--muted);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.drow5{display:flex;gap:6px}.drow5 button{flex:1;border:2px solid var(--line);background:var(--surface);color:var(--ink);border-radius:10px;padding:8px 0;font-size:16px;font-weight:700}
.drow5 button.on{background:linear-gradient(var(--surface),var(--surface)) padding-box,var(--stroke) border-box;border-color:transparent}
.dgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.dgrid>*{min-width:0}
.dgem{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:2px 12px;margin:0 0 12px}
.dgem summary{cursor:pointer;padding:10px 0;font-weight:600;font-size:14px;list-style:none}.dgem summary::-webkit-details-marker{display:none}
.dgem[open] summary{border-bottom:1px solid var(--line)}
.dgi{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}.dgi:last-child{border-bottom:0}
.dgi .dbtn{flex:none;min-width:132px;justify-content:center}.dgi p{margin:0;font-size:13px;color:var(--muted);line-height:1.35}
`;
document.head.appendChild(css);

/* ---------- экран ---------- */
const GEM = `Ты ведёшь мой дневник дня. На моём Google Диске, в папке wikivazr, есть Google-таблица «Дневник». Колонки по порядку: Дата | Подъём | Отбой | Самочувствие | Энергия | Настроение | Ккал | Белки | Жиры | Углеводы | Заметка | Давление. Одна строка = один день.

Правила:
- Ничего не удаляй и не переименовывай. Первую строку с заголовками не трогай. Чужие дни не меняй.
- Когда я пишу «итог дня» (или рассказываю, как прошёл день), найди строку за сегодня (дата в формате ГГГГ-ММ-ДД). Нет строки — добавь новую в конец таблицы. Есть — обнови только те ячейки, о которых я сказал.
- Подъём и Отбой — время ЧЧ:ММ. Отбой — во сколько я ложусь спать сегодня ночью (если после полуночи, пиши как есть, например 00:30).
- Самочувствие, Энергия, Настроение — целые числа от 1 до 5.
- Ккал, Белки, Жиры, Углеводы — итог за день из твоих подсчётов еды, только числа без единиц.
- Заметка — одна короткая фраза.
- Давление я мерю в случайное время несколько раз за день и могу сказать об этом в любой момент, не только в «итоге дня». Каждое измерение — это текст «ЧЧ:ММ верхнее/нижнее пульс N», например «08:30 125/80 пульс 72». Если время не назвал, поставь текущее. Измерения за день лежат в ОДНОЙ ячейке «Давление» строки за сегодня через «; », например: 08:30 125/80 пульс 72; 14:10 130/85 пульс 80. Новое измерение ДОБАВЛЯЙ в конец ячейки, старые не стирай и не меняй. Если строки за сегодня ещё нет, создай её только с датой и этим измерением.
- Чего я не говорил — оставь пустым, не выдумывай.
- После записи ответь одной строкой, что внёс. Если записать в таблицу не вышло, не повторяй попытки: выведи строку для вставки в приложение в таком виде:
ГГГГ-ММ-ДД | подъём | отбой | самочувствие | энергия | настроение | ккал | Б | Ж | У | заметка | давление`;

function render(){
  const root = q$("#diary"); if (!root) return;
  const rows = D.rows, last = rows.slice(-30);
  const sl = last.map(r => { const i = rows.indexOf(r); return sleepOf(i, rows); });
  const chart = (title, vals, lo, hi, color, unit, extra) => { const v = vals.filter(x => x !== null && x !== ""); const a = avg(v); const ex = extra ? extra.map(x => x === "" ? null : x) : null;
    const hv = unit === "bp" ? (() => { const e = extra.filter(x => x !== null); return a === null ? "—" : Math.round(a) + "/" + Math.round(avg(e)) + " ср."; })() : a === null ? "—" : a.toFixed(unit === "ккал" ? 0 : 1) + " ср.";
    return `<div class="dch"><div class="h"><span>${title}</span><b>${hv}</b></div>${spark(vals.map(x => x === "" ? null : x), lo, hi, color, ex)}</div>`; };
  const bps = last.map(r => bpAvg(r.bp));
  const ins = insights(rows);
  root.innerHTML = `
    <div class="dtop"><button class="dbtn pri" type="button" data-a="add">+ Добавить день или давление</button><button class="dbtn" type="button" data-a="sync" aria-label="Обновить из таблицы" title="Обновить из таблицы">↻</button></div>
    <div class="dst">${esc(status)}</div>
    <details class="dgem"><summary>Gemini и таблица ▾</summary>
      <div class="dgi"><button class="dbtn" type="button" data-a="gem">Копировать инструкцию</button><p>Текст для твоего Gem: что писать в таблицу и в каком виде. Вставь один раз в настройки бота.</p></div>
      <div class="dgi"><button class="dbtn" type="button" data-a="paste">Вставить от бота</button><p>Если бот не смог записать в таблицу сам и выдал строку, вставь её сюда.</p></div>
      <div class="dgi"><button class="dbtn" type="button" data-a="week">Копировать 7 дней</button><p>Последняя неделя текстом. Вставь боту в новый чат, если ему нужна история.</p></div>
      ${D.link ? `<div class="dgi"><a class="dbtn" href="${esc(D.link)}" target="_blank" rel="noopener noreferrer">Открыть таблицу ↗</a><p>Сама Google-таблица на твоём Диске.</p></div>` : ""}
    </details>
    ${rows.length ? `<div class="dcharts">${chart("Сон, ч", sl, 3, 11, "#7b8cff", "ч")}${chart("Самочувствие", last.map(r => r.feel), 1, 5, "#3fbf8a", "")}${chart("Энергия", last.map(r => r.energy), 1, 5, "#f2a93b", "")}${chart("Настроение", last.map(r => r.mood), 1, 5, "#e0699b", "")}${bps.some(Boolean) ? chart("Давление", bps.map(b => b ? b.s : null), 50, 180, "#e5484d", "bp", bps.map(b => b ? b.d : null)) : ""}${chart("Ккал", last.map(r => r.kcal), 0, Math.max(3000, ...last.map(r => +r.kcal || 0)), "#a779e8", "ккал")}</div>
    ${ins.length ? `<div class="dins"><b>Закономерности</b>${ins.map(t => `<p>${esc(t)}</p>`).join("")}</div>` : (rows.length < 10 ? `<div class="dins">Закономерности появятся, когда наберётся хотя бы 10 дней со сном и оценками.</div>` : "")}
    <div class="dlist">${[...rows].reverse().map(r => { const i = rows.indexOf(r), s = sleepOf(i, rows);
      return `<button class="dday" type="button" data-d="${r.d}"><div class="dd">${fmtD(r.d)} <span>${wd(r.d)}${r.up || r.bed ? " · " + (r.up || "?") + " – " + (r.bed || "?") : ""}</span></div>
      <div class="chips">${s !== null ? `<span class="dchip">сон ${s} ч</span>` : ""}${r.feel !== "" ? `<span class="dchip">самочув. ${r.feel}</span>` : ""}${r.energy !== "" ? `<span class="dchip">энергия ${r.energy}</span>` : ""}${r.mood !== "" ? `<span class="dchip">настр. ${r.mood}</span>` : ""}${bpAvg(r.bp) ? `<span class="dchip">АД ${bpAvg(r.bp).s}/${bpAvg(r.bp).d}${bpAvg(r.bp).n > 1 ? " ×" + bpAvg(r.bp).n : ""}</span>` : ""}${r.kcal !== "" ? `<span class="dchip">${Math.round(r.kcal)} ккал${r.p !== "" ? ` · Б${Math.round(r.p)} Ж${Math.round(r.f || 0)} У${Math.round(r.c || 0)}` : ""}</span>` : ""}</div>${r.note ? `<div class="nt">${esc(r.note)}</div>` : ""}</button>`; }).join("")}</div>`
    : `<div class="dins">Пока пусто. Нажми «Инструкция для Gem», вставь её в своего бота, а в конце дня напиши ему «итог дня». Или добавь день вручную.</div>`}`;
}

const row5 = (name, v) => `<div class="drow5" data-n="${name}">${[1,2,3,4,5].map(n => `<button type="button" data-v="${n}" class="${+v === n ? "on" : ""}">${n}</button>`).join("")}</div>`;
function openForm(r0){
  const r = {d:today(), up:"", bed:"", feel:"", energy:"", mood:"", kcal:"", p:"", f:"", c:"", note:"", bp:"", ...(r0 || {})}, isNew = !r0;
  openOverlay(`<h2>${isNew ? "Новый день" : "День " + fmtD(r.d)}</h2>
    <div class="dgrid"><div><label for="fD">Дата</label><input id="fD" type="date" value="${r.d}"></div><div></div>
    <div><label for="fUp">Подъём</label><input id="fUp" type="time" value="${r.up}"></div><div><label for="fBed">Отбой (вечером)</label><input id="fBed" type="time" value="${r.bed}"></div></div>
    <div><label>Самочувствие</label>${row5("feel", r.feel)}</div><div><label>Энергия</label>${row5("energy", r.energy)}</div><div><label>Настроение</label>${row5("mood", r.mood)}</div>
    <div class="dgrid"><div><label for="fK">Ккал</label><input id="fK" inputmode="decimal" value="${r.kcal}"></div><div><label for="fP">Белки</label><input id="fP" inputmode="decimal" value="${r.p}"></div>
    <div><label for="fF">Жиры</label><input id="fF" inputmode="decimal" value="${r.f}"></div><div><label for="fC">Углеводы</label><input id="fC" inputmode="decimal" value="${r.c}"></div></div>
    <div><label for="fBP">Давление (измерения через «;»)</label><textarea id="fBP" style="min-height:70px" placeholder="08:30 125/80 пульс 72; 14:10 130/85 пульс 80">${esc(r.bp)}</textarea>
    <div class="dgrid" style="grid-template-columns:1fr 1fr 1fr auto;align-items:end;margin-top:6px"><div><label for="bS">Верх.</label><input id="bS" inputmode="numeric"></div><div><label for="bD">Нижн.</label><input id="bD" inputmode="numeric"></div><div><label for="bPl">Пульс</label><input id="bPl" inputmode="numeric"></div><button class="btn sec small" type="button" id="bAdd">+ Измерение</button></div></div>
    <div><label for="fN">Заметка</label><textarea id="fN">${esc(r.note)}</textarea></div>
    <div class="actions">${isNew ? "" : `<button class="btn del" type="button" id="fDel">Удалить</button>`}<button class="btn sec" type="button" id="fCancel">Отмена</button><button class="btn" type="button" id="fSave">Сохранить</button></div>`);
  const vals = {feel:r.feel, energy:r.energy, mood:r.mood};
  const sh = q$("#sheet");
  sh.onclick = e => { const b = e.target.closest(".drow5 button"); if (!b) return; const n = b.parentElement.dataset.n, v = +b.dataset.v; vals[n] = vals[n] === v ? "" : v; [...b.parentElement.children].forEach(x => x.classList.toggle("on", +x.dataset.v === vals[n])); };
  q$("#bAdd").onclick = () => {
    const sy = pNum(q$("#bS").value), di = pNum(q$("#bD").value); if (sy === "" || di === ""){ toast("Впиши верхнее и нижнее"); return; }
    const pl = pNum(q$("#bPl").value), now = new Date(), tt = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    const t = q$("#fBP"); t.value = (t.value.trim() ? t.value.trim().replace(/;?$/, ";") + " " : "") + `${tt} ${sy}/${di}${pl !== "" ? " пульс " + pl : ""}`;
    q$("#bS").value = q$("#bD").value = q$("#bPl").value = "";
  };
  q$("#fCancel").onclick = closeOverlay;
  if (q$("#fDel")) q$("#fDel").onclick = () => { if (confirm("Удалить этот день?")){ closeOverlay(); change(r, true); } };
  q$("#fSave").onclick = () => {
    const n = id => pNum(q$(id).value), d = q$("#fD").value || today();
    const nr = {d, up:q$("#fUp").value, bed:q$("#fBed").value, feel:vals.feel, energy:vals.energy, mood:vals.mood, kcal:n("#fK"), p:n("#fP"), f:n("#fF"), c:n("#fC"), note:q$("#fN").value.trim(), bp:q$("#fBP").value.trim()};
    closeOverlay(); if (r0 && r0.d !== d) change(r0, true); change(nr);
  };
}
function openPaste(){
  openOverlay(`<h2>Вставить строку из Gem</h2><p style="color:var(--muted);font-size:14px;margin:0 0 8px">Формат: ГГГГ-ММ-ДД | подъём | отбой | самочувствие | энергия | настроение | ккал | Б | Ж | У | заметка | давление. Можно несколько строк.</p>
    <textarea id="pT" style="min-height:140px"></textarea><div class="actions"><button class="btn sec" type="button" id="pC">Отмена</button><button class="btn" type="button" id="pOk">Добавить</button></div>`);
  q$("#pC").onclick = closeOverlay;
  q$("#pOk").onclick = () => {
    const lines = q$("#pT").value.split("\n").map(x => x.trim()).filter(x => x.includes("|")); let n = 0;
    lines.forEach(l => { const p = l.split("|").map(x => x.trim()), d = pDate(p[0]); if (!d) return;
      change({d, up:pTime(p[1]), bed:pTime(p[2]), feel:p5(p[3]), energy:p5(p[4]), mood:p5(p[5]), kcal:pNum(p[6]), p:pNum(p[7]), f:pNum(p[8]), c:pNum(p[9]), note:(p[10] || ""), bp:(p[11] || "")}); n++; });
    closeOverlay(); toast(n ? "Добавлено дней: " + n : "Не нашёл ни одной строки в нужном формате");
  };
}
const copy = async (t, ok) => { try { await navigator.clipboard.writeText(t); toast(ok); } catch(e) { toast("Не удалось скопировать"); } };
function weekText(){
  const rows = D.rows.slice(-7); if (!rows.length) return "Записей пока нет.";
  return "Последние дни (ГГГГ-ММ-ДД | подъём | отбой | самочувствие | энергия | настроение | ккал | Б | Ж | У | заметка | давление):\n" + rows.map(r => [r.d, r.up, r.bed, r.feel, r.energy, r.mood, r.kcal, r.p, r.f, r.c, r.note, r.bp].join(" | ")).join("\n");
}
document.addEventListener("click", e => {
  const root = q$("#diary"); if (!root || !root.contains(e.target)) return;
  const a = e.target.closest("[data-a]"), d = e.target.closest("[data-d]");
  if (d){ openForm(D.rows.find(r => r.d === d.dataset.d)); return; }
  if (!a) return;
  const k = a.dataset.a;
  if (k === "add") openForm(); else if (k === "paste") openPaste();
  else if (k === "sync"){ if (tokenValid()) dSync(false); else dSync(true); }
  else if (k === "gem") copy(GEM, "Инструкция скопирована, вставь её в Gem");
  else if (k === "week") copy(weekText(), "Скопировано");
});

window.Diary = {
  render,
  open(){ render(); if (tokenValid()) dSync(false); else { status = D.rows.length ? "Нужно войти: нажми на кружок сверху, чтобы обновить с Диска" : "Нужно войти в Google: нажми на кружок сверху"; render(); } },
  sync(){ if (tokenValid()) dSync(false); }
};
if (typeof ui !== "undefined" && ui.list === "diary"){ render(); if (tokenValid()) dSync(false); }
})();
