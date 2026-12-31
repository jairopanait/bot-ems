const { logFooter } = require("../../log-footer");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, escapeMarkdown
} = require("discord.js");
const { createJsonStore } = require("../../storage");
const { safeExit } = require("./timecards-web");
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
  applying: "Aplicando en OTC…",
  applied: "Aplicada y verificada en OTC",
  review: "Sin confirmar · revisar en OTC",
  cancelled: "Cerrada sin aplicar",
  rejected: "Rechazada",
  manual: "Aplicación confirmada por un superior en OTC"
};
const unresolved = r => ["pending", "approved", "applying", "review"].includes(r.status);
const reviewChannelId = "1129103832346017842";

function selection(session, page) {
  const offset = page * 25;
  const select = new StringSelectMenuBuilder().setCustomId(prefix + "pick:" + session.token)
    .setPlaceholder("Elige tu fichaje cerrado")
    .addOptions(session.cards.slice(offset, offset + 25).map((c, i) => ({
      label: span(c), description: duration(Math.floor((c.end - c.start) / 60000)), value: String(offset + i)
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
    .setColor(unresolved(r) ? 0xe67e22 : ["applied", "manual"].includes(r.status) ? 0x218654 : 0x7b1113)
    .addFields(
      { name: "Empleado", value: escapeMarkdown(r.name).slice(0, 200) + " · " + r.userId },
      { name: "Fichaje · Madrid", value: span(r) },
      { name: "Tiempo solicitado", value: duration(r.minutes), inline: true },
      { name: "Salida propuesta", value: stamp(r.end - 60000 * r.minutes), inline: true },
      { name: "Motivo", value: escapeMarkdown(r.reason).slice(0, 1024) }
    ).setFooter(logFooter(r.created));
  if (r.source) embed.addFields({ name: "Origen", value: r.source });
  const items = [];
  if (r.reviewer) embed.addFields({ name: "Revisado por", value: "<@" + r.reviewer + ">" });
  if (r.status === "pending") {
    embed.setDescription(r.cardId
      ? "Aceptar descontará el tiempo en OTC si el fichaje sigue intacto."
      : "Revisión manual. Aceptar solo registra la decisión. Comprueba el fichaje en OTC.");
    items.push(button("approve:" + r.id, "Aceptar", ButtonStyle.Success), button("reject:" + r.id, "Denegar", ButtonStyle.Danger));
  } else if (r.status === "applying") {
    embed.setDescription("Espera la comprobación de la salida. No edites el turno mientras tanto.");
  } else if (r.status === "applied") {
    embed.setDescription("Salida confirmada en OTC · " + stamp(r.confirmedEnd));
  } else if (["approved", "review"].includes(r.status)) {
    embed.setDescription("Comprueba el turno en List View antes de actuar. Si la salida ya coincide con la propuesta, no vuelvas a descontar.");
    items.push(button("cancel:" + r.id, "Cerrar sin aplicar"));
    items.push(button("done:" + r.id, "Ya lo apliqué en OTC", ButtonStyle.Primary));
  }
  return { embeds: [embed], components: items.length ? [row(...items)] : [], allowedMentions: { parse: [] } };
}

function createDeductions({ client, config, credentials, otc, admin, weekly, now, roleId, channelId }) {
  const store = createJsonStore(path.join(config.dataDir, "otc-private"), "deductions-" + config.guildId + ".json", {}, { privateFile: true });
  const sessions = new Map();
  const allowed = member => member?.roles?.cache?.has(roleId) && !member.user?.bot;

  const searching = new Set();
  async function open(i) {
    const id = i.user.id;
    if (searching.has(id)) return i.reply({ ...privateReply, content: "Ya estoy consultando tus fichajes." });
    searching.add(id);
    try { return await loadCards(i); } finally { searching.delete(id); }
  }

  async function loadCards(i) {
    await i.deferReply(privateReply);
    const id = i.user.id;
    const credential = credentials.get(id);
    if (!credential) return i.editReply("Vincula primero tu cuenta con ENTRADA o SALIDA.");
    const { user } = await otc.authenticate({ discordId: id, credential });
    if (String(user.UserName) !== id) return i.editReply("No se pudo verificar tu cuenta.");
    const uid = String(user.UserId);
    let cards, source;
    if (admin && /^[1-9]\d*$/.test(uid)) {
      try {
        const time = now();
        cards = await admin.listCards(id, uid, monday(time), stamp(time).slice(0, 10));
        source = "Fichajes verificados en OTC";
        console.log("Restas OTC: consulta de List View completada.");
      } catch {
        console.warn("Restas OTC: no se pudo consultar List View. Solo revisión manual.");
      }
    }
    if (!cards) {
      const fallback = await weekly.search(id);
      cards = fallback.cards;
      source = fallback.source + " · Solo revisión manual";
    }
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
        (unresolved(r) || (["manual", "applied"].includes(r.status) && r.end === c.end)))) {
      return i.editReply({ content: "Ya hay una solicitud para ese fichaje. Comprueba su estado antes de repetirla.", components: [] });
    }
    const request = {
      id: randomUUID(), userId: id, name: c.name, start: c.start, end: c.end,
      source: session.source, minutes, reason, created: now(), status: "pending"
    };
    if (c.uid && c.cardId && admin) {
      try {
        safeExit(request);
        request.uid = c.uid;
        request.cardId = c.cardId;
      } catch { request.source += " · Solo revisión manual"; }
    }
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
    const finalizing = action === "done" || action === "cancel";
    if (!r || !(finalizing ? ["approved", "review"].includes(r.status) : r.status === "pending")) {
      return reply("Esta solicitud ya se gestionó o no existe.");
    }
    if (r.userId === i.user.id) return reply("Otra persona debe gestionar tu solicitud.");
    if (finalizing) {
      r.status = action === "done" ? "manual" : "cancelled";
      r.completedBy = i.user.id;
      r.completedAt = now();
    } else {
      r.status = action === "reject" ? "rejected" : r.cardId && admin ? "applying" : "approved";
      r.reviewer = i.user.id;
      r.decidedAt = now();
    }
    if (r.status === "applying") r.messageId = i.message?.id;
    store.write(records);
    if (r.status === "applying") {
      // The durable claim precedes the first await. A second click or a restart
      // must never submit a second Save, even if Discord did not see our reply.
      try {
        await i.deferUpdate();
        await i.editReply({ content: "", ...review(r) });
        const exit = safeExit(r);
        const result = await admin.deduct(r);
        if (result?.cardId !== r.cardId || result.end !== exit) throw new Error();
        r.status = "applied";
        console.log("Restas OTC: salida corregida y verificada.");
        r.confirmedEnd = exit;
        r.completedAt = now();
      } catch {
        r.status = "review";
        console.warn("Restas OTC: operación sin confirmar. Revisar la solicitud en Discord.");
      }
      const latest = store.read();
      if (latest[key]?.status !== "applying") return;
      latest[key] = r;
      store.write(latest);
      notify(r);
      const payload = { content: "", ...review(r) };
      if (i.deferred) {
        try { return await i.editReply(payload); }
        catch { return i.message.edit(payload); }
      }
      return i.update(payload);
    }
    notify(r);
    return i.update({ content: "", ...review(r) });
  }

  function notify(r) {
    client.users.send(r.userId, {
      content: "Resta de " + duration(r.minutes) + " · " + span(r) + "\n" + statuses[r.status] +
        (r.status === "applied" ? " · Nueva salida " + stamp(r.confirmedEnd) : ""),
      allowedMentions: { parse: [] }
    }).catch(() => {});
  }

  async function recover() {
    const records = store.read();
    const interrupted = Object.values(records).filter(r => r.status === "applying");
    if (!interrupted.length) return;
    for (const r of interrupted) r.status = "review";
    store.write(records);
    const channel = await client.channels.fetch(reviewChannelId);
    if (channel?.guildId !== config.guildId) return;
    for (const r of interrupted) {
      notify(r);
      if (r.messageId) await channel.messages.edit(r.messageId, review(r))
        .catch(() => console.warn("Restas OTC: no se pudo actualizar la revisión pendiente."));
    }
  }

  async function handle(i) {
    if (i.guildId && i.guildId !== config.guildId) return;
    try {
      if (i.customId === "otc:subtract" && i.isButton() && i.guildId && i.channelId === channelId) return await open(i);
      const [action, key, arg] = i.customId.slice(prefix.length).split(":");
      if (["approve", "reject", "done", "cancel"].includes(action) && i.isButton()) return await reviewer(i, action, key);
      if (i.guildId && i.channelId === channelId) return await employee(i, action, key, arg);
    } catch {
      const content = "No se pudo confirmar la operación. Comprueba la solicitud antes de repetirla.";
      if (i.deferred) await i.editReply({ content }).catch(() => {});
      else if (!i.replied) await i.reply({ ...privateReply, content }).catch(() => {});
    }
  }

  return { handle, recover };
}

module.exports = { createDeductions, prefix };
