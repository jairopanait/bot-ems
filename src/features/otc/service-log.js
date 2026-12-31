const { createHash } = require("node:crypto");
const { escapeMarkdown, PermissionFlagsBits } = require("discord.js");
const { createJsonStore } = require("../../storage");
const { logFooter } = require("../../log-footer");
const { stamp } = require("./weekly-cards");
const { parseOtcDateTime } = require("./time");

const HOURS_CHANNEL_ID = "1588059121322565673";

async function hoursChannel(client, guildId) {
  const channel = await client.channels.fetch(HOURS_CHANNEL_ID, {force:true});
  if (channel?.id !== HOURS_CHANNEL_ID || channel.guildId !== guildId || !channel.isSendable()) {
    throw new Error("canal");
  }
  const permissions = channel.permissionsFor(channel.guild.members.me);
  const {ViewChannel, SendMessages, SendMessagesInThreads, EmbedLinks} = PermissionFlagsBits;
  if (!permissions?.has([ViewChannel, channel.isThread() ? SendMessagesInThreads : SendMessages, EmbedLinks])) {
    throw new Error("permisos");
  }
  return channel;
}

function serviceEmbed({action,name,at,begin}) {
  const entry = action === "in";
  const fields = [{ name:"👤 Empleado", value:escapeMarkdown(name.replace(/\s+/g," ").trim()).slice(0,200) || "EMS", inline:true }];
  const time = ms => stamp(ms).slice(-5);
  if (entry) {
    fields.push({ name:"🕒 Hora", value:time(at), inline:true });
  } else {
    const valid = Number.isFinite(begin) && begin <= at;
    const minutes = Math.floor(at/60000)-Math.floor(begin/60000);
    fields.push(
      { name:"🟢 Entrada", value:valid ? time(begin) : "Sin dato", inline:true },
      { name:"🔴 Salida", value:time(at), inline:true },
      { name:"⏱️ Duración", value:valid ? Math.floor(minutes/60)+"h "+minutes%60+"m" : "Sin dato" }
    );
  }
  return { title:entry ? "🟢 Entrada en Servicio" : "🔴 Salida de Servicio",
    color:entry ? 0x2ecc71 : 0xf1a208, fields, footer:logFooter(at) };
}

// Panel receipts arrive immediately. List View also includes web punches,
// and attaches the OTC card ID to the corresponding rounded panel receipt.
function serviceLog(client, config, now = Date.now) {
  const store = createJsonStore(config.dataDir, "ems-service-" + config.guildId + "-" + HOURS_CHANNEL_ID + ".json",
    { since:now(), events:[] }, {privateFile:true});
  let state, running;
  function load() {
    if (!state) {
      state = store.read();
      store.write(state);
    }
    return state;
  }
  async function deliver() {
    let channel;
    while (true) {
      const e = state.events.find(event=>!event.sent);
      if (!e) return;
      channel ||= await hoursChannel(client,config.guildId);
      await channel.send({ embeds:[serviceEmbed(e)], allowedMentions:{parse:[]}, nonce:e.nonce, enforceNonce:true });
      e.sent = true;
      delete e.name;
      store.write(state);
    }
  }
  function flush() {
    if (!running && state.events.some(e=>!e.sent)) {
      running = deliver().catch(()=>console.warn("Horas EMS: aviso de servicio pendiente de envío."))
        .finally(()=>{running=undefined;});
    }
    return running;
  }
  function queue(events) {
    try {
      const data = load();
      const cutoff = Math.max(data.since, now()-48*3600000);
      const count = data.events.length;
      data.events = data.events.filter(e=>!e.sent || e.at>=cutoff-120000);
      for (const event of events) {
        const {id,action,card,at,panel} = event;
        if (!Number.isFinite(at) || (!panel && at<cutoff)) continue;
        const same = data.events.filter(e=>e.id===id && e.action===action);
        if (same.some(e=>card && e.card===card || panel && e.panel && e.at===at)) continue;
        // Only pair different sources once. Never merge two distinct OTC cards.
        const paired = same.find(e=>e.panel!==panel && !e.paired && !(e.card && card) && Math.abs(e.at-at)<=90000);
        if (paired) {
          paired.card ||= card;
          paired.paired = true;
          continue;
        }
        const nonce = createHash("sha256").update([HOURS_CHANNEL_ID,id,action,card || at].join("/")).digest("hex").slice(0,24);
        data.events.push({...event,nonce});
      }
      if (events.length || data.events.length !== count) store.write(data);
      return flush();
    } catch {
      console.warn("Horas EMS: no se pudo guardar un aviso de servicio.");
    }
  }
  function confirm(id,result) {
    const {action,employeeName,confirmedAt,startedAt,timeZone,card} = result;
    const begin = action==="out" ? parseOtcDateTime(startedAt,timeZone) : undefined;
    return queue([{id,action,name:employeeName || "EMS",at:confirmedAt?.getTime?.(),begin,card,panel:true}]);
  }
  function observe(shifts) {
    const events = [];
    for (const {id,name,card,begin,finish} of shifts) {
      events.push({id,name,card,at:begin,action:"in",panel:false});
      if (finish!==null) events.push({id,name,card,begin,at:finish,action:"out",panel:false});
    }
    return queue(events.sort((a,b)=>a.at-b.at));
  }
  function start() {
    queue([]);
    setInterval(()=>queue([]),60000).unref();
  }
  return {start,confirm,observe};
}

module.exports = { HOURS_CHANNEL_ID, hoursChannel, serviceLog };
