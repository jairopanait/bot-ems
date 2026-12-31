const { createJsonStore } = require("../../storage");
const { stamp } = require("./weekly-cards");

// Read just the EMS members. A role can also be granted directly in Discord.
function weeklyInactivity(client, config) {
  const store = createJsonStore(config.dataDir, "inactivities.json", { entries:{} });
  return async (ids, now) => {
    const guild = client.guilds.cache.get(config.guildId);
    const role = config.inactivity.totalRoleId;
    if (!guild?.roles.cache.has(role)) throw new Error("rol");
    const members = await guild.members.fetch({ user:ids, time:15000 });
    const date = stamp(now).slice(0,10);
    const entries = Object.values(store.read().entries || {});
    const active = new Set();
    for (const [id, member] of members) {
      if (!member.roles.cache.has(role)) continue;
      // Discord removes expired roles at 10:00. Do not mark the next
      // week for a leave that ended on Sunday.
      const leave = entries.find(e=>e.userId===id && e.type==="total" && !e.finished);
      if (leave?.endDate && leave.endDate < date) continue;
      active.add(id);
    }
    return active;
  };
}

module.exports = { weeklyInactivity };
