const { createJsonStore } = require("../../storage");
const { ordered } = require("./sheet-order");
const { hoursPlan, windowFor, nextMonday } = require("./monthly-hours");
const { JWT } = require("google-auth-library");
const { createSyncStore } = require("./credentials");

const zone = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
const dayNumber = ms => Date.parse(zone.format(ms)) / 86400000 + 25569;
const master = "Personal Totales";
const months = "Enero Febrero Marzo Abril Mayo Junio Julio Agosto Septiembre Octubre Noviembre Diciembre"
  .split(" ").map(name => name + " 27");
const numbers = Array.from({ length: 90 }, (_, i) => 6 + i);
const blank = v => v == null || v === "";
function check(ok, code) { if (!ok) throw new Error(code); }

function googleApi(config, fetchImpl = globalThis.fetch) {
  const account = config.account ? JSON.parse(config.account) : {};
  const email = account.client_email || config.email;
  const key = account.private_key || config.key;
  check(email?.endsWith(".gserviceaccount.com") && key && /^[\w-]+$/.test(config.id), "config");
  const auth = new JWT({
    email, key: key.replace(/\\n/g, "\n"),
    scopes: ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive.metadata.readonly"]
  });
  const base = "https://sheets.googleapis.com/v4/spreadsheets/" + config.id;
  async function request(url, body) {
    const { token } = await auth.getAccessToken();
    const response = await fetchImpl(url, {
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000), redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body)
    });
    check(response.ok, "google-" + response.status);
    return response.json();
  }
  return {
    async read() {
      const file = await request("https://www.googleapis.com/drive/v3/files/" + config.id +
        "?fields=trashed,capabilities(canEdit),permissions(type,role,deleted)");
      check(!file.trashed && file.capabilities?.canEdit && file.permissions?.length &&
        file.permissions.every(p => p.type === "user" && !p.deleted), "privacidad");
      const query = new URLSearchParams({
        fields: "sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,note))))"
      });
      query.append("ranges", "'" + master + "'!B5:M95");
      for (const month of months) query.append("ranges", "'" + month + "'!B4:S95");
      const result = await request(base + "?" + query);
      return result.sheets.map(({ properties, data }) => {
        const { startRow, startColumn, rowData } = data[0];
        const rows = [], raw = [];
        for (const [i, record] of rowData.entries()) {
          const values = [];
          raw[startRow+i+1] = [];
          for (const [j, v] of (record.values || []).entries()) {
            raw[startRow+i+1][startColumn+j] = v;
            const field = v.userEnteredValue;
            values[startColumn + j] = field?.stringValue ?? field?.numberValue ?? field?.boolValue ?? field?.formulaValue;
          }
          rows[startRow + i + 1] = values;
        }
        return { ...properties, rows, raw };
      });
    },
    async reviews({title,idColumn,noteColumn}) {
      // Use the sheet's actual streak, including previous months and manual edits.
      const query = new URLSearchParams();
      for (const c of [idColumn,noteColumn]) query.append("ranges", "'" + title + "'!" + c + "98:" + c + "187");
      const {valueRanges:[ids,notes]} = await request(base + "/values:batchGet?" + query);
      return new Set((ids.values || []).flatMap(([id],i)=>
        notes.values?.[i]?.[0]?.startsWith("Expulsión") ? [id] : []));
    },
    write: requests => request(base + ":batchUpdate", { requests })
  };
}

