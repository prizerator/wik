"use strict";
/* База wikivazr = папка wikivazr на твоём Диске. В ней по одной Google-таблице на каждый раздел
   (Смотреть, Планы, Заметки, Хотелки, Рецепты, Дневник). Одна строка = одна запись. Приложение и Gemini пишут в одни и те же строки.
   Картинки (постеры) лежат отдельно в posters.json, их в таблице нет. В репозитории только этот код, никаких данных. */
(function(){
const SK = "wiki-db", PNAME = "posters.json", DRV = "drive/v3/files", MIME = "application/vnd.google-apps.spreadsheet";
let S = {mt:{}, sheets:{}, folder:"", pId:"", base:{}, pos:{}, status:"", migrated:false};
try { const v = JSON.parse(localStorage.getItem(SK)); if (v) S = {mt:v.mt || {}, sheets:v.sheets || {}, folder:v.folder || "", pId:v.pId || "", base:v.base || {}, pos:v.pos || {}, status:v.status || "", migrated:!!v.migrated, legacyDone:!!v.legacyDone}; } catch(e) {}
const ssave = () => { try { localStorage.setItem(SK, JSON.stringify(S)); } catch(e) {} };
const norm = s => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
let busy = false, again = false, bad = [];

/* ---------- разбор значений ---------- */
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
const nstr = s => { if (s === "" || s == null) return ""; const n = parseFloat(String(s).replace(",", ".").replace(/[^\d.\-]/g, "")); return isFinite(n) ? String(n) : ""; };
const n5 = s => { const n = parseFloat(String(s ?? "").replace(",", ".")); return isFinite(n) && n >= 1 ? String(Math.min(5, Math.round(n))) : ""; };
const yes = v => ["да","1","true","yes","+","✓","♥","избранное"].includes(norm(v));
const hash = s => { let h = 5381; s = String(s || ""); for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h) + ":" + s.length; };

/* ---------- запись <-> строка таблицы ---------- */
const ALIAS = {diary:["Дневник"], plans:["wikivazr Затеи"], notes:["wikivazr Мысли"]};
const TN = c => "wikivazr " + c.name;
const SECS = () => LISTS.filter(l => !l.view || l.id === "diary");
const DONE = ["готово","сделано","куплено","просмотрено","прочитано","done","выполнено"], NOW = ["сейчас","смотрю","делаю","читаю"];
function colsOf(c){
  if (c.id === "diary") return ["Дата","Подъём","Отбой","Самочувствие","Энергия","Настроение","Еда","Ккал","Белки","Жиры","Углеводы","Давление","Заметка","Удалить","ID","Создано"];
  const a = ["Название"];
  if (c.st.length > 1) a.push("Статус");
  if (c.types) a.push("Тип");
  if (c.recipe) a.push("Ингредиенты");
  if (c.rating || c.okRate) a.push("Оценка");
  if (c.rating) a.push("Избранное");
  if (c.price) a.push("Цена");
  if (c.link) a.push("Ссылка");
  if (c.due) a.push("Срок");
  return a.concat(["Заметка","Удалить","ID","Создано"]);
}
const blank = () => ({title:"", st:"want", types:"", note:"", ing:"", rating:"", fav:"", price:"", link:"", due:"", d:"", up:"", bed:"", feel:"", energy:"", mood:"", food:"", kcal:"", p:"", f:"", c:"", bp:""});
function fItem(it){
  const c = SECS().find(l => l.id === it.list); if (!c) return null;
  const f = blank(); f.note = String(it.note || "").trim();
  if (c.id === "diary"){
    f.d = pDate(it.d); f.up = pTime(it.up); f.bed = pTime(it.bed); f.feel = n5(it.feel); f.energy = n5(it.energy); f.mood = n5(it.mood); f.food = String(it.food || "").trim();
    f.kcal = nstr(it.kcal); f.p = nstr(it.p); f.f = nstr(it.f); f.c = nstr(it.c); f.bp = String(it.bp || "").trim(); return f;
  }
  f.title = String(it.title || "").trim();
  if (c.st.length > 1) f.st = it.status === "done" ? "done" : (it.now && c.now ? "now" : "want");
  if (c.types) f.types = [...(it.types || [])].map(norm).filter(Boolean).sort().join(",");
  if (c.recipe) f.ing = String(it.ing || "").trim();
  if (c.rating || c.okRate) f.rating = it.rating ? String(it.rating) : "";
  if (c.rating) f.fav = it.fav ? "1" : "";
  if (c.price) f.price = String(it.price || "").trim();
  if (c.link) f.link = String(it.link || "").trim();
  if (c.due) f.due = pDate(it.due);
  return f;
}
function fRow(cells, idx, c){
  const g = k => String(cells[idx[norm(k)]] ?? "").trim();
  const f = blank(); f.note = g("Заметка");
  if (c.id === "diary"){
    f.d = pDate(g("Дата")); f.up = pTime(g("Подъём")); f.bed = pTime(g("Отбой")); f.feel = n5(g("Самочувствие")); f.energy = n5(g("Энергия")); f.mood = n5(g("Настроение")); f.food = g("Еда");
    f.kcal = nstr(g("Ккал")); f.p = nstr(g("Белки")); f.f = nstr(g("Жиры")); f.c = nstr(g("Углеводы")); f.bp = g("Давление"); return f;
  }
  f.title = g("Название");
  const st = norm(g("Статус"));
  if (c.st.length > 1){ if (DONE.includes(st) || st === norm(c.st[1].label)) f.st = "done"; else if (c.now && NOW.includes(st)) f.st = "now"; }
  if (c.types) f.types = g("Тип").split(/[,;]/).map(norm).filter(Boolean).sort().join(",");
  if (c.recipe) f.ing = g("Ингредиенты");
  if (c.rating || c.okRate) f.rating = n5(g("Оценка"));
  if (c.rating) f.fav = yes(g("Избранное")) ? "1" : "";
  if (c.price) f.price = g("Цена");
  if (c.link) f.link = g("Ссылка");
  if (c.due) f.due = pDate(g("Срок"));
  return f;
}
const sigOf = f => JSON.stringify(f);
function applyF(it, f, c){
  it.list = c.id; it.note = f.note;
  if (c.id === "diary"){ Object.assign(it, {title:"", d:f.d, up:f.up, bed:f.bed, feel:f.feel, energy:f.energy, mood:f.mood, food:f.food, kcal:f.kcal, p:f.p, f:f.f, c:f.c, bp:f.bp}); }
  else {
    it.title = f.title;
    if (c.st.length > 1){ it.status = f.st === "done" ? "done" : "want"; it.now = f.st === "now"; }
    if (c.types) it.types = f.types ? f.types.split(",") : [];
    if (c.recipe) it.ing = f.ing;
    if (c.rating || c.okRate) it.rating = f.rating ? +f.rating : 0;
    if (c.rating) it.fav = !!f.fav;
    if (c.price) it.price = f.price;
    if (c.link) it.link = f.link;
    if (c.due) it.due = f.due;
  }
  it.updated = Date.now();
}
function rowOf(it, f, c){
  const label = f.st === "done" ? c.st[1].label.toLowerCase() : f.st === "now" ? "сейчас" : (c.st.length > 1 ? c.st[0].label.toLowerCase() : "");
  const m = {"Название":f.title, "Статус":label, "Тип":c.types ? [...(it.types || [])].join(", ") : "", "Ингредиенты":f.ing, "Оценка":f.rating, "Избранное":f.fav ? "да" : "", "Цена":f.price, "Ссылка":f.link, "Срок":f.due,
    "Дата":f.d, "Подъём":f.up, "Отбой":f.bed, "Самочувствие":f.feel, "Энергия":f.energy, "Настроение":f.mood, "Еда":f.food, "Ккал":f.kcal, "Белки":f.p, "Жиры":f.f, "Углеводы":f.c, "Давление":f.bp, "Заметка":f.note, "Удалить":"", "ID":it.id, "Создано":it.created || ""};
  return colsOf(c).map(k => m[k] ?? "");
}

/* ---------- Диск ---------- */
async function folderOf(tk){ if (S.folder) return S.folder; const fid = await ensureFile(tk); S.folder = (await (await drive(`${DRV}/${fid}?fields=parents`, {}, tk)).json()).parents[0]; ssave(); return S.folder; }
const readCsv = async (tk, id) => parseCsv(await (await drive(`${DRV}/${id}/export?mimeType=text/csv`, {}, tk)).text());
async function createSheet(tk, folder, name, rows){
  const b = "wb" + Math.random().toString(36).slice(2);
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name, mimeType:MIME, parents:[folder]})}\r\n--${b}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${toCsv(rows)}\r\n--${b}--`;
  return (await (await drive("upload/drive/v3/files?uploadType=multipart&fields=id", {method:"POST", headers:{"Content-Type":"multipart/related; boundary=" + b}, body}, tk)).json()).id;
}
const trashFile = (tk, id) => drive(`${DRV}/${id}`, {method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({trashed:true})}, tk);

async function listMeta(tk){
  const folder = await folderOf(tk), m = {};
  const r = await (await drive(`${DRV}?q=${encodeURIComponent(`'${folder}' in parents and trashed=false`)}&pageSize=200&fields=files(id,modifiedTime)`, {}, tk)).json();
  (r.files || []).forEach(f => { m[f.id] = f.modifiedTime || ""; }); return m;
}
const dirty = c => items.some(i => i.list === c.id && (i.deleted ? S.base[i.id] !== undefined : (fItem(i) && sigOf(fItem(i)) !== S.base[i.id])));

async function ensureSheet(tk, c, meta){
  const cur = S.sheets[c.id];
  if (cur){
    if (meta && meta[cur] !== undefined) return cur;
    if (!meta){ try { const r = await (await drive(`${DRV}/${cur}?fields=id,trashed`, {}, tk)).json(); if (!r.trashed) return cur; } catch(e) { if (e.status !== 404) throw e; } }
    delete S.sheets[c.id];
  }
  const folder = await folderOf(tk);
  const nm = TN(c);
  let id = await findOldest(`mimeType='${MIME}' and name='${nm}' and '${folder}' in parents and trashed=false`, tk);
  for (const alias of (ALIAS[c.id] || [])){ // таблица со старым названием (раздел переименован) становится этой
    if (id) break;
    id = await findOldest(`mimeType='${MIME}' and name='${alias}' and '${folder}' in parents and trashed=false`, tk);
    if (id) await drive(`${DRV}/${id}`, {method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name:nm})}, tk);
  }
  if (!id){
    const rows = items.filter(i => !i.deleted && i.list === c.id && fItem(i)).sort((a, b) => String(a.created).localeCompare(String(b.created))).map(i => rowOf(i, fItem(i), c));
    id = await createSheet(tk, folder, nm, [colsOf(c), ...rows]);
  }
  S.sheets[c.id] = id; ssave(); return id;
}

async function postersSync(tk, live, meta){
  if (S.pId && meta && meta[S.pId] !== undefined && meta[S.pId] === S.mt[S.pId] && live.every(it => S.pos[it.id] === hash(it.poster || ""))) return;
  if (!S.pId){
    const folder = await folderOf(tk);
    S.pId = await findOldest(`name='${PNAME}' and '${folder}' in parents and trashed=false`, tk);
    if (!S.pId){ const mp = multipart({name:PNAME, parents:[folder], mimeType:"application/json"}, "{}"); S.pId = (await (await drive("upload/drive/v3/files?uploadType=multipart&fields=id", {method:"POST", headers:{"Content-Type":mp.type}, body:mp.body}, tk)).json()).id; }
    ssave();
  }
  let P = {}; try { const j = await (await drive(`${DRV}/${S.pId}?alt=media`, {}, tk)).json(); if (j && typeof j === "object" && !Array.isArray(j)) P = j; } catch(e) { if (e.status) throw e; }
  let ch = false; const ids = new Set(live.map(i => i.id));
  live.forEach(it => {
    const lp = it.poster || "", rp = P[it.id] || "", bp = S.pos[it.id];
    if (lp !== rp){
      const localChanged = bp === undefined ? lp !== "" : hash(lp) !== bp;
      if (localChanged){ if (lp) P[it.id] = lp; else delete P[it.id]; ch = true; } else it.poster = rp;
    }
    S.pos[it.id] = hash(it.poster || "");
  });
  Object.keys(P).forEach(k => { if (!ids.has(k)){ delete P[k]; ch = true; } });
  if (ch){ const r = await (await drive(`upload/drive/v3/files/${S.pId}?uploadType=media&fields=id,modifiedTime`, {method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify(P)}, tk)).json(); S.mt[S.pId] = r.modifiedTime || ""; }
  else if (meta && meta[S.pId]) S.mt[S.pId] = meta[S.pId];
}

/* ---------- синхронизация одной таблицы-раздела ---------- */
async function syncSec(tk, c, meta){
  const cur = S.sheets[c.id];
  if (cur && meta[cur] !== undefined && meta[cur] === S.mt[cur] && !dirty(c)) return; // ни здесь, ни в таблице ничего не менялось
  const cols = colsOf(c), fileId = await ensureSheet(tk, c, meta);
  const raw0 = await readCsv(tk, fileId);
  const mkIdx = h => { const o = {}; (h || []).map(norm).forEach((x, i) => { if (!(x in o)) o[x] = i; }); return o; };
  const idx = mkIdx(raw0[0]);
  let need = !cols.every(k => norm(k) in idx);
  const rows = raw0.slice(1).filter(r => r.some(v => String(v).trim())).map(cells => ({cells, f:fRow(cells, idx, c), id:String(cells[idx["id"]] ?? "").trim(), del:yes(cells[idx["удалить"]])}));
  if (c.id === "diary"){ // дубли за один день сливаем
    const byDate = new Map();
    rows.forEach(r => { if (!r.f.d || r.del) return; if (!byDate.has(r.f.d)) byDate.set(r.f.d, []); byDate.get(r.f.d).push(r); });
    byDate.forEach(g => { if (g.length < 2) return; g.sort((a, b) => (b.id ? 1 : 0) - (a.id ? 1 : 0)); const m = g[0]; need = true;
      g.slice(1).forEach(o => { Object.keys(m.f).forEach(k => { if (!m.f[k]) m.f[k] = o.f[k]; else if (k === "bp" && o.f.bp && o.f.bp !== m.f.bp) m.f.bp += "; " + o.f.bp; else if (k === "note" && o.f.note && o.f.note !== m.f.note) m.f.note += " / " + o.f.note; }); o.dup = true; }); });
  }
  const mine = items.filter(i => i.list === c.id), byId = new Map(mine.map(i => [i.id, i])), seen = new Set(), final = [], raw = [];
  for (const r of rows){
    if (r.dup){ const x = r.id && byId.get(r.id); if (x){ x.deleted = true; x.updated = Date.now(); seen.add(x.id); } continue; }
    const empty = c.id === "diary" ? !r.f.d : !r.f.title;
    if (empty && !r.del){ raw.push(r.cells); continue; }
    let it = r.id ? byId.get(r.id) : null;
    if (r.del){ if (it && !it.deleted){ it.deleted = true; it.updated = Date.now(); } if (it) seen.add(it.id); need = true; continue; }
    if (!it){
      it = {id:r.id || newId(), list:c.id, title:"", note:"", status:"want", now:false, poster:"", types:[], created:new Date().toISOString(), rating:0};
      applyF(it, r.f, c); items.push(it); byId.set(it.id, it); seen.add(it.id); final.push(it); if (!r.id) need = true; continue;
    }
    seen.add(it.id);
    if (it.deleted){ need = true; continue; }
    const sR = sigOf(r.f), sB = S.base[it.id], sL = sigOf(fItem(it));
    if (sB === undefined){ if (sR !== sL) applyF(it, r.f, c); }
    else if (sR !== sB && sL === sB) applyF(it, r.f, c);
    else if (sL !== sB && sR === sB) need = true;
    else if (sL !== sB && sR !== sB && sL !== sR) need = true;
    final.push(it);
  }
  mine.filter(i => !seen.has(i.id) && !i.deleted && fItem(i)).sort((a, b) => String(a.created).localeCompare(String(b.created))).forEach(it => {
    final.push(it); need = true; // строки нет в таблице (её могли перезаписать): возвращаем, удаление только через «Удалить = да»
  });
  if (need){
    const fresh = await readCsv(tk, fileId), fi = mkIdx(fresh[0]), had = new Set(raw0.slice(1).map(r => r.join("\u0001")));
    const re = (cells, ix) => cols.map(k => String(cells[ix[norm(k)]] ?? ""));
    const extra = fresh.slice(1).filter(r => r.some(v => String(v).trim()) && !had.has(r.join("\u0001"))).map(r => re(r, fi));
    const out = final.map(it => rowOf(it, fItem(it), c));
    const up = await (await drive(`upload/drive/v3/files/${fileId}?uploadType=media&fields=id,modifiedTime`, {method:"PATCH", headers:{"Content-Type":"text/csv; charset=UTF-8"}, body:toCsv([cols, ...out, ...raw.map(r => re(r, idx)), ...extra])}, tk)).json(); S.mt[fileId] = up.modifiedTime || "";
    if (extra.length) again = true;
    const back = (await readCsv(tk, fileId)).slice(1).filter(r => r.some(v => String(v).trim())).length; // проверяем, что таблица действительно приняла строки
    if (back < out.length + raw.length + extra.length) bad.push(`«${TN(c)}»: записано ${back} из ${out.length + raw.length + extra.length}`);
  }
  if (!need && meta[fileId]) S.mt[fileId] = meta[fileId];
  final.forEach(it => { S.base[it.id] = sigOf(fItem(it)); });
  mine.filter(i => i.deleted).forEach(i => { delete S.base[i.id]; });
}

/* таблицы старой версии (названия без «wikivazr»): забираем из них строки и убираем в корзину */
async function absorbLegacy(tk){
  const folder = await folderOf(tk);
  for (const c of SECS()){
    if (c.id === "diary") continue;
    for (let n = 0; n < 5; n++){
      const lid = await findOldest(`mimeType='${MIME}' and name='${c.name}' and '${folder}' in parents and trashed=false`, tk); if (!lid) break;
      const rows = await readCsv(tk, lid), idx = {}; (rows[0] || []).map(norm).forEach((h, i) => { if (!(h in idx)) idx[h] = i; });
      rows.slice(1).filter(r => r.some(v => String(v).trim())).forEach(cells => {
        const f = fRow(cells, idx, c); if (!f.title || yes(cells[idx["удалить"]])) return;
        if (items.some(i => i.list === c.id && !i.deleted && norm(i.title) === norm(f.title))) return;
        const it = {id:newId(), list:c.id, title:"", note:"", status:"want", now:false, poster:"", types:[], created:new Date().toISOString(), rating:0};
        applyF(it, f, c); items.push(it);
      });
      await trashFile(tk, lid);
    }
  }
}

async function sync(tk){
  if (busy){ again = true; return; } busy = true;
  try {
    if (!S.migrated){
      const lid = await ensureFile(tk); let remote = [];
      try { const j = await (await drive(`${DRV}/${lid}?alt=media`, {}, tk)).json(); remote = Array.isArray(j.items) ? j.items : []; } catch(e) { if (e.status) throw e; }
      items = mergeItems(items, remote);
    }
    items.forEach(i => { if (!i.list) i.list = "media"; });
    if (!S.legacyDone){ await absorbLegacy(tk); S.legacyDone = true; ssave(); }
    bad = [];
    items.forEach(i => { if (!i.list) i.list = "media"; }); // старые записи без раздела были «Смотреть»
    await folderOf(tk); const meta = await listMeta(tk);
    const res = await Promise.allSettled(SECS().map(c => syncSec(tk, c, meta))); const fail = res.find(r => r.status === "rejected"); if (fail) throw fail.reason;
    await postersSync(tk, items.filter(i => !i.deleted && SECS().some(c => c.id === i.list)), meta);
    persist(); S.migrated = true;
    try { const bx = await findOldest(`mimeType='${MIME}' and name='Входящие' and '${await folderOf(tk)}' in parents and trashed=false`, tk); if (bx) await trashFile(tk, bx); } catch(e) {}
    if (bad.length){ S.status = "Таблица не приняла данные: " + bad.join("; "); ssave(); throw new Error(S.status); }
    S.status = "Синхронизировано в " + new Date().toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"}); ssave();
  } finally { busy = false; if (again){ again = false; setTimeout(() => { if (typeof doSync === "function") doSync(false); }, 800); } }
}

Object.defineProperty(window, "GEM_ALL", {get(){
  const lines = SECS().map(c => `• «${TN(c)}»: ${colsOf(c).filter(k => !["Удалить","ID","Создано"].includes(k)).join(" | ")}`).join("\n");
  return `Моя информация лежит в папке «wikivazr» на моём Google Диске. В ней по одной Google-таблице на раздел, названия начинаются с «wikivazr», одна строка = одна запись:
