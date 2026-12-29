const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { ChannelType, Events, PermissionFlagsBits } = require("discord.js");
const { registerOnboarding, serializeAccounts } = require("../src/features/otc/onboarding");
const postulations = require("../src/features/postulations");

const discordId = "900000000000000001";
const executorId = "900000000000000002";
const channelId = "1129103823496020029";
const messageId = "900000000000000003";
const name = "María Del Río";
const content = "Nombre Ic: " + name + "\nDiscord Id: " + discordId;

function fixture(t, scenario = "created") {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "otc-hires-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const config = { dataDir, guildId: "ems", postulations: {
    instructionTemplateChannelId: channelId, oralCommandRoleIds: ["teacher"],
    oralApprovedRoleIds: ["student"], oralApprovalRemoveRoleIds: [],
    instructionDeliveryChannelId: "delivery", announcementChannelId: "announcement"
  } };
  const client = new EventEmitter();
  const log = [], dm = [], marks = [], attempts = [], checks = [];
  client.user = { id: "bot" };
  const template = { guildId: "ems", channelId, author: client.user, content, id: messageId, react: async x => marks.push(x) };
  client.channels = { fetch: async id => ({
    id, guildId: "ems", type: ChannelType.GuildText, isTextBased: () => true,
    permissionsFor: role => scenario === "unknown" ? null : {
      has: bit => bit === PermissionFlagsBits.ViewChannel &&
        ((role === "ems" && scenario === "public") || (role === "1129103467294769214" && scenario === "employees"))
    },
    send: async body => log.push({ id, body })
  }) };
  template.guild = { members: { fetch: async ({ user: id }) => ({
    id, roles: { cache: new Set(scenario === "left" ? [] : ["1129103467294769214"]) },
    user: { send: async body => {
      if (scenario === "blocked") throw new Error(JSON.stringify(body));
      dm.push({ id, body });
    } }
  }) } };
  const admin = serializeAccounts(scenario === "disabled" ? null : {
    create: async data => {
      attempts.push(data);
      if (scenario === "error") throw new Error(data.password);
      return ["exists", "archived"].includes(scenario) ? scenario : "created";
    }
  });
  const otc = { authenticate: async data => {
    checks.push(data);
    return { user: { UserId: "7654321", UserName: scenario === "mismatch" ? executorId : discordId } };
  } };
  registerOnboarding(client, config, { admin, otc });
  const event = { template, discordId, executorId };
  const receive = client.listeners("emsInstructionApproved")[0];
  const saved = () => fs.readFileSync(path.join(dataDir, "otc-hires.json"), "utf8");
  return { client, config, event, receive, log, dm, marks, attempts, checks, saved };
}

test("Alta única con la misma contraseña en el MD y bajo spoiler en el canal privado", async t => {
  const f = fixture(t);
  await Promise.all([f.receive(f.event), f.receive(f.event)]);
  registerOnboarding(f.client, f.config, {});
  await f.client.listeners("emsInstructionApproved")[1](f.event);
  assert.equal(f.attempts.length, 1);
  const { password } = f.attempts[0];
  assert.match(password, /^ems\d{4}$/);
  assert.deepEqual(f.attempts, [{ discordId, name, password }]);
  assert.deepEqual(f.checks, [{ discordId, password }]);
  assert.deepEqual(f.marks, ["✅"]);
  assert.equal(f.dm.length, 1);
  assert.equal(f.dm[0].id, discordId);
  for (const value of [password, discordId, "EMS-LANARANJARP"]) assert.ok(f.dm[0].body.content.includes(value));
  assert.equal(f.log.length, 1);
  assert.equal(f.log[0].id, "1586462175713558608");
  const out = JSON.stringify(f.log);
  for (const value of [name, discordId, executorId, "7654321", "Enfermero/a Aprendiz"]) assert.ok(out.includes(value));
  assert.ok(!f.saved().includes(password));
  const fields = f.log[0].body.embeds[0].toJSON().fields;
  assert.equal(fields.find(field => field.name.includes("Contraseña")).value, "||`" + password + "`||");
  assert.equal(out.split(password).length, 2);
});