// A single batch updates only input cells. Personal and Registro OTC are formula views.
function plan(sheets, { discordId, name, password, day, type }) {
  const hire = type === "hire";
  check(typeof discordId === "string" && /^\d{17,20}$/.test(discordId) &&
    Number.isInteger(day) && (hire || type === "leave"), "evento");
  if (hire) check(name?.trim() && /^ems\d{4}$/.test(password), "alta");
  const book = sheets.find(s => s.title === master);
  check(book?.rows[5]?.[2] === "Discord ID" && book.rows[5][4] === "Baja" &&
    book.rows[5][9] === "Clave OTC" && months.every(title => sheets.some(s => s.title === title)), "plantilla");
  const requests = [];
  function put(sheet, row, column, value) {
    const userEnteredValue = typeof value === "number" ? { numberValue: value } : { stringValue: value };
    requests.push({ updateCells: {
      start: { sheetId: sheet.sheetId, rowIndex: row - 1, columnIndex: column },
      rows: [{ values: [value == null ? {} : { userEnteredValue }] }], fields: "userEnteredValue"
    } });
  }
  function hide(sheet, row) {
    requests.push({ updateDimensionProperties: {
      range: { sheetId: sheet.sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row },
      properties: { hiddenByUser: !hire }, fields: "hiddenByUser"
    } });
  }
  const hits = numbers.filter(i => book.rows[i]?.[2] === discordId);
  check(hits.length <= 1, "id-duplicado");
  if (!hire && !hits.length) return [];
  const row = hits[0] || numbers.find(i => {
    const r = book.rows[i];
    return r && [1,2,3,4,5,6,9].every(c => blank(r[c])) &&
      [7,8,10,11].every(c => String(r[c]).startsWith("="));
  });
  check(row, "sin-filas");
  const current = book.rows[row];
  if (hire) {
    if (hits.length && blank(current[4])) {
      check(current[1] === name && current[9] === password, "alta-existente");
      return [];
    }
    check(blank(current[4]) || current[4] <= day, "baja-posterior");
    put(book, row, 1, name);
    put(book, row, 2, discordId);
    if (!hits.length) put(book, row, 3, day);
    put(book, row, 4, null);
    put(book, row, 9, password);
  } else {
    check(blank(current[3]) || current[3] <= day, "alta-posterior");
    if (blank(current[4]) || current[4] > day) put(book, row, 4, day);
    put(book, row, 9, null);
  }
  hide(book, row);
  for (const title of months) {
    const month = sheets.find(s => s.title === title);
    const dates = [4,7,10,13,16].map(c => month.rows[4]?.[c]).filter(Number.isInteger);
    check(dates.length >= 4 && month.rows[5]?.[3] === "Nombre IC y Discord ID", "mes");
    if (dates.at(-1) + 6 < day) continue;
    const matches = numbers.filter(i => month.rows[i]?.[3]?.endsWith?.(" · " + discordId));
    if (matches.length > 1 && hire) throw new Error("mes-duplicado");
    if (hire && !matches.length && (dates[0] <= day || title === months[0])) {
      const free = numbers.find(i => {
        const r = month.rows[i] || [];
        return [r[1], r[2]].every(v => blank(v) || v === false) &&
          r.slice(3, 4 + 3 * dates.length).every(blank);
      });
      check(free, "mes-lleno");
      matches.push(free);
    }
    for (const i of matches) {
      if (hire) put(month, i, 3, name + " · " + discordId);
      hide(month, i);
    }
  }
  return requests;
}

