const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  Events
} = require("discord.js");
const { createJsonStore } = require("../../storage");

const { isDistributionChannel } = require("../voice-distribution");

const ENTER_BUTTON_ID = "h50:enter";
const EXIT_BUTTON_ID = "h50:exit";

function register(client, rootConfig) {
  const config = rootConfig.h50;
  const store = createJsonStore(rootConfig.dataDir, "h50.json", { panelMessageId: null });

  async function publishPanel() {
    const channel = await client.channels.fetch(config.panelChannelId);
    if (!channel?.isTextBased()) throw new Error("El canal del panel H-50 no es válido.");

    const embed = new EmbedBuilder()
      .setTitle("¿Quieres entrar como H-50?")
      .setDescription(
        "Conéctate a un canal de distribución y pulsa **Entrada H-50**. Al salir de distribución perderás el rango automáticamente.\n\n" +
        "Cuando termines, pulsa **Salida H-50** para retirar el rango."
      )
      .setColor(0x1f2240);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(ENTER_BUTTON_ID)
        .setLabel("Entrada H-50")
        .setEmoji("📥")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(EXIT_BUTTON_ID)
        .setLabel("Salida H-50")
        .setEmoji("📤")
        .setStyle(ButtonStyle.Danger)
    );

    const data = store.read();
    if (data.panelMessageId) {
      const existing = await channel.messages.fetch(data.panelMessageId).catch(() => null);
      if (existing) {
        await existing.edit({ embeds: [embed], components: [row] });
        console.log(`Panel H-50 actualizado en el canal ${config.panelChannelId}.`);
        return;
      }
    }

    const message = await channel.send({ embeds: [embed], components: [row] });
    data.panelMessageId = message.id;
    store.write(data);
    console.log(`Panel H-50 publicado en el canal ${config.panelChannelId}.`);
  }

  async function checkVoice(member) {
    if (!member || member.guild.id !== rootConfig.guildId || member.user.bot) return;
    if (!member.roles.cache.has(config.roleId) || isDistributionChannel(member.voice.channelId)) return;
    try {
      await member.roles.remove(config.roleId, "Fuera de los canales de distribución");
    } catch (error) {
      console.error("No se pudo retirar H-50 a", member.id, error);
    }
  }

  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (before.channelId !== after.channelId) return checkVoice(after.member ?? before.member);
  });

  // También cubre una desconexión mientras Discord procesa la entrada.
  client.on(Events.GuildMemberUpdate, (before, after) => {
    if (!before.roles.cache.has(config.roleId)) return checkVoice(after);
  });

  async function reconcile(guild, attempt = 0) {
    if (!guild?.available || guild.id !== rootConfig.guildId) return;
    let members;
    try {
      members = await guild.members.fetch();
    } catch (error) {
      const seconds = error.data?.retry_after;
      if (error.name !== "GatewayRateLimitError" || !Number.isFinite(seconds) ||
          seconds < 0 || attempt >= 2) throw error;
      const delay = Math.ceil(seconds * 1000) + 1000;
      console.log(`Discord ha limitado la consulta de H-50. Se reintentará en ${delay} ms.`);
      await new Promise(resolve => setTimeout(resolve, delay));
      return reconcile(guild, attempt + 1);
    }
    for (const member of members.values()) {
      if (member.roles.cache.has(config.roleId)) await checkVoice(member);
    }
    console.log("Revisión inicial de H-50 completada.");
  }

  let pendingReview;
  function onAvailable(guild) {
    if (!guild?.available || guild.id !== rootConfig.guildId) return;
    if (!pendingReview) {
      pendingReview = reconcile(guild)
        .catch((error) => console.error("Error al revisar H-50:", error))
        .finally(() => { pendingReview = null; });
    }
    return pendingReview;
  }

  client.on(Events.GuildAvailable, onAvailable);
  client.once(Events.ClientReady, () => {
    onAvailable(client.guilds.cache.get(rootConfig.guildId));
    publishPanel().catch((error) => console.error("No se pudo publicar el panel H-50:", error));
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isButton() || ![ENTER_BUTTON_ID, EXIT_BUTTON_ID].includes(interaction.customId)) return;

    if (interaction.guildId !== rootConfig.guildId) return;
    await interaction.deferUpdate().catch(() => {});
    try {
      const member = await interaction.guild.members.fetch(interaction.user.id);
      if (interaction.customId === ENTER_BUTTON_ID) {
        if (!isDistributionChannel(member.voice.channelId)) {
          await checkVoice(member);
          await interaction.followUp({
            content: "Conéctate a un canal de voz de distribución para entrar como H-50.",
            flags: MessageFlags.Ephemeral
          });
          return;
        }
        if (!member.roles.cache.has(config.roleId)) await member.roles.add(config.roleId);
      } else if (member.roles.cache.has(config.roleId)) {
        await member.roles.remove(config.roleId);
      }
    } catch (error) {
      console.error("Error al cambiar el rol H-50:", error);
    }
  });
}

module.exports = { name: "H-50", commands: [], register };
