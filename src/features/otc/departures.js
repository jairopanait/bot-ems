const { escapeMarkdown } = require("discord.js");
const { logFooter } = require("../../log-footer");
const { createJsonStore } = require("../../storage");
const { LOG_CHANNEL_ID } = require("./onboarding");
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
  client.on("emsDeparture", async ({ guildId, discordId, source, eventId, executorId, executorName }) => {
    if (guildId !== config.guildId || !reasons.has(source) || !/^\d{17,20}$/.test(discordId)) return;
    try {
      const id = eventId || Date.now();
      const key = `${guildId}:${discordId}:${source}`;
      const records = store.read();
      if (records[key]?.id === id) return;
      const record = { id, createdAt: new Date().toISOString(), status: "pending" };
      records[key] = record;
      store.write(records);

      let name, uid;
      if (admin) {
        try {
          const result = await admin.archive(discordId);
          const outcome = result?.status || result;
          name = result?.name;
          uid = result?.uid;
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
      const actor = source === "discord" ? "Doctor Salidorro · Automático al salir del servidor" :
        executorId ? "<@" + executorId + "> (" + (executorName ? escapeMarkdown(executorName) + " · " : "") + executorId + ")" :
        "Sin identificar";
      const fields = [
        {name:"👤 Nombre IC", value:name ? escapeMarkdown(name).slice(0,200) : "Discord ID · " + discordId, inline:true},
        {name:"🆔 UID OTC", value:uid || "No disponible", inline:true},
        {name:"🛡️ Realizado por", value:actor}
      ];
      if (!archived || record.check.includes("pendiente") || record.check.includes("Revisa") || record.check.includes("ya estaba")) {
        fields.push({name:"Estado",value:[reasons.get(source), "Discord ID · "+discordId, record.check,
          !archived && "Verifica la cuenta en Setting → Users."].filter(Boolean).join("\n")});
      }
      await channel.send({
        embeds:[{title:archived ? "🗃️ Empleado Archivado" : "⚠️ Baja OTC pendiente de revisión",
          color:archived ? 0xf1a208 : 0xe74c3c, fields, footer:logFooter()}],
        allowedMentions:{parse:[]}
      });
    } catch {
      console.error("No se pudo registrar o notificar la baja OTC de", discordId);
    }
  });
}

module.exports = { registerDepartures, lookupEmployee };
