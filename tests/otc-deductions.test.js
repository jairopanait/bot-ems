const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { MessageFlags } = require("discord.js");
const { createDeductions } = require("../src/features/otc/deductions");
const roleId = "1135516317097660538";

const employee = "123456789012345678";
const admin = "123456789012345679";
const second = "123456789012345670";
const channelId = "panel";
const reviewId = "1129103832346017842";
const card = { username: employee, name: "Prueba", start: Date.parse("2026-12-22T16:56Z"), end: Date.parse("2026-12-22T19:46Z") };
const fields = { hours: "0", minutes: "30", reason: "Pausa" };
const buttonId = (message, label) => message.components.flatMap(r => r.components).find(b => b.label === label).custom_id;

function setup(t, cards = [card]) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ems-restas-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const posts = [], replies = [];
  let time = Date.parse("2026-12-24T11:00Z");
  const members = new Map([employee, admin, second, "otro"].map(id => [id, {
    id, user: { id }, roles: { cache: new Set(id === "otro" ? [] : [roleId]) },
  }]));
  const channel = {
    guildId: "guild", isTextBased: () => true,
    send: async body => posts.push(JSON.parse(JSON.stringify(body)))
  };
  const client = {
    user: { id: "bot" },
    channels: { fetch: async id => { assert.equal(id, reviewId); return channel; } },
    users: { send: async (id, body) => replies.push({ id, body }) }
  };
  const restart = () => createDeductions({
    config: { dataDir, guildId: "guild" }, roleId, channelId, client, now: () => time,
    credentials: { get: () => "private-value" },
    otc: { authenticate: async () => ({ user: { UserName: employee } }) },
    weekly: { search: async id => { assert.equal(id, employee); return { cards, source: "Recibos" }; } }
  });
  let workflow = restart();
  async function send(customId, user = employee, data, location) {
    let output;
    const capture = async m => { output = JSON.parse(JSON.stringify(m)); };
    await workflow.handle({
      guildId: location === "dm" ? null : "guild", channel,
      channelId: location || (/^otc-rest:(approve|reject|done):/.test(customId) ? reviewId : channelId),
      customId, user: { id: user }, member: members.get(user),
      isButton: () => data === undefined, isModalSubmit: () => typeof data === "object",
      isStringSelectMenu: () => typeof data === "string", values: [data],
      fields: { getTextInputValue: key => data[key] },
      deferReply: async opts => assert.equal(opts.flags, MessageFlags.Ephemeral),
      deferUpdate: async () => {}, reply: capture, editReply: capture, update: capture, showModal: capture
    });
    return output;
  }
  async function form() {
    const menu = await send("otc:subtract");
    return send(menu.components[0].components[0].custom_id, employee, "0");
  }
  async function submit() {
    const modal = await form();
    return send(modal.custom_id, employee, fields);
  }
  const stored = () => fs.readFileSync(path.join(dataDir, "otc-private/deductions-guild.json"), "utf8");
  return {
    members, channel, posts, replies, form, submit, send, expire: () => { time += 300001; },
    restart: () => { workflow = restart(); }, stored
  };
}

test("Solo ofrece fichajes propios cerrados. La selección es privada, personal y caduca", async t => {
  const { send, expire } = setup(t, [{ ...card, end: null }, { ...card, username: second }, card]);
  const menu = await send("otc:subtract");
  assert.match(menu.content, /1129103832346017842/);
  const picker = menu.components[0].components[0];
  assert.equal(picker.options.length, 1);
  assert.match(picker.options[0].label, /17:56.*20:46/);
  assert.match((await send(picker.custom_id, second, "0")).content, /caducada/);
  expire();
  assert.match((await send(picker.custom_id, employee, "0")).content, /caducada/);
});

test("Rechaza valores inválidos, resta total y reenvíos sin divulgar credenciales", async t => {
  const ctx = setup(t);
  const modal = await ctx.form();
  for (const [hours, minutes] of [["0","0"], ["0","60"], ["2","50"], ["3","0"], ["-1","0"]]) {
    const reply = await ctx.send(modal.custom_id, employee, { ...fields, hours, minutes });
    assert.equal(reply.flags, MessageFlags.Ephemeral);
    assert.equal(ctx.posts.length, 0);
  }
  await ctx.send(modal.custom_id, employee, fields);
  assert.match((await ctx.send(modal.custom_id, employee, fields)).content, /caducada/);
  assert.match((await ctx.submit()).content, /Ya hay/);
  assert.equal(ctx.posts.length, 1);
  assert.match(JSON.stringify(ctx.posts[0]), /20:16/);
  assert.doesNotMatch(ctx.stored() + JSON.stringify(ctx.posts), /private-value/);
});

