const { parseOtcDateTime } = require("./time");
const { stamp, monday } = require("./weekly-cards");

const zone = "Europe/Madrid";
const iso = day => new Date((day - 25569) * 86400000).toISOString().slice(0, 10);
const serial = date => Date.parse(date) / 86400000 + 25569;
const first = serial("2026-12-28");
const last = serial("2027-12-26"); // Months are named for the Sunday of each week.
const dates = new Map();
function midnight(day) {
  if (!dates.has(day)) dates.set(day, parseOtcDateTime(iso(day) + " 00:00", zone));
  return dates.get(day);
}
const empty = v => v == null || v === "";
const validId = id => typeof id === "string" && /^\d{17,20}$/.test(id);

// Durations are fractions of a day. The marker lets a manual number (including
// zero) or a manager's own formula take precedence over every subsequent sync.
function duration(minutes, id, day) {
  return `=(${minutes}+N("OTC:${id}:${day}"))/1440`;
}
function promotion(row, week, weeks = 5) {
  const [ap,esp] = weeks === 5 ? ["W","X"] : ["T","U"];
  const hour = String.fromCharCode(69 + week * 3) + row;
  const col = i => (i < 26 ? "" : "A") + String.fromCharCode(65 + i % 26);
  const prior = col(4 + week * 6), total = col(9 + week * 6);
  const ranks = "'Rangos y requisitos'!$B$6:$B$15";
  const limits = "'Rangos y requisitos'!$C$6:$C$15";
  // The monthly lookup key is the Discord ID. The pass flags include earlier months.
  return `=IF(OR(NOT(ISNUMBER(${hour}));$Z${row}=0;$Z${row}="");"";LET(` +
    `anterior;MATCH(INDEX($${prior}$200:$${prior}$289;$Z${row});${ranks};0);` +
    `horas;ROUND(INDEX($${total}$200:$${total}$289;$Z${row})*1440;0)/60;` +
    `destino;MIN(MATCH(horas;${limits};1);IF(OR(anterior>=3;$${ap}${row}="☑");10;2);IF(OR(anterior>=7;$${esp}${row}="☑");10;6));` +
    `IF(destino>anterior;INDEX(${ranks};destino);"")))`;
}

function groupShifts({ users, shifts }, now) {
  const byUser = new Map(), invalid = new Set(), seen = new Map();
  for (const id of users) {
    if (byUser.has(id) || !validId(id)) invalid.add(id);
    byUser.set(id, []);
  }
  for (const shift of shifts) {
    const { id, card, start, end } = shift;
    if (!byUser.has(id)) continue;
    const previous = seen.get(card);
    if (previous) {
      if (previous.id !== id || previous.start !== start || previous.end !== end) {
        invalid.add(previous.id);
        invalid.add(id);
      }
      continue;
    }
    seen.set(card, shift);
    const begin = parseOtcDateTime(start, zone);
    const open = end === "0000-00-00 00:00:00" || end === "" || end === null;
    const finish = open ? null : parseOtcDateTime(end, zone);
    if (!/^[1-9]\d*$/.test(card) || !Number.isFinite(begin) || begin > now ||
        (!open && (!Number.isFinite(finish) || finish < begin || finish > now))) {
      invalid.add(id);
      continue;
    }
    byUser.get(id).push({ card, begin, finish });
  }
  for (const [id, entries] of byUser) {
    entries.sort((a,b) => a.begin - b.begin);
    if (entries.some((s, i) => i && (entries[i-1].finish ?? now) > s.begin)) invalid.add(id);
  }
  for (const id of invalid) byUser.delete(id);
  return byUser;
}

