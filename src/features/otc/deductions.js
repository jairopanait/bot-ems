const { randomUUID } = require("node:crypto");
const path = require("node:path");
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, escapeMarkdown
} = require("discord.js");
const { createJsonStore } = require("../../storage");
const { stamp, monday } = require("./weekly-cards");

const prefix = "otc-rest:";
const row = (...items) => new ActionRowBuilder().addComponents(...items);
const button = (action, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(prefix + action).setLabel(label).setStyle(style);
const field = (id, label, limit, style = TextInputStyle.Short) => row(
  new TextInputBuilder().setCustomId(id).setLabel(label).setMaxLength(limit).setStyle(style).setRequired(true)
);
const privateReply = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
const duration = n => Math.floor(n / 60) + "h " + n % 60 + "m";
const span = c => stamp(c.start) + " → " + stamp(c.end);
const statuses = {
  pending: "Pendiente de decisión",
  approved: "Aprobada · pendiente de aplicar en OTC",
  rejected: "Rechazada",
  manual: "Aplicación confirmada por un superior en OTC"
};
const unresolved = r => ["pending", "approved"].includes(r.status);
const reviewChannelId = "1129103832346017842";

function selection(session, page) {
  const offset = page * 25;
  const select = new StringSelectMenuBuilder().setCustomId(prefix + "pick:" + session.token)
    .setPlaceholder("Elige tu fichaje cerrado")
    .addOptions(session.cards.slice(offset, offset + 25).map((c, i) => ({
      label: span(c), description: duration((c.end - c.start) / 60000), value: String(offset + i)
    })));
  const components = [row(select)];
  const nav = [];
  if (page) nav.push(button("page:" + session.token + ":" + (page - 1), "Anterior"));
  if (offset + 25 < session.cards.length) nav.push(button("page:" + session.token + ":" + (page + 1), "Siguiente"));
  if (nav.length) components.push(row(...nav));
  return { content: "**Restar horas · Esta semana**\nLa solicitud y el motivo se publicarán en <#" + reviewChannelId + ">. No incluyas información privada.\n" + session.source + " · Hora de Madrid", components };
}

function review(r) {
  const embed = new EmbedBuilder().setTitle("Resta de horas · " + statuses[r.status])
    .setColor(r.status === "pending" ? 0xe67e22 : 0x7b1113)
    .addFields(
      { name: "Empleado", value: escapeMarkdown(r.name).slice(0, 200) + " · " + r.userId },
      { name: "Fichaje · Madrid", value: span(r) },
      { name: "Tiempo solicitado", value: duration(r.minutes), inline: true },
      { name: "Salida propuesta", value: stamp(r.end - 60000 * r.minutes), inline: true },
      { name: "Motivo", value: escapeMarkdown(r.reason).slice(0, 1024) }
    ).setFooter({ text: r.source }).setTimestamp(r.created);
  const items = [];
  if (r.status === "pending") {
    embed.setDescription("Aceptar registra la decisión. La salida deberá corregirse en List View → Edit.");
    items.push(button("approve:" + r.id, "Aceptar", ButtonStyle.Success), button("reject:" + r.id, "Denegar", ButtonStyle.Danger));
  } else if (r.status === "approved") {
    embed.setDescription("Verifica usuario, entrada y salida original antes de editar. Si ya está corregido, no vuelvas a descontar.");
    items.push(button("done:" + r.id, "Ya lo apliqué en OTC", ButtonStyle.Primary));
  }
  return { embeds: [embed], components: items.length ? [row(...items)] : [], allowedMentions: { parse: [] } };
}

function createDeductions({ client, config, credentials, otc, weekly, now, roleId, channelId }) {
  const store = createJsonStore(path.join(config.dataDir, "otc-private"), "deductions-" + config.guildId + ".json", {}, { privateFile: true });
  const sessions = new Map();
  const allowed = member => member?.roles?.cache?.has(roleId) && !member.user?.bot;

  async function open(i) {
    await i.deferReply(privateReply);
    const id = i.user.id;
    const credential = credentials.get(id);
    if (!credential) return i.editReply("Vincula primero tu cuenta con ENTRADA o SALIDA.");
    const { user } = await otc.authenticate({ discordId: id, credential });
    if (String(user.UserName) !== id) return i.editReply("No se pudo verificar tu cuenta.");
    const { cards, source } = await weekly.search(id);
    const closed = (cards || []).filter(c => c.username === id && c.end && c.end > c.start && c.end <= now() &&
      stamp(c.start).slice(0, 10) >= monday(now()));
    if (!closed.length) return i.editReply("No hay fichajes cerrados disponibles de esta semana. " + source + ".");
    const session = { cards: closed, source, token: randomUUID(), deadline: now() + 300000 };
    sessions.set(id, session);
    setTimeout(() => { if (sessions.get(id) === session) sessions.delete(id); }, 300000).unref();
    return i.editReply(selection(session, 0));
  }

  async function employee(i, action, token, arg) {
    const id = i.user.id;
    const session = sessions.get(id);
    const reply = content => i.reply({ ...privateReply, content });
    if (!session || session.token !== token || now() >= session.deadline) return reply("Selección caducada. Pulsa RESTAR HORAS.");
    if (action === "page" && i.isButton() && /^\d+$/.test(arg) && Number(arg) * 25 < session.cards.length) {
      return i.update(selection(session, Number(arg)));
    }
    if (action === "pick" && i.isStringSelectMenu()) {
      const index = i.values[0];
      if (!/^\d+$/.test(index) || !session.cards[index]) return reply("Fichaje no válido.");
      session.selected = session.cards[index];
      session.form = randomUUID();
      return i.showModal(new ModalBuilder().setCustomId(prefix + "send:" + token + ":" + session.form)
        .setTitle("Restar · " + stamp(session.selected.start)).addComponents(
          field("hours", "Horas a restar", 3), field("minutes", "Minutos a restar", 2),
          field("reason", "Motivo (visible para todo el canal)", 500, TextInputStyle.Paragraph)));
    }
    if (action !== "send" || !i.isModalSubmit() || !session.form || session.form !== arg) return reply("Formulario no válido.");
    const c = session.selected;
    const read = key => i.fields.getTextInputValue(key).trim();
    const h = read("hours"), m = read("minutes"), reason = read("reason");
    const minutes = Number(h) * 60 + Number(m);
    if (!/^\d{1,3}$/.test(h) || !/^\d{1,2}$/.test(m) || Number(m) > 59 || !minutes || !reason) {
      return reply("Indica el motivo y un tiempo positivo, con minutos entre 0 y 59.");
    }
    if (minutes * 60000 >= c.end - c.start) return reply("La resta debe ser menor que la duración del fichaje.");
    if (stamp(c.start).slice(0, 10) < monday(now())) return reply("La semana ha cambiado. Vuelve a abrir RESTAR HORAS.");
    sessions.delete(id);
    await i.deferUpdate();
    const channel = await client.channels.fetch(reviewChannelId, { force: true }).catch(() => null);
    if (!channel?.isTextBased() || channel.guildId !== config.guildId) {
      return i.editReply({ content: "No se pudo acceder al canal de solicitudes. Vuelve a intentarlo.", components: [] });
    }
    const records = store.read();
    if (Object.values(records).some(r => r.userId === id && r.start === c.start &&
        (unresolved(r) || (r.status === "manual" && r.end === c.end)))) {
      return i.editReply({ content: "Ya hay una solicitud para ese fichaje. Comprueba su estado antes de repetirla.", components: [] });
    }
    const request = {
      id: randomUUID(), userId: id, name: c.name, start: c.start, end: c.end,
      source: session.source, minutes, reason, created: now(), status: "pending"
    };
    records[request.id] = request;
    store.write(records);
    try {
      await channel.send(review(request));
    } catch {
      const current = store.read();
      if (current[request.id]?.status === "pending") {
        delete current[request.id];
        store.write(current);
      }
      return i.editReply({ content: "No se pudo publicar la solicitud. Pulsa RESTAR HORAS para reintentarlo.", components: [] });
    }
    return i.editReply({ content: "Solicitud enviada a los responsables · " + span(c) + " · " + duration(minutes), components: [] });
  }

  async function reviewer(i, action, key) {
    const reply = content => i.reply({ ...privateReply, content });
    if (i.guildId !== config.guildId || i.channelId !== reviewChannelId || !allowed(i.member)) {
      return reply("No tienes permiso para gestionar restas en este canal.");
    }
    // Read, check and commit synchronously before any notification, including across simultaneous clicks.
    const records = store.read();
    const r = Object.hasOwn(records, key) && records[key];
    if (!r || r.status !== (action === "done" ? "approved" : "pending")) return reply("Esta solicitud ya se gestionó o no existe.");
    if (r.userId === i.user.id) return reply("Otra persona debe gestionar tu solicitud.");
    if (action === "done") {
      r.status = "manual";
      r.completedBy = i.user.id;
      r.completedAt = now();
    } else {
      r.status = action === "approve" ? "approved" : "rejected";
      r.reviewer = i.user.id;
      r.decidedAt = now();
    }
    store.write(records);
    const result = review(r);
    client.users.send(r.userId, {
      content: "Resta de " + duration(r.minutes) + " · " + span(r) + "\n" + statuses[r.status],
      allowedMentions: { parse: [] }
    }).catch(() => {});
    return i.update({ content: "", ...result });
  }

  async function handle(i) {
    if (i.guildId && i.guildId !== config.guildId) return;
    try {
      if (i.customId === "otc:subtract" && i.isButton() && i.guildId && i.channelId === channelId) return await open(i);
      const [action, key, arg] = i.customId.slice(prefix.length).split(":");
      if (["approve", "reject", "done"].includes(action) && i.isButton()) return await reviewer(i, action, key);
      if (i.guildId && i.channelId === channelId) return await employee(i, action, key, arg);
    } catch {
      const content = "No se pudo confirmar la operación. Comprueba la solicitud antes de repetirla.";
      if (i.deferred) await i.editReply({ content }).catch(() => {});
      else if (!i.replied) await i.reply({ ...privateReply, content }).catch(() => {});
    }
  }

  return { handle };
}

module.exports = { createDeductions, prefix };