test("La decisión en el canal original comprueba rol, impide autoaprobación y resiste dos clics y reinicios", async t => {
  const ctx = setup(t);
  await ctx.submit();
  ctx.restart();
  const id = buttonId(ctx.posts[0], "Aceptar");
  for (const location of ["dm", "otro"]) {
    assert.match((await ctx.send(id, admin, undefined, location)).content, /permiso/);
  }
  ctx.members.get(admin).roles.cache.clear();
  assert.match((await ctx.send(id, admin)).content, /permiso/);
  assert.match((await ctx.send(id, employee)).content, /Otra persona/);
  ctx.members.get(admin).roles.cache.add(roleId);
  const results = await Promise.all([ctx.send(id, admin), ctx.send(id, second)]);
  assert.equal(results.filter(r => r.content?.includes("ya se gestionó")).length, 1);
  assert.equal(ctx.replies.length, 1);
  assert.match(ctx.replies[0].body.content, /pendiente de aplicar/);
  const queue = results.find(r => r.embeds);
  await ctx.send(buttonId(queue, "Ya lo apliqué en OTC"), second);
  assert.equal(Object.values(JSON.parse(ctx.stored()))[0].status, "manual");
  assert.match((await ctx.submit()).content, /Ya hay/);
});

test("Canal público con botones visibles, pero solo el rol indicado acepta o deniega", async t => {
  const ctx = setup(t);
  await ctx.submit();
  assert.equal(ctx.posts.length, 1);
  const post = ctx.posts[0];
  assert.match(JSON.stringify(post), /Pausa/);
  const approve = buttonId(post, "Aceptar");
  const reject = buttonId(post, "Denegar");
  ctx.members.get("otro").roles.cache.add("1483489497705611408");
  for (const id of [approve, reject]) {
    const reply = await ctx.send(id, "otro");
    assert.equal(reply.flags, MessageFlags.Ephemeral);
    assert.match(reply.content, /permiso/);
    assert.equal(Object.values(JSON.parse(ctx.stored()))[0].status, "pending");
    assert.equal(ctx.replies.length, 0);
  }
  const result = await ctx.send(reject, admin);
  assert.equal(result.components.length, 0);
  assert.match(ctx.replies[0].body.content, /Rechazada/);
  assert.match((await ctx.send(approve, second)).content, /ya se gestionó/);
});

test("Si no se publica la solicitud, el empleado puede volver a enviarla", async t => {
  const ctx = setup(t);
  const original = ctx.channel.send;
  ctx.channel.send = async () => { throw new Error("Missing permissions"); };
  assert.match((await ctx.submit()).content, /No se pudo publicar/);
  assert.equal(ctx.posts.length, 0);
  ctx.channel.send = original;
  await ctx.submit();
  assert.equal(ctx.posts.length, 1);
});

test("Sin Reports, los recibos de salida sobreviven al reinicio solo en su servidor y semana", async t => {
  const { createWeeklyCards } = require("../src/features/otc/weekly-cards");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ems-semana-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let time = card.end;
  const start = (guildId = "ems") => createWeeklyCards({ guildId, dataDir }, () => time);
  start().remember(employee, {
    employeeName: "Prueba", action: "out", confirmedAt: new Date(card.end),
    startedAt: "2026-12-22 17:56:00", timeZone: "Europe/Madrid"
  });
  const session = start();
  assert.equal((await session.search(employee)).cards[0].end, card.end);
  assert.equal((await start("otro").search(employee)).cards.length, 0);
  const filename = path.join(dataDir, "otc-private/week-ems.json");
  assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  time = Date.parse("2026-12-27T23:00:00Z");
  assert.equal((await session.search(employee)).cards.length, 0);
  assert.ok(!fs.readFileSync(filename, "utf8").includes(employee));
});
