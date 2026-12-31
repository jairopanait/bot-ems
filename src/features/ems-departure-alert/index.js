const { logFooter } = require("../../log-footer");
const { EmbedBuilder, Events } = require("discord.js");

const CHANNEL_ID = "1129104003771420835";
const WATCHED_ROLE_ID = "1129103467294769214";
const EMS_RANK_ROLE_IDS = [
  "1129103360981745734",
  "1129103357676634113",
  "1129103355126481006",
  "1129103352488271983",
  "1129103349594202253",
  "1129103346872107139",
  "1129573501209165965",
  "1129103343709585468",
  "1129103341520158750",
  "1129103338793877565"
];

function register(client, config) {
  client.on(Events.GuildMemberRemove, async (member) => {
    if (member.guild.id !== config.guildId || !member.roles.cache.has(WATCHED_ROLE_ID)) return;

    // Discord no indica si fue abandono voluntario, expulsión o veto.
    if (!member.user.bot) client.emit("emsDeparture", {
      guildId: member.guild.id, discordId: member.id, source: "discord", eventId: member.joinedTimestamp
    });
    try {
      const channel = await client.channels.fetch(CHANNEL_ID).catch(() => null);
      if (!channel?.isTextBased() || channel.guildId !== config.guildId) {
        throw new Error("Canal de avisos de salida no válido.");
      }

      const rankNames = EMS_RANK_ROLE_IDS
        .map((roleId) => member.roles.cache.get(roleId)?.name)
        .filter(Boolean);

      const embed = new EmbedBuilder()
        .setColor(0x7b1113)
        .setTitle("AVISO ABANDONO DISCORD EMS CON ROL")
        .addFields(
          { name: "Discord ID", value: member.id, inline: true },
          { name: "Nombre Discord", value: member.user.username, inline: true },
          { name: "Nombre / apodo", value: member.displayName || "No disponible", inline: true },
          { name: "Rangos EMS que tenía", value: rankNames.length ? rankNames.join(", ") : "No se encontraron rangos EMS." }
        )
        .setFooter(logFooter());

      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      console.error("No se pudo publicar el aviso de salida EMS:", error);
    }
  });
}

module.exports = { name: "avisos de salida EMS", commands: [], register };
