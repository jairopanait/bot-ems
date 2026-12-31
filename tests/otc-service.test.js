const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { serviceLog } = require("../src/features/otc/service-log");
const { sendCommandLog } = require("../src/features/command-logs");

const begin = Date.parse("2027-01-03T03:18:00Z");
const finish = begin+37*60000;
const id = "123456789012345678";
const shift = {id, name:"Persona de prueba", card:"725", begin, finish};
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),"ems-service-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const posted = [];
  const channel = {id:"1588059121322565673",guildId:"g",isSendable:()=>true,isThread:()=>false,
    guild:{members:{me:{}}},permissionsFor:()=>({has:()=>true}),send:async p=>posted.push(p)};
  const client = {channels:{fetch:async id=>{assert.equal(id,channel.id);return channel;}}};
  let time = begin-60000;
  return {posted,channel,advance:ms=>{time=ms;},create:()=>serviceLog(client,{guildId:"g",dataDir},()=>time)};
}

test("Avisos del panel con pie de Madrid, sin duplicar la web ni las correcciones o mostrar credenciales",async t=>{
  const f=fixture(t), log=f.create();
  const result={employeeName:shift.name,credential:"sensible",timeZone:"Europe/Madrid"};
  f.advance(begin+25000);
  await log.confirm(id,{...result,action:"in",confirmedAt:new Date(begin+25000)});
  await log.observe([{...shift,finish:null}]);
  f.advance(finish+10000);
  await log.confirm(id,{...result,action:"out",card:"725",startedAt:"2027-01-03 04:18:00",confirmedAt:new Date(finish+10000)});
  await f.create().observe([shift]);
  await f.create().observe([{...shift,finish:finish-600000}]);
  assert.equal(f.posted.length,2);
  const [a,b]=f.posted.map(m=>m.embeds[0]);
  assert.match(a.title,/Entrada en Servicio/);
  assert.match(b.title,/Salida de Servicio/);
  assert.deepEqual(a.fields.map(v=>v.value),[shift.name,"04:18"]);
  assert.deepEqual(b.fields.map(v=>v.value),[shift.name,"04:18","04:55","0h 37m"]);
  assert.equal(b.footer.text,"Doctor Salidorro anda trabajando (03/01/2027 04:55)");
  assert.doesNotMatch(JSON.stringify(f.posted),/sensible|123456789012345678/);
});

test("Al activar no publica el histórico y detecta la salida de un turno ya abierto",async t=>{
  const f=fixture(t);
  f.advance(begin+1000);
  const log=f.create();
  await log.observe([{...shift,finish:null},{...shift,card:"701",begin:begin-100000,finish:begin-2000}]);
  assert.equal(f.posted.length,0);
  f.advance(finish);
  await log.observe([shift]);
  await f.create().observe([shift]);
  assert.equal(f.posted.length,1);
  assert.match(f.posted[0].embeds[0].title,/Salida/);
});

test("Dos fichajes web distintos y reintento tras no poder enviar en Discord",async t=>{
  const f=fixture(t), log=f.create();
  const send=f.channel.send;
  f.channel.send=async()=>{throw new Error("red");};
  f.advance(finish+50000);
  const entries=[shift,{...shift,card:"726",begin:finish+30000,finish:null}];
  await log.observe(entries);
  assert.equal(f.posted.length,0);
  f.channel.send=send;
  await f.create().observe(entries);
  assert.equal(f.posted.length,3);
  assert.equal(new Set(f.posted.map(m=>m.nonce)).size,3);
});

test("El log de comandos conserva su canal y usa el mismo pie con fecha en horario de verano",async()=>{
  let posted;
  const client={channels:{fetch:async id=>{
    assert.equal(id,"1568442270120808569");
    return {isTextBased:()=>true,guildId:"g",send:async p=>{posted=p;}};
  }}};
  await sendCommandLog(client,{guildId:"g"},{guildId:"g",executorId:id,targetIds:[],command:"/test",createdAt:new Date("2027-06-30T22:15Z")});
  assert.equal(posted.embeds[0].toJSON().footer.text,"Doctor Salidorro anda trabajando (01/07/2027 00:15)");
});
