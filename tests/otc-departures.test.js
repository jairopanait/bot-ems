const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Events } = require("discord.js");
const { lookupEmployee, registerDepartures } = require("../src/features/otc/departures");

const discordId = "123456789012345678";
const employee = { userName: discordId, role: "Employee", email: "private" };
const page = (data, nextRecord = "-1") => ({ ok: true, json: async () => ({ statusCode: "SUCCESS", data, nextRecord }) });

test("T1 consulta por POST y comprueba el nombre de usuario exacto en todas las páginas", async () => {
  const calls = [];
  const result = await lookupEmployee(discordId, "private", async (url, opts) => {
    assert.equal(opts.method, "POST");
    assert.ok(!url.includes("private"));
    const body = JSON.parse(opts.body);
    assert.equal(body.cmd, "api/t1QueryUsers");
    assert.equal(body.companyId, "136217");
    calls.push(body.nextRecord);
    return calls.length === 1 ? page([{ ...employee, userName: discordId + "0" }], "1") : page([employee]);
  });
  assert.deepEqual(calls, ["0", "1"]);
  assert.match(result, /Empleado localizado/);
  assert.doesNotMatch(result, /private/);
});

test("T1 no da por verificada una cuenta ambigua, protegida o con datos incompletos", async () => {
  for (const response of [page([]), page([employee, employee]), page([{ ...employee, role: "Admin" }]),
    page([employee], "0"), { ok: false }]) {
    assert.doesNotMatch(await lookupEmployee(discordId, "token", async () => response), /Empleado localizado/);
  }
  assert.match(await lookupEmployee(discordId, "", () => assert.fail()), /Sin token/);
});

test("Registro acotado al servidor, persistente, sin duplicados ni secretos ante errores", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "otc-departures-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const logs = [];
  let queries = 0;
  function start() {
    const client = new EventEmitter();
    client.channels = { fetch: async id => {
      assert.equal(id, "1586462175713558608");
      return { guildId: "ems", isTextBased: () => true, send: async p => logs.push(p) };
    } };
    registerDepartures(client, { guildId: "ems", dataDir }, { lookup: async () => {
      queries++;
      throw new Error("private");
    } });
    return client.listeners("emsDeparture")[0];
  }
  const receive = start();
  const event = { guildId: "ems", discordId, source: "renuncia", eventId: "42" };
  await receive({ ...event, guildId: "otro" });
  await receive({ ...event, source: "demotion" });
  await receive({ ...event, discordId: "invalid" });
  await Promise.all([receive(event), receive(event)]);
  await start()(event);
  await receive({ ...event, source: "expulsion" });
  await receive({ ...event, source: "discord" });
  assert.equal(queries, 3);
  assert.equal(logs.length, 3);
  assert.match(JSON.stringify(logs[2].embeds), /Salida del servidor/);
  const data = fs.readFileSync(path.join(dataDir, "otc-departures.json"), "utf8");
  assert.doesNotMatch(data + JSON.stringify(logs), /private/);
  assert.deepEqual(Object.values(JSON.parse(data)).map(r => r.status), ["pending", "pending", "pending"]);
});

