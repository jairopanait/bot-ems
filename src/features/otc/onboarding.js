const { logFooter } = require("../../log-footer");
const { randomInt } = require("node:crypto");
const { ChannelType, EmbedBuilder, PermissionFlagsBits, escapeMarkdown, spoiler, inlineCode } = require("discord.js");
const { createJsonStore } = require("../../storage");
const { COMPANY_ID, COMPANY_NAME } = require("./client");
const { department } = require("./admin-web");

const LOG_CHANNEL_ID = "1586462175713558608";
const EMS_ROLE_ID = "1129103467294769214";
const snowflake = /^\d{17,20}$/;
const notices = {
  sent: "Credenciales enviadas por MD.",
  blocked: "Cuenta creada. No se confirmó el MD. Verifica que continúe en EMS antes de entregarle el acceso por privado.",
  left: "Cuenta creada. El empleado ya no pertenece a EMS. No se envió ningún MD. Comprueba el archivo en OTC.",
  exists: "El usuario ya existe. Se ha conservado su contraseña.",
  archived: "Usuario archivado. Revisa el reingreso en OTC.",
  disabled: "Falta configurar el acceso administrativo de OTC.",
  review: "No se pudo verificar el alta. Revisa Users en OTC antes de repetirla."
};

// Keep account operations in event order, even after an uncertain browser result.
function serializeAccounts(adapter) {
  if (!adapter) return null;
  let previous = Promise.resolve();
  function enqueue(task) {
    const result = previous.then(task);
    previous = result.catch(() => {});
    return result;
  }
  return {
    create: (data, onCreated) => enqueue(async () => {
      const result = await adapter.create(data);
      return result === "created" ? onCreated() : { status: result };
    }),
    hours: (from, to) => enqueue(() => adapter.hours(from, to)),
    listCards: (...args) => enqueue(() => adapter.listCards(...args)),
    deduct: request => enqueue(() => adapter.deduct(request)),
    archive: id => enqueue(() => adapter.archive(id))
  };
}

async function provision(guild, admin, otc, discordId, name) {
  if (!admin) return { status: "disabled" };
  const password = "ems" + String(randomInt(10000)).padStart(4, "0");
  return admin.create({ discordId, name, password }, async () => {
    const { user } = await otc.authenticate({ discordId, password });
    if (String(user.UserName) !== discordId || !user.UserId ||
        (user.CompanyId != null && String(user.CompanyId) !== String(COMPANY_ID))) throw new Error();
    const uid = String(user.UserId);
    let member;
    try {
      // An employee can leave EMS while the web form is being processed.
      member = await guild.members.fetch({ user: discordId, force: true });
    } catch (error) { return { status: error.code === 10007 ? "left" : "blocked", uid }; }
    if (member.id !== discordId || member.user.bot) return { status: "blocked", uid };
    if (!member.roles.cache.has(EMS_ROLE_ID)) return { status: "left", uid };
    try {
      await member.user.send({
        content: [
          "**Tu cuenta de OpenTimeClock está lista**",
          "Empresa · " + COMPANY_NAME,
          "Usuario · `" + discordId + "`",
          "Contraseña · `" + password + "`",
          "Guárdala en privado. Te recomendamos cambiarla al entrar en OTC."
        ].join("\n"),
        allowedMentions: { parse: [] }
      });
      return { status: "sent", uid, password };
    } catch { return { status: "blocked", uid, password }; }
  });
}

function restrictedLog(channel) {
  if (channel.type !== ChannelType.GuildText) return false;
  return [channel.guildId, EMS_ROLE_ID].every(roleId =>
    channel.permissionsFor(roleId)?.has(PermissionFlagsBits.ViewChannel) === false
  );
}

async function notify(client, template, name, discordId, executorId, { status, uid, password, synced }) {
  const created = ["sent", "blocked", "left"].includes(status);
  const reactions = created ? ["✅"] : [];
  if (status !== "sent") reactions.push(status === "exists" ? "ℹ️" : "⚠️");
  if (synced === false && !reactions.includes("⚠️")) reactions.push("⚠️");
  for (const emoji of reactions) {
    try { await template.react(emoji); }
    catch { console.error("No se pudo marcar la plantilla de alta OTC", template.id); }
  }
  const channel = await client.channels.fetch(LOG_CHANNEL_ID, { force: true });
  if (!channel?.isTextBased() || channel.id !== LOG_CHANNEL_ID || channel.guildId !== template.guildId) throw new Error();
  const passwordField = password && restrictedLog(channel)
    ? spoiler(inlineCode(password))
    : password ? "Omitida por permisos del canal" : "—";
  const embed = new EmbedBuilder()
    .setTitle(created ? "➕ Nuevo empleado registrado" : "Alta OTC · Revisar cuenta")
    .setColor(status === "sent" ? 0x2ecc71 : 0xe6a23c)
    .addFields(
      { name: "👤 Nombre IC", value: escapeMarkdown(name), inline: true },
      { name: "🔑 Username", value: discordId, inline: true },
      { name: "🔒 Contraseña", value: passwordField, inline: true },
      { name: "💬 Discord ID", value: discordId, inline: true },
      { name: "🆔 UID OTC", value: uid || "—", inline: true },
      { name: created ? "📅 Fecha de alta" : "📅 Fecha de solicitud", value: "<t:" + Math.floor(Date.now() / 1000) + ":f>", inline: true },
      { name: "🏥 Departamento solicitado", value: department, inline: true },
      { name: "🛡️ Instrucción aprobada por", value: "<@" + executorId + "> · " + executorId, inline: true },
      { name: "Estado", value: notices[status] },
      ...(synced == null ? [] : [{ name: "Google Sheets", value: synced ? "Ficha actualizada." : "Sincronización pendiente. Revisa la configuración." }])
    )
    .setFooter(logFooter());
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

function registerOnboarding(client, config, { admin, otc, sheets }) {
  const store = createJsonStore(config.dataDir, "otc-hires.json", {}, { privateFile: true });
  client.on("emsInstructionApproved", async ({ template, discordId, executorId }) => {
    if (!template || template.guildId !== config.guildId || template.author?.id !== client.user.id ||
        template.channelId !== config.postulations.instructionTemplateChannelId ||
        !snowflake.test(template.id) || !snowflake.test(discordId) || !snowflake.test(executorId)) return;
    const match = /^Nombre Ic: ([\p{L}\p{M}\d .’'/-]{1,27})\nDiscord Id: (\d{17,20})$/u.exec(template.content);
    if (!match || match[2] !== discordId || !/\p{L}/u.test(match[1])) return;
    const name = match[1].trim();
    try {
      const records = store.read();
      if (records[template.id]) return;
      records[template.id] = { discordId, status: "pending" };
      store.write(records);
      const result = await provision(template.guild, admin, otc, discordId, name).catch(() => ({ status: "review" }));
      if (sheets && result.password && ["sent", "blocked"].includes(result.status)) {
        result.synced = await sheets.sync({ type: "hire", discordId, name, password: result.password }).catch(() => false);
      }
      try {
        const current = store.read();
        current[template.id] = { discordId, status: result.status };
        store.write(current);
      } finally {
        await notify(client, template, name, discordId, executorId, result);
      }
    } catch {
      console.error("No se pudo registrar o notificar el alta OTC", template.id);
      await template.react("⚠️").catch(() => {});
    }
  });
}

module.exports = { LOG_CHANNEL_ID, registerOnboarding, serializeAccounts };
