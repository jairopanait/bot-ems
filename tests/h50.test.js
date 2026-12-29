const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Events } = require("discord.js");
const { register } = require("../src/features/h50");

test("H-50 requiere voz de distribución y se retira al salir", async () => {
  const client = new EventEmitter();
  register(client, { guildId: "ems", dataDir: ".", h50: { roleId: "h50" } });
  const cache = new Set();
  const guild = { id: "ems", available: true };
  const member = {
    guild, user: {}, voice: { channelId: null },
    roles: { cache, add: id => cache.add(id), remove: id => cache.delete(id) }
  };
  guild.members = { fetch: async id => id ? member : [member] };
  const enter = () => client.listeners(Events.InteractionCreate)[0]({
    guild, guildId: guild.id, user: { id: "1" }, customId: "h50:enter",
    isButton: () => true, deferUpdate: async () => {}, followUp: async () => {}
  });
  async function move(channelId) {
    const before = { ...member.voice, member };
    member.voice.channelId = channelId;
    await client.listeners(Events.VoiceStateUpdate)[0](before, { channelId, member });
  }
  await enter();
  assert.equal(cache.size, 0);
  for (const destination of [null, "otro"]) {
    await move("1129104126429638717");
    await enter();
    await move("1552712460094537849");
    assert.ok(cache.has("h50"));
    await move(destination);
    assert.equal(cache.size, 0);
  }
  cache.add("h50");
  await client.listeners(Events.GuildAvailable)[0](guild);
  assert.equal(cache.size, 0);
});

test("H-50 espera el límite de Discord sin duplicar la revisión de arranque", async t => {
  const client = new EventEmitter();
  register(client, { guildId: "ems", dataDir: ".", h50: { roleId: "h50" } });
  let fetches = 0;
  const guild = { id: "ems", available: true };
  const cache = new Set(["h50"]);
  const member = {
    guild, user: {}, voice: { channelId: null },
    roles: { cache, remove: id => cache.delete(id) }
  };
  guild.members = { fetch: async () => {
    if (++fetches === 1) throw Object.assign(new Error(), {
      name: "GatewayRateLimitError", data: { retry_after: 29.416 }
    });
    return [member];
  } };
  const waits = [];
  t.mock.method(globalThis, "setTimeout", (resolve, ms) => { waits.push(ms); resolve(); });
  const review = client.listeners(Events.GuildAvailable)[0];
  await Promise.all([review(guild), review(guild)]);
  assert.deepEqual(waits, [30416]);
  assert.equal(fetches, 2);
  assert.equal(cache.size, 0);
});
