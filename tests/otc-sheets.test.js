const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { createSheetSync, googleApi, plan, dayNumber } = require("../src/features/otc/sheets");
const { registerOnboarding, serializeAccounts } = require("../src/features/otc/onboarding");
const { registerDepartures } = require("../src/features/otc/departures");

const discordId = "987654321012345678";
const now = () => Date.parse("2026-12-31T23:10:00Z");
const hire = { type: "hire", discordId, name: "Luis Demo", password: "ems1000", day: 46388 };
const leave = { type: "leave", discordId, day: 46420 };
function fixture() {
  const sheets = [{ title: "Personal Totales", sheetId: 1, rows: {
    5: [, "Nombre IC", "Discord ID", "Alta", "Baja", , , , , "Clave OTC"],
    6: [, "Luis Demo", "987654321012345679", , , 2, "Enfermero", "=a", "=b", "privada", "=c", "=d"],
    7: [, , , , , , , "=a", "=b", , "=c", "=d"]
  } }];
  let day = 46384;
  for (const [i, title] of "Enero Febrero Marzo Abril Mayo Junio Julio Agosto Septiembre Octubre Noviembre Diciembre".split(" ").entries()) {
    const dates = [];
    for (let j = 0; j < [5,4,4,4,5,4,4,5,4,5,4,4][i]; j++, day += 7) dates[4+j*3] = day;
    sheets.push({ title: title+" 27", sheetId: i+2, rows: {
      4: dates, 5: [, "Ap.", "Esp.", "Nombre IC y Discord ID"],
      6: [, false, false, "Luis Demo · 987654321012345679"],
      7: [, true, false], 8: [, false, false, , 0], 9: [, false, false]
    } });
  }
  return sheets;
}
function apply(sheets, requests) {
  for (const {updateCells:u, updateDimensionProperties:d} of requests) {
    if (u) {
      const row = sheets[u.start.sheetId-1].rows[u.start.rowIndex+1];
      row[u.start.columnIndex] = Object.values(u.rows[0].values[0].userEnteredValue || {})[0];
    } else sheets[d.range.sheetId-1].rows[d.range.startIndex+1].hidden = d.properties.hiddenByUser;
  }
}
function config(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),"ems-google-"));
  t.after(() => fs.rmSync(dataDir, { recursive:true, force:true }));
  return { dataDir, guildId:"ems", emsSheets:{id:"doc"},postulations:{instructionTemplateChannelId:"altas"} };
}
test("Alta de Madrid conserva ID como texto, fórmulas, homónimos y filas con pruebas o datos", () => {
  assert.equal(dayNumber(now()), hire.day);
  const a=fixture();
  apply(a, plan(a,hire));
  assert.deepEqual(Array.from(a[0].rows[7].slice(1)),[hire.name,discordId,hire.day,undefined,undefined,undefined,"=a","=b",hire.password,"=c","=d"]);
  assert.equal(a[0].rows[6][9],"privada");
  assert.equal(a[1].rows[9][3],hire.name+" · "+discordId);
  assert.deepEqual(plan(a,hire),[]);
  assert.throws(()=>plan(a,{...hire,password:"ems9999"}),/alta-existente/);
  assert.throws(()=>plan(a,{...hire,discordId:Number(discordId)}),/evento/);
});
test("Baja quita la clave, conserva el historial y oculta el registro semanal activo y futuro",()=>{
  const a=fixture();
  apply(a,plan(a,hire));
  a[2].rows[9]=[,true,true,hire.name+" · "+discordId,1.25];
  a[3].rows[9]=[,false,false,hire.name+" · "+discordId];
  apply(a,plan(a,leave));
  assert.equal(a[0].rows[7][9],undefined);
  assert.equal(a[0].rows[7][4],leave.day);
  assert.equal(a[0].rows[7].hidden,true);
  assert.equal(a[1].rows[9].hidden,false);
  assert.equal(a[2].rows[9].hidden,true);
  assert.equal(a[2].rows[9][4],1.25);
  assert.equal(a[3].rows[9].hidden,true);
  assert.equal(a[0].rows[6][9],"privada");
  apply(a,plan(a,{...leave,day:leave.day+1}));
  assert.equal(a[0].rows[7][4],leave.day);
});
test("Una columna desplazada, un ID ambiguo o una ficha sin espacio nunca se sobrescriben",()=>{
  const a=fixture();
  assert.deepEqual(plan(a,leave),[]);
  a[0].rows[7][1]="Pendiente";
  assert.throws(()=>plan(a,hire),/sin-filas/);
  a[0].rows[6][2]=a[0].rows[7][2]=discordId;
  assert.throws(()=>plan(a,leave),/id-duplicado/);
  a[0].rows[5][9]="Otra cosa";
  assert.throws(()=>plan(a,leave),/plantilla/);
  assert.throws(()=>googleApi({ id:"doc" }),/config/);
});
test("Una caída de Google no duplica el alta, no deja la clave en claro y sobrevive al reinicio",async t=>{
  const c=config(t), a=fixture();
  const api={read:async()=>a,write:async()=>{throw new Error(hire.password)}};
  assert.equal(await createSheetSync(c,{api,now}).sync(hire),false);
  for(const f of fs.readdirSync(c.dataDir,{recursive:true}).filter(x=>x.endsWith(".json"))) {
    assert.ok(!fs.readFileSync(path.join(c.dataDir,f),"utf8").includes(hire.password));
  }
  let calls=0;
  api.write=async b=>{calls++; apply(a,b)};
  const sync=createSheetSync(c,{api,now});
  assert.equal(await sync.retry(),true);
  await sync.retry();
  assert.equal(calls,1);
  assert.equal(a[0].rows[7][9],hire.password);
});
test("Un abandono posterior cancela un alta que espera a Google",async t=>{
  const a=fixture(), c=config(t);
  const sync=createSheetSync(c,{now,api:{read:async()=>a,write:async b=>apply(a,b)}});
  await Promise.all([sync.sync(hire),sync.sync(leave)]);
  assert.equal(a[0].rows[7][2],undefined);
});
test("Las altas verificadas y las bajas de Discord se enlazan, sin registrar cuentas protegidas o no verificadas",async t=>{
  const c=config(t),client=new EventEmitter(),events=[];
  const sheets={sync:async data=>events.push(data)};
  client.user={id:"bot"};
  client.channels={fetch:async id=>({id,guildId:"ems",isTextBased:()=>true,send:async()=>{}})};
  const admin=serializeAccounts({create:async()=>"created",archive:async()=>"archived"});
  let user={UserId:23,UserName:discordId};
  registerOnboarding(client,c,{admin,otc:{authenticate:async()=>({user})},sheets});
  const template={id:"900000000000000003",author:client.user,channelId:"altas",guildId:"ems",
    content:"Nombre Ic: Luis Demo\nDiscord Id: "+discordId,react:async()=>{},
    guild:{members:{fetch:async()=>({id:discordId,user:{send:async()=>{}},roles:{cache:new Set(["1129103467294769214"])}})}}};
  const receive=client.listeners("emsInstructionApproved")[0];
  const event={template,discordId,executorId:"900000000000000002"};
  await receive(event);
  await receive(event);
  user={UserId:23,UserName:"otro"};
  await receive({...event,template:{...template,id:"900000000000000004"}});
  registerDepartures(client,c,{admin,sheets});
  await client.listeners("emsDeparture")[0]({guildId:"ems",source:"expulsion",eventId:"1",discordId});
  assert.deepEqual(events.map(x=>x.type),["hire","leave"]);
  assert.match(events[0].password,/^ems\d{4}$/);
  assert.equal(events[1].discordId,discordId);
});

