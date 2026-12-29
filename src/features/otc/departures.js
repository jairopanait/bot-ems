const { createJsonStore } = require("../../storage");
const { LOG_CHANNEL_ID } = require("../command-logs");
const { COMPANY_ID } = require("./client");

const reasons = new Map([
  ["renuncia", "Renuncia registrada"],
  ["expulsion", "Expulsión de la facción registrada"],
  ["discord", "Salida del servidor"]
]);

// https://www.opentimeclock.com/docs/APIforProductT1.html
// El informe incluye datos privados. Solo conservamos el resultado de la comparación.
async function lookupEmployee(discordId, developerToken, fetchImpl = globalThis.fetch) {
  if (!developerToken) return "Sin token de informes T1";
  let nextRecord = "0";
  let matches = 0;
  let employee = false;
  const signal = AbortSignal.timeout(15000);
  for (let page = 0; page < 20; page++) {
    const response = await fetchImpl("https://api1.opentimeclock.com/Jun-Inside-VPC", {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cmd: "api/t1QueryUsers", companyId: String(COMPANY_ID), developerToken, nextRecord,
        userFullName: "", departmentName: "", role: "ALL ROLES",
        createdDateTimeFrom: "", createdDateTimeTo: "", updatedDateTimeFrom: "", updatedDateTimeTo: ""
      })
    });
    if (!response.ok) break;
    const result = await response.json();
    if (result?.statusCode !== "SUCCESS" || !Array.isArray(result.data)) break;
    for (const row of result.data) {
      if (row.userName !== discordId) continue;
      matches++;
      employee = row.role === "Employee";
    }
    const cursor = String(result.nextRecord);
    if (cursor === "-1") {
      if (!matches) return "Sin coincidencia exacta en el informe";
      if (matches > 1) return "Varias coincidencias · verificar identidad";
      return employee ? "Empleado localizado por ID de Discord" : "Cuenta con otro rol · revisar";
    }
    if (!/^\d+$/.test(cursor) || Number(cursor) <= Number(nextRecord)) break;
    nextRecord = cursor;
  }
  return "Informe incompleto · revisar";
}

function registerDepartures(client, config, { admin, sheets, onArchived, lookup = lookupEmployee } = {}) {
  const store = createJsonStore(config.dataDir, "otc-departures.json", {}, { privateFile: true });
  client.on("emsDeparture", async ({ guildId, discordId, source, eventId }) => {
    if (guildId !== config.guildId || !reasons.has(source) || !/^\d{17,20}$/.test(discordId)) return;
    try {
      const id = eventId || Date.now();
      const key = `${guildId}:${discordId}:${source}`;
      const records = store.read();
      if (records[key]?.id === id) return;
      const record = { id, createdAt: new Date().toISOString(), status: "pending" };
      records[key] = record;
      store.write(records);

      if (admin) {
        try {
          const outcome = await admin.archive(discordId);
          if (outcome === "archived" || outcome === "alreadyArchived") {
            record.status = "archived";
            record.check = outcome === "archived" ? "Archivo confirmado." : "La cuenta ya estaba archivada.";
            try { onArchived?.(discordId); }
            catch { record.check += " Revisa el acceso guardado del bot."; }
          } else {
            record.check = outcome === "protected" ? "Cuenta protegida." : "Sin coincidencia exacta.";
          }
        } catch { record.check = "No se pudo confirmar el archivo."; }
      } else {
        try { record.check = await lookup(discordId, config.otcDeveloperToken); }
        catch { record.check = "No se pudo consultar el informe T1"; }
      }
      // Discord has confirmed the departure, even if the T1 archive needs manual review.
      if (sheets) {
        const synced = await sheets.sync({ type: "leave", discordId }).catch(() => false);
        record.check += synced ? " Baja sincronizada con Google Sheets." : " Google Sheets pendiente de sincronización.";
      }
      const current = store.read();
      if (current[key]?.id !== id) return;
      current[key] = record;
      store.write(current);
      const archived = record.status === "archived";
      const channel = await client.channels.fetch(LOG_CHANNEL_ID);
      if (channel?.guildId !== guildId || !channel.isTextBased()) throw new Error();
      await channel.send({
        content: [
          archived ? "**Cuenta OTC archivada**" : "**Baja OTC pendiente de revisión**", reasons.get(source),
          `ID de Discord: ${discordId}`, record.check,
          !archived && "Verifica la cuenta en Setting → Users."
        ].filter(Boolean).join("\n"),
        allowedMentions: { parse: [] }
      });
    } catch {
      console.error("No se pudo registrar o notificar la baja OTC de", discordId);
    }
  });
}

module.exports = { registerDepartures, lookupEmployee };