${lines}
Правила:
- Новых файлов и таблиц не создавай: правь только таблицы «wikivazr …» в этой папке. Если нужной таблицы нет, скажи мне об этом.
- Новая запись: новая строка в конец нужной таблицы. Колонки Удалить, ID, Создано не трогай (их ведёт приложение). Чего я не говорил — оставляй пустым.
- Изменить запись: найди строку и поправь ячейки, дубль не создавай. Заметку и ингредиенты дополняй, не стирай. Первую строку и другие строки не удаляй.
- Статус: «хочу», «сейчас» или готово («посмотрено» / «сделано» / «куплено»). Оценка 1–5, Избранное «да». Тип: фильм, сериал, мульт, книга, игра. Даты ГГГГ-ММ-ДД, время ЧЧ:ММ.
- Убрать запись: напиши «да» в колонке Удалить.
- Дневник: одна строка на день, сегодняшнюю не дублируй, а обнови. В колонку «Еда» пиши, что я съел за день, по приёмам через «; » (например «завтрак 250 г: овсянка 60 г, банан; обед 400 г: курица 150 г, рис 200 г»). Ккал, Белки, Жиры, Углеводы — сумма за день на текущий момент. В таблицу пиши ТОЛЬКО когда я прошу («запиши», «внеси в таблицу»); сам не записывай, чтобы не тратить лимиты. Если в конце дня (при итоге за день или в пятничной сводке) в таблицу ещё не внесено, одной строкой напомни: «Записать в таблицу?». В пятничной сводке читай строки за неделю из таблицы. Самочувствие, Энергия, Настроение от 1 до 5. Давление пиши в ячейку «Давление» через «; » как «08:30 125/80 пульс 72», новое дописывай в конец.
Если я прошу проанализировать, прочитай нужные таблицы целиком (например, сравни Еду, Давление и Самочувствие по дням) и ответь по ним.
Формат ответа в чате не меняй, он задан в моих основных правилах (таблицы, без лишних слов). После записи в таблицу добавь в самый конец ответа одну строку «✓ записано». Пока я не просил записать, в таблицу не лезь и эту строку не добавляй.`;
}});
window.DB = { sync, info:() => ({link:S.folder ? "https://drive.google.com/drive/folders/" + S.folder : "", status:S.status}) };
})();