function hoursPlan(sheets, data, since, now, inactive = new Set()) {
  const master = sheets.find(s => s.title === "Personal Totales");
  const people = new Map(), duplicate = new Set();
  if (master?.rows[5]?.[2] !== "Discord ID" || master.rows[5][4] !== "Baja") throw new Error("plantilla");
  for (let i=6; i<=95; i++) {
    const [, name, id, start, end] = master.rows[i] || [];
    if (!validId(id) || !name || !empty(end)) continue;
    if (people.has(id) || (!empty(start) && !Number.isInteger(start))) duplicate.add(id);
    people.set(id, { name, start: start || first, row:i });
  }
  const byUser = groupShifts(data, now);
  const today = serial(stamp(now).slice(0,10));
  const requests = [], report = [];
  const closedWeek = serial(monday(now)) - 7;
  let summary;
  let matched = 0, missing = 0, cells = 0, manual = 0, months = 0;
  const tracked = [...people].filter(([id]) => !duplicate.has(id) && byUser.has(id));
  if (!tracked.length) throw new Error("identidades");
  const gaps = [];
  for (const [id, person] of people) {
    if (duplicate.has(id)) gaps.push(person.row + " (revisar ficha)");
    else if (!data.users.includes(id)) gaps.push(person.row + " (sin usuario OTC)");
    else if (!byUser.has(id)) gaps.push(person.row + " (revisar turnos)");
  }
  for (const sheet of sheets) {
    if (!sheet.title.endsWith(" 27")) continue;
    const weeks = [4,7,10,13,16].map(c => sheet.rows[4]?.[c]).filter(Number.isInteger);
    if (weeks.length < 4 || sheet.rows[5]?.[3] !== "Nombre IC y Discord ID" ||
        weeks.some((d,i) => (d-first)%7 || (i && d-weeks[i-1] !== 7))) throw new Error("plantilla");
    if (weeks[0] > today || weeks.at(-1)+6 < since) continue;
    months++;
    const closedIndex = weeks.indexOf(closedWeek);
    if (closedIndex >= 0) summary = {
      title:sheet.title, idColumn:weeks.length === 5 ? "X" : "U",
      noteColumn:String.fromCharCode(71+closedIndex*3)
    };
    const rows = new Map(), free = [];
    for (let row=6; row<=95; row++) {
      const r = sheet.rows[row] || [];
      const id = String(r[3] || "").match(/ · (\d{17,20})$/)?.[1];
      if (id) rows.set(id, rows.has(id) ? null : row);
      else if ([r[1],r[2]].every(x => empty(x) || x === false) &&
          r.slice(3,4+weeks.length*3).every(empty)) free.push(row);
    }
    function put(row, column, value) {
      requests.push({ updateCells: {
        start: { sheetId: sheet.sheetId, rowIndex: row-1, columnIndex: column },
        rows: [{ values: [value ? { userEnteredValue: value } : {}] }], fields: "userEnteredValue"
      } });
    }
    for (const [id, person] of tracked) {
      if (person.start > Math.min(today, weeks.at(-1)+6)) continue;
      let row = rows.get(id);
      if (row === null) { missing++; continue; }
      if (!row) {
        row = free.shift();
        if (!row) throw new Error("mes-lleno");
        put(row, 3, { stringValue: person.name + " · " + id });
      }
      const r = sheet.rows[row] || [];
      matched++;
      for (const [i,day] of weeks.entries()) {
        if (day < since || day > today || day + 6 < person.start) continue;
        const col = 4 + 3*i;
        const from = midnight(Math.max(day, person.start)), to = midnight(day+7);
        // Once observed, keep the exemption for this week only. Never
        // apply today's role retroactively or overwrite a manager's note.
        if (day === closedWeek+7 && inactive.has(id) && empty(r[col+2])) {
          put(row,col+2,{stringValue:"Inact. total"});
        }
        let ms = 0, open = false, records = 0;
        const days = new Set();
        for (const { begin, finish } of byUser.get(id)) {
          if (begin >= to) continue;
          if (begin >= from) {
            days.add(stamp(begin).slice(0,10));
            records++;
          }
          if (finish === null) { if (begin >= from || today < day+7) open = true; continue; }
          ms += Math.max(0, Math.min(to, finish) - Math.max(begin, from));
        }
        const minutes = Math.round(ms/60000);
        const value = r[col];
        const managed = String(value).includes('"OTC:' + id + ':' + day + '"');
        if (day === closedWeek && day >= first) {
          report.push({id, name:person.name, minutes, days:days.size, records, open,
            inactivity: r[col+2] === "Inact. total" ? "total" : r[col+2] === "Inact. parcial" ? "parcial" : undefined,
            manual: !empty(value) && !managed});
        }
        if (empty(value) || managed) {
          // A live week without a closed shift is not an absence. Do not mark
          // an unclosed overnight shift as a missed week, either.
          if (!minutes && (today < day+7 || open)) {
            if (managed && data.shifts.length) put(row,col,null);
            continue;
          }
          const formulaValue = duration(minutes, id, day);
          if (value !== formulaValue) {
            put(row, col, { formulaValue });
            cells++;
          }
        } else manual++;
        if (empty(r[col+1])) put(row, col+1, { formulaValue: promotion(row, i, weeks.length) });
      }
    }
  }
  if (!months) throw new Error("calendario");
  if (closedWeek >= first && closedWeek <= last) {
    const included = new Set(report.map(r=>r.id));
    for (const [id,p] of people) {
      if (!included.has(id) && p.start < closedWeek + 7) report.push({id, name:p.name, missing:true});
    }
  }
  const shifts = tracked.flatMap(([id,person])=>byUser.get(id)
    .filter(s=>s.begin>=midnight(person.start))
    .map(s=>({id,name:person.name,...s})));
  return { requests, report, shifts, summary, closedWeek, gaps, stats: { matched, missing: missing + people.size - tracked.length, cells, manual } };
}

function windowFor(now, completed) {
  const today = serial(stamp(now).slice(0,10));
  if (today < first || today > last + 14) return null;
  const week = serial(monday(now));
  const since = Math.max(first, Math.min(week - 14, completed || first));
  return { since, from: iso(since - 1), to: iso(today), week };
}

function nextMonday(now) { return midnight(serial(monday(now))+7); }
module.exports = { groupShifts, hoursPlan, windowFor, promotion, iso, nextMonday };
