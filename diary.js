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

const num = v => (v === "" || v == null) ? "" : (isFinite(+v) ? +v : "");
const rowsOf = () => items.filter(i => i.list === "diary" && !i.deleted && pDate(i.d)).map(i => ({d:pDate(i.d), up:pTime(i.up), bed:pTime(i.bed), feel:num(i.feel), energy:num(i.energy), mood:num(i.mood), food:String(i.food || ""), kcal:num(i.kcal), p:num(i.p), f:num(i.f), c:num(i.c), note:String(i.note || ""), bp:String(i.bp || "")})).sort((a, b) => a.d.localeCompare(b.d));
const pNum = s => { const n = parseFloat(String(s ?? "").replace(",", ".").replace(/[^\d.\-]/g, "")); return isFinite(n) ? n : ""; };
const p5 = s => { const n = pNum(s); return n === "" ? "" : Math.min(5, Math.max(1, Math.round(n))); };
function pDate(s){
  s = String(s || "").trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  return "";
}
function pTime(s){ const m = String(s || "").trim().match(/^(\d{1,2}):(\d{2})/); return m ? String(+m[1]).padStart(2, "0") + ":" + m[2] : ""; }
let status = "";
function change(r, del){
  const ex = items.find(i => i.list === "diary" && !i.deleted && pDate(i.d) === r.d);
  if (del){ if (ex){ ex.deleted = true; touch(ex); } }
  else {
    const it = ex || {id:newId(), list:"diary", title:"", status:"want", now:false, poster:"", types:[], created:new Date().toISOString(), rating:0};
    Object.assign(it, {d:r.d, up:r.up, bed:r.bed, feel:r.feel, energy:r.energy, mood:r.mood, food:r.food, kcal:r.kcal, p:r.p, f:r.f, c:r.c, note:r.note, bp:r.bp}); touch(it); if (!ex) items.push(it);
  }
  save(); render();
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
function spark(vals, lo, hi, color, extra, dates){
  const W = 300, H = 56, n = vals.length; if (!n) return "";
  const px = i => n === 1 ? 50 : (6 + i * (W - 12) / (n - 1)) / W * 100, py = v => (H - 6 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1) * (H - 12)) / H * 100;
  const one = (vs, c) => { let d = "", pen = false, dots = "";
    vs.forEach((v, i) => { if (v === null) return; d += (pen ? "L" : "M") + (px(i) * W / 100).toFixed(1) + " " + (py(v) * H / 100).toFixed(1) + " "; pen = true; dots += `<i style="left:${px(i).toFixed(2)}%;top:${py(v).toFixed(2)}%;background:${c};width:${n > 14 ? 4 : 6}px;height:${n > 14 ? 4 : 6}px"></i>`; });
    return {line:`<path d="${d}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`, dots}; };
  const A = one(vals, color), B = extra ? one(extra, "#e0699b") : {line:"", dots:""};
  let axis = "";
  if (dates && dates.length === n){
    const k = Math.min(n, 5), seen = new Set();
    for (let t = 0; t < k; t++){ const i = k === 1 ? 0 : Math.round(t * (n - 1) / (k - 1)); if (seen.has(i)) continue; seen.add(i); const dd = String(dates[i] || ""); if (!dd) continue;
      axis += `<b style="left:${px(i).toFixed(2)}%;transform:translateX(${i === 0 && n > 1 ? "-8%" : i === n - 1 && n > 1 ? "-92%" : "-50%"})">${+dd.slice(8, 10)}.${dd.slice(5, 7)}</b>`; }
  }
  return `<div class="spk"><div class="spb"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${B.line}${A.line}</svg>${B.dots}${A.dots}</div>${axis ? `<div class="spx">${axis}</div>` : ""}</div>`;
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
.spk{margin-top:4px}.spb{position:relative;height:56px;border-bottom:1px solid var(--line)}.spb svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.spb i{position:absolute;width:6px;height:6px;border-radius:50%;transform:translate(-50%,-50%)}
.spx{position:relative;height:13px;margin-top:2px}.spx b{position:absolute;top:0;font-size:9.5px;line-height:13px;font-weight:500;color:var(--muted);white-space:nowrap}
.dins{padding:0 2px;margin:0 0 12px;font-size:13.5px;line-height:1.45;color:var(--muted)}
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

function render(){
  const root = q$("#diary"); if (!root) return;
  const rows = rowsOf(), last = rows.slice(-30);
  const sl = last.map(r => { const i = rows.indexOf(r); return sleepOf(i, rows); });
  const chart = (title, vals, lo, hi, color, unit, extra) => { const v = vals.filter(x => x !== null && x !== ""); const a = avg(v); const ex = extra ? extra.map(x => x === "" ? null : x) : null;
    const hv = unit === "bp" ? (() => { const e = extra.filter(x => x !== null); return a === null ? "—" : Math.round(a) + "/" + Math.round(avg(e)) + " ср."; })() : a === null ? "—" : a.toFixed(unit === "ккал" ? 0 : 1) + " ср.";
    return `<div class="dch"><div class="h"><span>${title}</span><b>${hv}</b></div>${spark(vals.map(x => x === "" ? null : x), lo, hi, color, ex, last.map(r => r.d))}</div>`; };
  const bps = last.map(r => bpAvg(r.bp));
  const ins = insights(rows);
  root.innerHTML = `
    <div class="dtop"><button class="dbtn pri" type="button" data-a="add">+ Добавить день или давление</button><button class="dbtn" type="button" data-a="sync" aria-label="Обновить из таблицы" title="Обновить из таблиц">↻</button></div>
    <div class="dst">${esc(status || (window.DB ? DB.info().status : ""))}</div>
    ${rows.length ? `<div class="dcharts">${chart("Сон, ч", sl, 3, 11, "#7b8cff", "ч")}${chart("Самочувствие", last.map(r => r.feel), 1, 5, "#3fbf8a", "")}${chart("Энергия", last.map(r => r.energy), 1, 5, "#f2a93b", "")}${chart("Настроение", last.map(r => r.mood), 1, 5, "#e0699b", "")}${bps.some(Boolean) ? chart("Давление", bps.map(b => b ? b.s : null), 50, 180, "#e5484d", "bp", bps.map(b => b ? b.d : null)) : ""}${chart("Ккал", last.map(r => r.kcal), 0, Math.max(3000, ...last.map(r => +r.kcal || 0)), "#a779e8", "ккал")}</div>
    ${ins.length ? `<div class="dins"><b>Закономерности</b>${ins.map(t => `<p>${esc(t)}</p>`).join("")}</div>` : (rows.length < 10 ? `<div class="dins">Закономерности появятся, когда наберётся хотя бы 10 дней со сном и оценками.</div>` : "")}
    <div class="dlist">${[...rows].reverse().map(r => { const i = rows.indexOf(r), s = sleepOf(i, rows);
      return `<button class="dday" type="button" data-d="${r.d}"><div class="dd">${fmtD(r.d)} <span>${wd(r.d)}${r.up || r.bed ? " · " + (r.up || "?") + " – " + (r.bed || "?") : ""}</span></div>
      <div class="chips">${s !== null ? `<span class="dchip">сон ${s} ч</span>` : ""}${r.feel !== "" ? `<span class="dchip">самочув. ${r.feel}</span>` : ""}${r.energy !== "" ? `<span class="dchip">энергия ${r.energy}</span>` : ""}${r.mood !== "" ? `<span class="dchip">настр. ${r.mood}</span>` : ""}${bpAvg(r.bp) ? `<span class="dchip">АД ${bpAvg(r.bp).s}/${bpAvg(r.bp).d}${bpAvg(r.bp).n > 1 ? " ×" + bpAvg(r.bp).n : ""}</span>` : ""}${r.kcal !== "" ? `<span class="dchip">${Math.round(r.kcal)} ккал${r.p !== "" ? ` · Б${Math.round(r.p)} Ж${Math.round(r.f || 0)} У${Math.round(r.c || 0)}` : ""}</span>` : ""}</div>${r.food ? `<div class="nt">🍽 ${esc(r.food)}</div>` : ""}${r.note ? `<div class="nt">${esc(r.note)}</div>` : ""}</button>`; }).join("")}</div>`
    : `<div class="dins">Пока пусто. Добавь день вручную или надиктуй его Gemini.</div>`}`;
}

const row5 = (name, v) => `<div class="drow5" data-n="${name}">${[1,2,3,4,5].map(n => `<button type="button" data-v="${n}" class="${+v === n ? "on" : ""}">${n}</button>`).join("")}</div>`;
function openForm(r0){
  const r = {d:today(), up:"", bed:"", feel:"", energy:"", mood:"", food:"", kcal:"", p:"", f:"", c:"", note:"", bp:"", ...(r0 || {})}, isNew = !r0;
  openOverlay(`<h2>${isNew ? "Новый день" : "День " + fmtD(r.d)}</h2>
    <div class="dgrid"><div><label for="fD">Дата</label><input id="fD" type="date" value="${r.d}"></div><div></div>
    <div><label for="fUp">Подъём</label><input id="fUp" type="time" value="${r.up}"></div><div><label for="fBed">Отбой (вечером)</label><input id="fBed" type="time" value="${r.bed}"></div></div>
    <div><label>Самочувствие</label>${row5("feel", r.feel)}</div><div><label>Энергия</label>${row5("energy", r.energy)}</div><div><label>Настроение</label>${row5("mood", r.mood)}</div>
    <div><label for="fFood">Что ел за день</label><textarea id="fFood" style="min-height:70px" placeholder="завтрак: овсянка, банан; обед: курица с рисом…">${esc(r.food || "")}</textarea></div>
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
    const nr = {d, up:q$("#fUp").value, bed:q$("#fBed").value, feel:vals.feel, energy:vals.energy, mood:vals.mood, food:q$("#fFood").value.trim(), kcal:n("#fK"), p:n("#fP"), f:n("#fF"), c:n("#fC"), note:q$("#fN").value.trim(), bp:q$("#fBP").value.trim()};
    closeOverlay(); if (r0 && r0.d !== d) change(r0, true); change(nr);
  };
}
document.addEventListener("click", e => {
  const root = q$("#diary"); if (!root || !root.contains(e.target)) return;
  const a = e.target.closest("[data-a]"), d = e.target.closest("[data-d]");
  if (d){ openForm(rowsOf().find(r => r.d === d.dataset.d)); return; }
  if (!a) return;
  const k = a.dataset.a;
  if (k === "add") openForm();
  else if (k === "sync") doSync(!tokenValid());
});

window.Diary = { render, open(){ render(); }, sync(){ render(); } };
if (typeof ui !== "undefined" && ui.list === "diary") render();
})();