test("Omite la contraseña si el canal es público, visible para EMS o con permisos desconocidos", async t => {
  for (const scenario of ["public", "employees", "unknown"]) {
    const f = fixture(t, scenario);
    await f.receive(f.event);
    assert.ok(f.dm[0].body.content.includes(f.attempts[0].password));
    assert.match(JSON.stringify(f.log), /Omitida por permisos/);
    assert.doesNotMatch(f.saved() + JSON.stringify(f.log), /ems\d{4}/);
  }
});

test("Rechaza otras plantillas, autores, servidores, canales y destinatarios", async t => {
  const f = fixture(t);
  for (const patch of [{ guildId: "otro" }, { channelId: "otro" }, { author: { id: executorId } },
    { content: content.replace(discordId, executorId) }, { content: content.replace(name, "<@123>") }]) {
    await f.receive({ ...f.event, template: { ...f.event.template, ...patch } });
  }
  assert.deepEqual([f.attempts.length, f.dm.length, f.log.length], [0, 0, 0]);
});

test("No reenvía contraseñas ni oculta errores de entrega, validación o configuración", async t => {
  for (const scenario of ["blocked", "left", "disabled", "exists", "archived", "error", "mismatch"]) {
    const f = fixture(t, scenario);
    await f.receive(f.event);
    assert.deepEqual(f.marks, ["blocked", "left"].includes(scenario) ? ["✅", "⚠️"] : [scenario === "exists" ? "ℹ️" : "⚠️"]);
    assert.equal(f.dm.length, 0);
    assert.equal(f.log.length, 1);
    assert.doesNotMatch(f.saved(), /ems\d{4}/);
    if (scenario === "blocked") {
      assert.match(JSON.stringify(f.log), /No se confirmó el MD/);
      assert.ok(JSON.stringify(f.log).includes("||`" + f.attempts[0].password + "`||"));
    } else assert.doesNotMatch(JSON.stringify(f.log), /ems\d{4}/);
    if (scenario === "left") assert.match(JSON.stringify(f.log), /Comprueba el archivo/);
    if (scenario === "disabled") assert.deepEqual(f.attempts, []);
  }
});

test("La cola de archivo espera el alta y continúa después de un error", async () => {
  const order = [];
  const admin = serializeAccounts({
    create: async () => "created",
    archive: async () => order.push("archive")
  });
  const hire = admin.create({}, async () => { await Promise.resolve(); order.push("hire"); throw new Error(); });
  await Promise.all([assert.rejects(hire), admin.archive(discordId)]);
  assert.deepEqual(order, ["hire", "archive"]);
});

test("!instruccion completa el formulario del alumno y marca el mensaje publicado tras asignar el rango", async t => {
  const f = fixture(t);
  const order = [];
  const student = { id: discordId, roles: { cache: new Set(), add: async role => order.push(role) }, setNickname: async () => {} };
  const instructor = { id: executorId, roles: { cache: new Set(["teacher"]) } };
  const guild = { id: "ems", members: { fetch: async id => id === executorId ? instructor : student } };
  const modal = {
    user: student, customId: "postulations:instruction-form:" + messageId, fields: { getTextInputValue: () => name },
    deferReply: async () => {}, editReply: async () => {}
  };
  const opener = {
    user: student, showModal: async () => {},
    awaitModalSubmit: async ({ filter }) => {
      assert.equal(filter({ ...modal, customId: "other" }), false);
      assert.equal(filter(modal), true);
      return modal;
    }
  };
  const fetchLog = f.client.channels.fetch;
  f.client.channels.fetch = async id => id === "1586462175713558608" ? fetchLog(id) : {
    guildId: "ems", isTextBased: () => true, send: async body => {
      if (id === "delivery") return { edit: async () => {}, delete: async () => {}, awaitMessageComponent: async () => opener };
      if (id === channelId) return { ...f.event.template, content: body.content };
      order.push(id);
    }
  };
  postulations.register(f.client, f.config);
  const receive = f.client.listeners(Events.MessageCreate)[0];
  f.client.removeListener("emsInstructionApproved", f.receive);
  let result;
  f.client.on("emsInstructionApproved", event => { order.push("alta"); result = f.receive(event); });
  await receive({ inGuild: () => true, guildId: "ems", guild, id: messageId, author: instructor,
    content: "!instruccion <@" + discordId + ">", delete: async () => {} });
  await result;
  assert.deepEqual(order, ["student", "announcement", "alta"]);
  assert.deepEqual(f.marks, ["✅"]);
  assert.equal(f.attempts[0].name, name);
});
