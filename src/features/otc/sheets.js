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
        fields: "sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue))))"
      });
      query.append("ranges", "'" + master + "'!B5:L95");
      for (const month of months) query.append("ranges", "'" + month + "'!B4:S95");
      const result = await request(base + "?" + query);
      return result.sheets.map(({ properties, data }) => {
        const { startRow, startColumn, rowData } = data[0];
        const rows = [];
        for (const [i, record] of rowData.entries()) {
          const values = [];
          for (const [j, v] of (record.values || []).entries()) {
            const field = v.userEnteredValue;
            values[startColumn + j] = field?.stringValue ?? field?.numberValue ?? field?.boolValue ?? field?.formulaValue;
          }
          rows[startRow + i + 1] = values;
        }
        return { ...properties, rows };
      });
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
function createSheetSync(config, { api, now = Date.now, interval = 60000 } = {}) {
  const options = config.emsSheets;
  if (!options?.id) return null;
  const store = createSyncStore(config.dataDir, config.guildId, options.id);
  let tail = Promise.resolve();
  function enqueue(id) {
    tail = tail.then(async () => {
      try {
        const saved = store.get(id);
        if (!saved) return true;
        const event = JSON.parse(saved);
        api ||= googleApi(options);
        const requests = plan(await api.read(), event);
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
    return tail;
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
  }
  return { sync, start, retry };
}

module.exports = { createSheetSync, googleApi, plan, dayNumber };
