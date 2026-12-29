const path = require("node:path");
const { createJsonStore } = require("../../storage");
const { parseOtcDateTime } = require("./time");
const { COMPANY_ID } = require("./client");

const zone = "Europe/Madrid";
const isoDay = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short" });
const hm = new Intl.DateTimeFormat("es-ES", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const stamp = ms => isoDay.format(ms) + " " + hm.format(ms);
const minute = ms => Math.floor(ms / 60000) * 60000;

function monday(now) {
  const day = new Date(isoDay.format(now) + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

function card(name, username, start, end, now) {
  if (!Number.isFinite(start) || start > now || isoDay.format(start) < monday(now)) return null;
  if (end !== null && (!Number.isFinite(end) || end > now || minute(end) <= minute(start))) return null;
  return { name, username, start: minute(start), end: end === null ? null : minute(end) };
}

function matches(rows, query) {
  return rows.filter(r => r.username === query).sort((a, b) => b.start - a.start);
}

// Only request the fields needed for the private preview. Never log the response.
async function report(token, query, now, fetchImpl) {
  const signal = AbortSignal.timeout(15000);
  const rows = [];
  let nextRecord = "0";
  for (let page = 0; page < 20; page++) {
    const response = await fetchImpl("https://api1.opentimeclock.com/Jun-Inside-VPC", {
      method: "POST", redirect: "error", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cmd: "api/t1QueryTimeCards", companyId: String(COMPANY_ID), developerToken: token,
        dateTimeFrom: monday(now) + " 00:00:00", dateTimeTo: stamp(now) + ":59",
        userFullName: "", departmentName: "", maxRecords: "5000", nextRecord,
        returnColumns: "$userFullName$userName$inDateTime$outDateTime$entryType"
      })
    });
    if (!response.ok) break;
    const data = await response.json();
    if (data?.statusCode !== "SUCCESS" || !Array.isArray(data.data)) break;
    for (const row of data.data) {
      if (String(row.entryType) !== "0" || typeof row.userName !== "string" || !row.userName.trim()) continue;
      const name = String(row.userFullName || row.userName);
      if (row.userName !== query) continue;
      const open = ["", "0000-00-00 00:00:00"].includes(row.outDateTime);
      const entry = card(name, row.userName, parseOtcDateTime(row.inDateTime, zone),
        open ? null : parseOtcDateTime(row.outDateTime, zone), now);
      if (entry) rows.push(entry);
    }
    const cursor = String(data.nextRecord);
    if (cursor === "-1") return matches(rows, query);
    if (!/^\d+$/.test(cursor) || Number(cursor) <= Number(nextRecord)) break;
    nextRecord = cursor;
  }
  throw new Error("Informe semanal incompleto.");
}

function createWeeklyCards(config, now, fetchImpl = globalThis.fetch) {
  // Confirmation times are estimates, not the authoritative rounded clock-out.
  const store = config.dataDir && createJsonStore(path.join(config.dataDir, "otc-private"),
    "week-" + config.guildId + ".json", {}, { privateFile: true });
  let receipts;
  let week;
  function prune() {
    const first = monday(now());
    if (first === week) return;
    const saved = store?.read();
    receipts = new Map(saved?.week === first ? saved.entries : []);
    if (saved?.week && saved.week !== first) store.write({ week: first, entries: [] });
    week = first;
  }

  return {
    remember(id, result) {
      if (!result?.confirmedAt || !["in", "out"].includes(result.action)) return;
      prune();
      const confirmation = result.confirmedAt.getTime();
      const entry = result.action === "in";
      const start = entry ? confirmation : parseOtcDateTime(result.startedAt, result.timeZone);
      receipts.delete(id + ":open");
      const row = card(result.employeeName || id, id, start, entry ? null : confirmation, now());
      if (row) receipts.set(id + ":" + (entry ? "open" : row.start), row);
      store?.write({ week, entries: [...receipts] });
    },
    async search(query) {
      if (config.otcDeveloperToken) {
        try {
          const cards = await report(config.otcDeveloperToken, query, now(), fetchImpl);
          return { cards, source: "Informe semanal de OTC" };
        } catch { /* Fall back to clearly labelled receipts, never partial report pages. */ }
      }
      prune();
      return {
        cards: matches([...receipts.values()], query),
        source: "Sin informe OTC · Recibos aproximados de esta semana en el bot"
      };
    }
  };
}

module.exports = { createWeeklyCards, stamp, monday };
