const { createHash } = require("node:crypto");
const { escapeMarkdown } = require("discord.js");
const { createJsonStore } = require("../../storage");
const { LOG_CHANNEL_ID } = require("./onboarding");
const { iso } = require("./monthly-hours");

const date = day => iso(day).split("-").reverse().join("/");
const hash = text => createHash("sha256").update(text).digest("hex");
const duration = minutes => Math.floor(minutes/60) + "h " + String(minutes%60).padStart(2,"0") + "m";
function pages(week, entries) {
  const people = [...entries].sort((a,b) => a.name.localeCompare(b.name,"es",{sensitivity:"base"}) || a.id.localeCompare(b.id));
  const known = people.filter(p=>!p.missing);
  const worked = known.filter(p=>p.days || p.minutes || p.open).sort((a,b)=>b.minutes-a.minutes);
  const groups = [
    ["Han fichado esta semana", worked],
    ["No han fichado", known.filter(p=>!p.days && !p.minutes && !p.open)],
    ["Pendientes de vincular o revisar", people.filter(p=>p.missing)]
  ];
  const total = known.reduce((n,p)=>n+p.minutes,0);
  const records = known.reduce((n,p)=>n+(p.records ?? p.days),0);
  const title = "📋 Resumen semanal · " + date(week) + " → " + date(week+6);
  const footer = {text:"Global semanal · " + duration(total) + " | " + records +
    (records===1?" registro":" registros") + " · Días con entrada · Madrid"};
  const parts = [];
  let body = "";
  for (const [label, rows] of groups) {
    if (!rows.length) continue;
    const heading = "**" + label + " (" + rows.length + ")**";
    for (const [i,r] of rows.entries()) {
      const name = escapeMarkdown(r.name.replace(/\s+/g," ").trim().slice(0,60));
      const fields = ["**" + name + "**"];
      if (rows === worked) {
        fields.push("`" + duration(r.minutes) + "`", "`" + r.days + "d`");
        const rank = 1 + worked.filter(p=>p.minutes>r.minutes).length;
        if (rank<=3 && r.minutes>=1200) fields.push("Top " + rank);
        if (r.open) fields.push("Turno abierto");
      }
      if (r.inactivity) fields.push("*Inactividad " + r.inactivity + "*");
      if (r.manual) fields.push("Excel manual");
      if (r.review) fields.push("**Expulsión · revisar continuidad**");
      const line = fields.join(" · ");
      const prefix = i===0 ? (body?"\n\n":"") + heading + "\n" : "\n";
      if (body.length + prefix.length + line.length > 4050) {
        parts.push(body);
        body = heading + (i ? " (continuación)" : "") + "\n" + line;
      } else body += prefix + line;
    }
  }
  if (body) parts.push(body);
  return parts.map((description,i)=>({
    color:0x9b59b6, description, footer,
    title:title + (parts.length>1 ? " · " + (i+1) + "/" + parts.length : "")
  }));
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
    const embeds = pages(week,state.entries);
    for (let i=0; i<Math.max(embeds.length,state.messages.length); i++) {
      // If the summary shrinks, retire the extra pages without deleting history.
      const payload = embeds[i] ? {content:"",embeds:[embeds[i]]} :
        {content:"Resumen actualizado en las páginas anteriores.",embeds:[]};
      const digest = hash(JSON.stringify(payload));
      const old = state.messages[i];
      if (old?.digest === digest) continue;
      channel ||= await client.channels.fetch(LOG_CHANNEL_ID);
      if (channel?.id !== LOG_CHANNEL_ID || channel.guildId !== config.guildId || !channel.isTextBased()) throw new Error("canal");
      payload.allowedMentions = {parse:[]};
      const message = old
        ? await channel.messages.edit(old.id,payload)
        : await channel.send({...payload,nonce:hash(config.guildId+":"+week+":"+i).slice(0,24),enforceNonce:true});
      state.messages[i] = { id:message.id, digest };
      store.write(state);
    }
  };
}
module.exports = { weeklyLog, pages };