// The latest pending intent per employee survives outages and restarts. A retry
// re-reads Sheets and never repeats the OTC operation or the Discord DM.
function createSheetSync(config, { api, admin, readInactivity, onShifts, sendReport, now = Date.now, interval = 60000 } = {}) {
  const options = config.emsSheets;
  if (!options?.id) return null;
  const store = createSyncStore(config.dataDir, config.guildId, options.id);
  let tail = Promise.resolve();
  function serialized(task) {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  }
  function enqueue(id) {
    return serialized(async () => {
      try {
        const saved = store.get(id);
        if (!saved) return true;
        const event = JSON.parse(saved);
        api ||= googleApi(options);
        const sheets = await api.read();
        const requests = ordered(sheets, plan(sheets, event));
        if (store.get(id) !== saved) return false;
        if (requests.length) await api.write(requests);
        if (store.get(id) === saved) store.remove(id);
        return true;
      } catch (error) {
        const reason = /^(google-\d{3}|plantilla|privacidad|sin-filas|mes-lleno|id-duplicado|alta-existente|config)$/.test(error?.message)
          ? error.message : "comprobar acceso y plantilla";
        console.error("Google Sheets EMS pendiente", id, reason);
        return false;
      }
    });
  }
  async function sync(event) {
    try {
      store.set(event.discordId, JSON.stringify({ ...event, day: dayNumber(now()) }));
      return await enqueue(event.discordId);
    } catch { console.error("No se pudo guardar la sincronización de EMS."); return false; }
  }
  async function retry() {
    try {
      let complete = true;
      for (const id of store.listUserIds()) {
        if (!await enqueue(id)) complete = false;
      }
      return complete;
    } catch { console.error("No se pudo leer la cola privada de Google Sheets."); return false; }
  }
  const checkpoint = createJsonStore(config.dataDir, "ems-hours-2027.json", {});
  async function refreshHours() {
    if (!admin?.hours) return;
    const saved = checkpoint.read();
    const range = windowFor(now(), saved.sheet === options.id ? saved.week : null);
    if (!range) return;
    let stage = "lectura OTC";
    try {
      // Only lock the spreadsheet after the browser finishes. Account changes
      // and the hours job must never allocate the same free monthly row.
      const snapshot = await admin.hours(range.from, range.to);
      const output = await serialized(async () => {
        if (dayNumber(now()) !== dayNumber(Date.parse(range.to + "T12:00Z"))) return false;
        stage = "lectura de la hoja";
        api ||= googleApi(options);
        const sheets = await api.read();
        let inactive, retryRoles = false;
        if (readInactivity) {
          const rows = sheets.find(s=>s.title===master).rows;
          const ids = numbers.map(i=>rows[i]).filter(r=>r && !r[4] && /^\d{17,20}$/.test(r[2])).map(r=>r[2]);
          try {
            inactive = ids.length ? await readInactivity(ids, now()) : new Set();
            console.log("Horas EMS: " + inactive.size + " con rol de inactividad total vigente.");
          } catch {
            retryRoles = true;
            console.warn("Horas EMS: no se pudo consultar la inactividad. Se reintentará en 5 minutos.");
          }
        }
        if (dayNumber(now()) !== dayNumber(Date.parse(range.to + "T12:00Z"))) return false;
        stage = "cálculo";
        const { requests: input, stats, report, shifts, summary, closedWeek, gaps } = hoursPlan(sheets, snapshot, range.since, now(), inactive);
        onShifts?.(shifts);
        const requests = ordered(sheets,input);
        stage = "escritura";
        if (requests.length) await api.write(requests);
        checkpoint.write({ sheet: options.id, week: range.week });
        const seen = new Map();
        for (const shift of snapshot.shifts) {
          const day = String(shift.start).slice(0,10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(day)) seen.set(day,(seen.get(day)||0)+1);
        }
        console.log("Horas EMS: entradas por fecha " + [...seen].sort().map(([d,n])=>d+"="+n).join(", "));
        if (gaps.length) console.warn("Horas EMS: revisar en Personal Totales antes de ordenar, filas " + gaps.join(", "));
        console.log("Horas EMS: " + stats.matched + " fichas mensuales, " + stats.cells +
          " horas semanales actualizadas, " + stats.manual + " celdas manuales, " +
          stats.missing + " sin vincular. Cambios: " + requests.length + ".");
        if (summary && report.length && sendReport && api.reviews) {
          stage = "avisos del resumen";
          const reviews = await api.reviews(summary);
          for (const entry of report) entry.review = reviews.has(entry.id);
        }
        return {stats,closedWeek,report,retryRoles};
      });
      if (!output) return false;
      stage = "informe semanal";
      if (output.report.length && sendReport) await sendReport(output.closedWeek, output.report);
      return output.retryRoles ? false : output.stats;
    } catch (error) {
      const code = /^(usuarios|listado|identidades|mes-lleno|calendario|google-\d{3}|plantilla|privacidad)$/.test(error?.message)
        ? error.message : stage;
      console.error("Horas EMS: pendiente de reintento en " + code + ".");
      return false;
    }
  }
  function start() {
    // Check access without writing any records or logging Google responses.
    async function verify() {
      try {
        api ||= googleApi(options);
        const sheets = await api.read();
        check(sheets.find(s => s.title === master)?.rows[5]?.[2] === "Discord ID" &&
          months.every(title => sheets.some(s => s.title === title)), "plantilla");
        console.log("Google Sheets EMS: acceso de edición confirmado.");
      } catch {
        console.error("Google Sheets EMS: revisa la cuenta de servicio, las API y el acceso de edición al documento privado.");
      }
    }
    void verify();
    async function run() {
      await retry();
      setTimeout(run, interval).unref();
    }
    run();
    if (admin?.hours) {
      async function tick() {
        const boundary = nextMonday(now());
        const result = await refreshHours().catch(() => false);
        const interval = (result === false ? 5 : 30) * 60000;
        setTimeout(tick, Math.max(100, Math.min(interval, boundary - now()))).unref();
      }
      setTimeout(tick, 10000).unref();
    }
  }
  return { sync, start, retry, refreshHours };
}

module.exports = { createSheetSync, googleApi, plan, dayNumber };