test("El adaptador usa el libro indicado y rechaza enlaces públicos antes de consultar celdas",async t=>{
  const { JWT }=require("google-auth-library");
  t.mock.method(JWT.prototype,"getAccessToken",async()=>({token:"mock"}));
  const options={id:"sheet123",account:JSON.stringify({client_email:"demo@example.iam.gserviceaccount.com",private_key:"mock"})};
  for (const acl of [undefined, [{type:"anyone"}], [{type:"user"},{type:"domain"}]]) {
    let count=0;
    const api=googleApi(options, async url=>{
      count++;
      assert.match(url,/drive\/v3\/files\/sheet123/);
      return {ok:true,json:async()=>({capabilities:{canEdit:true},permissions:acl})};
    });
    await assert.rejects(api.read(),/privacidad/);
    assert.equal(count,1);
  }
  const input=fixture();
  const api=googleApi(options, async (url,options)=>{
    if(url.includes("/drive/v3/")) return {ok:true,json:async()=>({capabilities:{canEdit:true},permissions:[{type:"user"}]})};
    if(options.method==="POST"){
      assert.equal(url,"https://sheets.googleapis.com/v4/spreadsheets/sheet123:batchUpdate");
      apply(input,JSON.parse(options.body).requests);
      return {ok:true,json:async()=>({})};
    }
    const ranges=new URL(url).searchParams.getAll("ranges");
    assert.equal(ranges.length,13);
    const sheets=input.map(({title,sheetId,rows},idx)=>{
      const startRow=idx?3:4;
      const rowData=Array.from({length:95-startRow},(_,i)=>({
        values:Array.from((rows[startRow+1+i]||[]).slice(1),value=>{
          if(value==null) return {};
          const key=typeof value==="string"&&value.startsWith("=")?"formulaValue":
            typeof value==="boolean"?"boolValue":typeof value==="number"?"numberValue":"stringValue";
          return {userEnteredValue:{[key]:value}};
        })
      }));
      return {properties:{title,sheetId},data:[{startRow,startColumn:1,rowData}]};
    });
    return {ok:true,json:async()=>({sheets})};
  });
  await api.write(plan(await api.read(),hire));
  assert.equal(input[0].rows[7][2],discordId);
  assert.equal(input[1].rows[9][3],hire.name+" · "+discordId);
});
