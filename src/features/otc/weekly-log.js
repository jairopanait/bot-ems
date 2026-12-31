const { createHash } = require("node:crypto");
const { escapeMarkdown } = require("discord.js");
const { createJsonStore } = require("../../storage");
const { LOG_CHANNEL_ID } = require("./onboarding");
const { iso } = require("./monthly-hours");

const date = day => iso(day).split("-").reverse().join("/");
const hash = text => createHash("sha256").update(text).digest("hex");
function pages(week, entries) {
  const people = [...entries].sort((a,b) => a.name.localeCompare(b.name,"es",{sensitivity:"base"}) || a.id.localeCompare(b.id));
  const parts = [];
  for (let i=0;i<people.length;i+=15) {
    const lines = people.slice(i,i+15).map(r=>{
      const name = escapeMarkdown(r.name.replace(/\s+/g," ").trim().slice(0,40));
      if (r.missing) return name + " · Pendiente de revisión";
      const rank = 1 + people.filter(p => p.minutes > r.minutes).length;
      const top = rank <= 3 && r.minutes >= 1200 ? " · Top " + rank : "";
      const duration = Math.floor(r.minutes/60) + "h " + String(r.minutes%60).padStart(2,"0") + "m";
      return name + " · **" + duration + "** · " + r.days + (r.days===1?" día":" días") + top +
        (r.open ? " · Abierto" : "") + (r.manual ? " · Excel manual" : "");
    });
    parts.push("**EMS · " + date(week) + " al " + date(week+6) + " · " + (parts.length+1) + "/" +
      Math.ceil(people.length/15) + "**\nHoras cerradas en OTC y días distintos con entrada · Madrid\n\n" + lines.join("\n"));
  }
  return parts;
}

function weeklyLog(client, config) {
  const store = createJsonStore(config.dataDir, "ems-weekly-log-" + config.guildId + ".json", {}, {privateFile:true});
  return async (week, report) => {
    if (!report.length) return;
    const saved = store.read();
    if (saved.week > week) return;
    const state = saved.week === week ? saved : {week, messages:[], entries:[]};
    // Keep the names that belonged to the closed week even after a departure.
    const entries = new Map(state.entries.map(r=>[r.id,r]));
    for (const row of report) {
      if (!row.missing || !entries.has(row.id)) entries.set(row.id,row);
    }
    state.entries = [...entries.values()];
    let channel;
    for (const [i,content] of pages(week,state.entries).entries()) {
      const digest = hash(content);
      const old = state.messages[i];
      if (old?.digest === digest) continue;
      channel ||= await client.channels.fetch(LOG_CHANNEL_ID);
      if (channel?.id !== LOG_CHANNEL_ID || channel.guildId !== config.guildId || !channel.isTextBased()) throw new Error("canal");
      const payload = { content, allowedMentions:{parse:[]} };
      const message = old
        ? await channel.messages.edit(old.id,payload)
        : await channel.send({...payload,nonce:hash(config.guildId+":"+week+":"+i).slice(0,24),enforceNonce:true});
      state.messages[i] = { id:message.id, digest };
      store.write(state);
    }
  };
}
module.exports = { weeklyLog, pages };