test("Los tres flujos de Discord emiten la baja solo al finalizar y nunca por descenso", async () => {
  const client = new EventEmitter();
  client.user = { id: "bot" };
  const events = [];
  client.on("emsDeparture", event => events.push(event));
  const output = { guildId: "ems", isTextBased: () => true, send: async () => {} };
  client.channels = { fetch: async () => output };
  const guild = { id: "ems", channels: client.channels };
  const member = {
    guild, id: discordId, user: { username: "test", id: discordId }, joinedTimestamp: 123,
    roles: { cache: new Map([["1129103467294769214", { id: "1129103467294769214" }]]), set: async () => member },
    setNickname: async () => {}
  };
  guild.members = {
    me: { permissions: { has: () => true } },
    fetch: async id => id === "admin" ? { roles: { cache: new Set(["admin"]) } } : member
  };
  const config = {
    guildId: "ems", timezone: "Europe/Madrid",
    faction: { guildId: "ems", triggerChannelId: "in", outputChannelId: "out", preservedRoleIds: [], rolesToAdd: [] },
    resignations: { allowedRoleIds: ["admin"], preservedRoleIds: [], exitRoleId: "exit", outputChannelId: "out" }
  };
  const message = {
    id: "msg", author: { id: "admin" }, inGuild: () => true, guild, guildId: "ems", channelId: "in",
    mentions: { users: new Map([[discordId, member.user]]) }, content: "<@" + discordId + ">", createdAt: new Date(),
    reply: async () => ({ id: "control" }), channel: { ...output, messages: { fetch: async () => null } }
  };
  const select = (customId, value) => ({
    customId, user: message.author, values: [value], isStringSelectMenu: () => true, isButton: () => false,
    isModalSubmit: () => false, update: async () => {}, deferUpdate: async () => {}, editReply: async () => {}
  });
  require("../src/features/faction").register(client, config);
  const send = client.listeners(Events.MessageCreate)[0];
  const choose = client.listeners(Events.InteractionCreate)[0];
  await send(message);
  await choose(select("faction:action:msg", "demotion"));
  await send(message);
  await choose(select("faction:action:msg", "expulsion"));
  assert.equal(events.length, 0);
  await choose(select("faction:reason:msg", "hours"));
  require("../src/features/resignations").register(client, config);
  await client.listeners(Events.MessageCreate)[1]({ ...message, content: "!renuncia " + message.content });
  assert.equal(events.length, 1);
  await client.listeners(Events.InteractionCreate)[1](select("resignation:blacklist:msg", "no"));
  require("../src/features/ems-departure-alert").register(client, config);
  const leave = client.listeners(Events.GuildMemberRemove)[0];
  await leave({ ...member, roles: { cache: new Map() } });
  await leave(member);
  assert.deepEqual(events.map(e => e.source), ["expulsion", "renuncia", "discord"]);
  assert.deepEqual(events.map(e=>e.executorId),["admin","admin",undefined]);
  assert.ok(events.every(e => e.discordId === discordId && e.guildId === "ems"));
});

test("Archiva las tres clases de baja y conserva el acceso local si OTC no confirma", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "otc-archive-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const logs = [], ids = [], revoked = [];
  const client = new EventEmitter();
  client.channels = { fetch: async () => ({ guildId: "ems", isTextBased: () => true, send: async p => logs.push(p.embeds[0]) }) };
  const outcomes = [{status:"archived",name:"Ana Pérez",uid:"97312"}, "alreadyArchived", "protected", "error"];
  registerDepartures(client, { guildId: "ems", dataDir }, {
    admin: { archive: async id => {
      ids.push(id);
      const outcome = outcomes.shift();
      if (outcome === "error") throw new Error("private");
      return outcome;
    } },
    onArchived: id => revoked.push(id)
  });
  const receive = client.listeners("emsDeparture")[0];
  for (const [i, source] of ["discord", "expulsion", "renuncia", "discord"].entries()) {
    await receive({ guildId: "ems", discordId, eventId: String(i), source, executorId:"123456789012345679", executorName:"gestor" });
  }
  assert.deepEqual(ids, Array(4).fill(discordId));
  assert.deepEqual(revoked, [discordId, discordId]);
  assert.match(logs[0].title, /Empleado Archivado/);
  assert.deepEqual(logs[0].fields.slice(0,2).map(f=>f.value),["Ana Pérez","97312"]);
  assert.match(logs[0].fields[2].value,/Automático/);
  assert.match(logs[0].footer.text,/^Doctor Salidorro anda trabajando \(/);
  assert.match(logs[1].fields[2].value,/gestor/);
  assert.match(JSON.stringify(logs[2]), /protegida/);
  assert.match(logs[3].title, /pendiente/);
  assert.doesNotMatch(JSON.stringify(logs), /private/);
});
