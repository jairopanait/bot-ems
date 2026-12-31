const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { hoursPlan, groupShifts, windowFor, promotion } = require("../src/features/otc/monthly-hours");
const { createSheetSync } = require("../src/features/otc/sheets");

const id = "123456789012345678", other = "123456789012345679";
const now = Date.parse("2027-01-05T11:00:00Z");
const base = { users: [id,other], shifts: [
  { id, card:"1", start:"2027-01-03 23:30:00", end:"2027-01-04 01:45:00" },
  { id, card:"2", start:"2027-01-04 14:15:00", end:"2027-01-04 15:00:00" },
  { id, card:"3", start:"2027-01-05 10:00:00", end:"0000-00-00 00:00:00" }
] };
function fixture(){
  const master = { sheetId:1, title:"Personal Totales", rows:{
    5:[,"Nombre IC","Discord ID","Alta","Baja"],6:[,"Test",id],7:[,"Test",other]
  } };
  const jan = { sheetId:2,title:"Enero 27",rows:{
    4:[,,,,46384,,,46391,,,46398,,,46405,,,46412],5:[,,,"Nombre IC y Discord ID"],
    6:[,true,false,"Test · "+other],7:[,true,false,"Test · "+id]
  } };
  const feb = { sheetId:3,title:"Febrero 27",rows:{
    4:[,,,,46419,,,46426,,,46433,,,46440],5:[,,,"Nombre IC y Discord ID"]
  } };
  return [master,jan,feb];
}
function apply(book,requests){
  for(const {updateCells:{start,rows}} of requests){
    const row=book[start.sheetId-1].rows[start.rowIndex+1] ||= [];
    rows[0].values.forEach((v,i)=>{row[start.columnIndex+i]=Object.values(v.userEnteredValue || {})[0];});
  }
}

test("Corta a medianoche de Madrid, deduplica fichajes, omite abiertos y reserva el cero para el cierre",()=>{
  const book=fixture();
  const data={...base,shifts:[...base.shifts,base.shifts[0]]};
  const {requests}=hoursPlan(book,data,46384,now);
  apply(book,requests);
  assert.match(book[1].rows[7][4],/^=\(30\+/);
  assert.match(book[1].rows[7][7],/^=\(150\+/);
  assert.match(book[1].rows[6][4],/^=\(0\+/);
  assert.equal(book[1].rows[6][7],undefined);
  assert.equal(book[1].rows[7][10],undefined);
  assert.equal(book[1].rows[7][1],true);
  assert.equal(book[2].rows[6],undefined);
  assert.deepEqual(hoursPlan(book,data,46384,now).requests,[]);
});

test("Recalcula salidas corregidas sin sobrescribir horas, rango o incidencia manuales",()=>{
  const book=fixture();
  Object.assign(book[1].rows[7], {4:0.25,5:"Enfermero",6:"Aviso 1"});
  apply(book,hoursPlan(book,base,46384,now).requests);
  const updated=structuredClone(base);
  updated.shifts[1].end="2027-01-04 14:45:00";
  const {requests}=hoursPlan(book,updated,46384,now);
  assert.equal(requests.length,1);
  apply(book,requests);
  assert.deepEqual(book[1].rows[7].slice(4,7),[0.25,"Enfermero","Aviso 1"]);
  assert.match(book[1].rows[7][7],/^=\(135\+/);
  assert.match(book[1].rows[7][8],/MATCH\(INDEX\(\$K\$200/);
  assert.match(promotion(9,4),/\$AH\$200/);
});

test("Al cambiar de mes añade la fila activa por ID, excluye bajas y respeta la fecha de alta",()=>{
  const book=fixture();
  book[0].rows[7][4]=46405;
  book[0].rows[6][3]=46419;
  const data={users:base.users,shifts:[{id,card:"5",start:"2027-01-31 23:50:00",end:"2027-02-01 01:30:00"}]};
  apply(book,hoursPlan(book,data,46405,Date.parse("2027-02-04T11:00Z")).requests);
  assert.equal(book[2].rows[6][3],"Test · "+id);
  assert.equal(book[2].rows[7],undefined);
  assert.match(book[2].rows[6][4],/^=\(90\+/);
  assert.equal(book[1].rows[7][16],undefined);
});

test("Un ID ambiguo o un solapamiento impide imputar horas a esa persona",()=>{
  assert.equal(groupShifts({...base,users:[id,id]},now).size,0);
  assert.equal(groupShifts({...base,shifts:[...base.shifts,{...base.shifts[0],card:"4"}]},now).has(id),false);
  const book=fixture();
  book[1].rows[8]=[,,,"Otra · "+id];
  const {requests}=hoursPlan(book,base,46384,now);
  assert.ok(requests.every(r=>r.updateCells.start.rowIndex===5));
  assert.throws(()=>hoursPlan(book,{users:[],shifts:[]},46384,now),/identidades/);
});

test("Incluye el domingo anterior y recupera las semanas perdidas al volver a arrancar",()=>{
  assert.deepEqual(windowFor(now),{since:46384,from:"2026-12-27",to:"2027-01-05",week:46391});
  assert.equal(windowFor(Date.parse("2027-03-01T10:00Z"),46391).since,46391);
  assert.equal(windowFor(Date.parse("2026-12-27T18:00Z")),null);
  assert.equal(windowFor(Date.parse("2028-01-27T10:00Z")),null);
});

test("Si OTC falla no pone ceros y una nueva lectura es idempotente",async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"ems-hours-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const config={dataDir,guildId:"g",emsSheets:{id:"doc"}};
  const book=fixture();
  let calls=0;
  const api={read:async()=>book,write:async requests=>{calls++;apply(book,requests);}};
  const admin={hours:async()=>{throw new Error("sin red");}};
  const sync=createSheetSync(config,{api,admin,now:()=>now});
  assert.equal(await sync.refreshHours(),false);
  assert.equal(calls,0);
  admin.hours=async()=>base;
  await sync.refreshHours();
  await sync.refreshHours();
  assert.equal(calls,1);
});

test("Al ordenar mueve con el ID la clave, el saldo importado, las pruebas y las horas sin cambiar las fórmulas fijas",()=>{
  const { ordered } = require("../src/features/otc/sheet-order");
  const book=fixture();
  const master=book[0].rows, jan=book[1].rows;
  master[5][12]="Horas del 28/12 ya incluidas en F";
  master[6][1]="Zeta";
  master[6][9]="clave1";
  master[6][12]=0.2;
  master[6][7]="=H6";
  master[7][1]="Álvaro";
  master[7][9]="clave2";
  jan[6][3]="Zeta · "+other;
  jan[7][3]="Álvaro · "+id;
  jan[7][2]=true;
  jan[7][6]="Aviso 1";
  const changes = hoursPlan(book,base,46384,now).requests;
  apply(book,ordered(book,changes));
  assert.equal(master[6][1],"Álvaro");
  assert.equal(master[6][2],other);
  assert.equal(master[6][9],"clave2");
  assert.equal(master[6][7],"=H6");
  assert.equal(master[7][9],"clave1");
  assert.equal(master[7][12],0.2);
  assert.equal(jan[6][2],true);
  assert.equal(jan[6][3],"Álvaro · "+id);
  assert.match(jan[6][4],/^=\(30\+/);
  assert.equal(jan[6][5],promotion(6,0));
  assert.equal(jan[6][6],"Aviso 1");
  assert.deepEqual(ordered(book,[]),[]);
  assert.match(promotion(9,0,4),/\$T9/);
  assert.match(promotion(9,0,4),/\$U9/);
});

test("El lunes cierra en Madrid incluso con horario de verano y cuenta días de entrada, no turnos",()=>{
  const {nextMonday}=require("../src/features/otc/monthly-hours");
  assert.equal(new Date(nextMonday(now)).toISOString(),"2027-01-10T23:00:00.000Z");
  assert.equal(new Date(nextMonday(Date.parse("2027-03-26T14:00Z"))).toISOString(),"2027-03-28T22:00:00.000Z");
  const data=structuredClone(base);
  data.shifts.push({id,card:"4",start:"2027-01-03 02:00:00",end:"2027-01-03 03:00:00"});
  const result=hoursPlan(fixture(),data,46384,now);
  const closed=result.report.find(v=>v.id===id);
  assert.equal(closed.days,1);
  assert.equal(closed.minutes,90);
  assert.equal(result.closedWeek,46384);
  assert.equal(result.report.find(v=>v.id===other).days,0);
  assert.equal(hoursPlan(fixture(),{users:[id],shifts:[]},46384,Date.parse("2026-12-31T12:00Z")).report.length,0);
});

test("Informe solo en el canal semanal, sin reenvíos al reiniciar, actualiza el original tras cerrar un turno",async t=>{
  const {weeklyLog}=require("../src/features/otc/weekly-log");
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"ems-week-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const posted=[], edited=[];
  const log = {id:"1588059121322565673",guildId:"g",isSendable:()=>true,isThread:()=>false,
    guild:{members:{me:{}}},permissionsFor:()=>({has:()=>true}),
    send:async msg=>{posted.push(msg);return {id:String(posted.length)};},
    messages:{edit:async(id,msg)=>{ edited.push(msg);return {id}; }}};
  const start=()=>weeklyLog({channels:{fetch:async id=>{assert.equal(id,log.id);return log;}}},{dataDir,guildId:"g"});
  const list=Array.from({length:56},(_,i)=>({id:String(i),name:"EMS "+i,days:2,minutes:1300-i,open:i===0}));
  await start()(46384,list);
  await start()(46384,list);
  assert.equal(posted.length,1);
  assert.ok(posted.every(p=>p.embeds[0].description.length<=4096));
  assert.match(posted[0].embeds[0].title,/28.12.2026 → 03.01.2027/);
  assert.match(posted[0].embeds[0].description,/Top 1 · Turno abierto/);
  assert.equal(edited.length,0);
  list[0].open=false;
  await start()(46384,list);
  assert.equal(edited.length,1);
  assert.equal(posted.length,1);
});

test("Si un turno vuelve a abrirse quita el cálculo provisional y distingue cuentas sin vincular",()=>{
  const book=fixture();
  apply(book,hoursPlan(book,base,46384,now).requests);
  const reopened = {users:[id],shifts:[base.shifts[2]]};
  const revised=hoursPlan(book,reopened,46384,now);
  assert.deepEqual(revised.gaps,["7 (sin usuario OTC)"]);
  const clear=revised.requests.find(v=>v.updateCells.start.columnIndex===7);
  assert.deepEqual(clear.updateCells.rows[0].values,[{}]);
});

test("El resumen separa a quienes no ficharon, cuenta entradas de cero minutos y ordena sin valorar",()=>{
  const {pages}=require("../src/features/otc/weekly-log");
  const list=[
    {name:"B",id:"1",minutes:0,days:1,records:1},
    {name:"C",id:"2",minutes:1200,days:2,records:4,inactivity:"total"},
    {name:"Ana",id:"3",minutes:0,days:0,records:0,review:true},
    {name:"D",id:"4",missing:true}
  ];
  const [page]=pages(46384,list);
  assert.match(page.description,/Han fichado esta semana \(2\).*\*\*C\*\*.*Top 1.*Inactividad total.*\*\*B\*\*.*0h 00m.*1d.*No han fichado \(1\).*Ana.*Expulsión.*Pendientes.*D/s);
  assert.doesNotMatch(page.description,/[✅❌]/);
  assert.match(page.footer.text,/^Doctor Salidorro anda trabajando \(/);
  assert.match(page.fields[0].value,/20h 00m .*5 registros/);
  const large=pages(46384,Array.from({length:90},(_,i)=>({...list[1],id:String(i),name:"*".repeat(60)})));
  assert.ok(large.length>1 && large.every(p=>p.description.length<=4096));
});

test("El rol total marca la semana vigente incluso con horas y conserva tanto el histórico como las notas",()=>{
  const book=fixture();
  book[1].rows[6][9]="Aviso 1";
  const active = new Set([id,other]);
  apply(book,hoursPlan(book,base,46384,now,active).requests);
  assert.equal(book[1].rows[7][9],"Inact. total");
  assert.match(book[1].rows[7][7],/^=\(150\+/);
  assert.equal(book[1].rows[7][6],undefined);
  assert.equal(book[1].rows[6][9],"Aviso 1");
  const later=hoursPlan(book,base,46384,Date.parse("2027-01-11T00:01Z"));
  assert.equal(later.report.find(p=>p.id===id).inactivity,"total");
  assert.deepEqual(later.summary,{title:"Enero 27",idColumn:"X",noteColumn:"J"});
  apply(book,later.requests);
  assert.equal(book[1].rows[7][12],undefined);
});

test("Rol de Discord por ID, sin arrastrar al lunes una inactividad terminada el domingo",async t=>{
  const {weeklyInactivity}=require("../src/features/otc/weekly-inactivity");
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"ems-role-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const role="1129103330900181123";
  const config={dataDir,guildId:"g",inactivity:{totalRoleId:role}};
  const roles={cache:new Set([role])};
  const guild={roles,members:{fetch:async ({user})=>new Map(user.map(k=>[k,{roles}]))}};
  const read=weeklyInactivity({guilds:{cache:new Map([["g",guild]])}},config);
  fs.writeFileSync(path.join(dataDir,"inactivities.json"),JSON.stringify({entries:{e:{userId:other,type:"total",endDate:"2027-01-03"}}}));
  assert.deepEqual(await read([id,other],Date.parse("2027-01-03T23:01Z")),new Set([id]));
});

test("Al cierre lee la revisión del resumen por ID después de escribir y el rol actual no se aplica hacia atrás",async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"ems-review-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const config={dataDir,guildId:"g",emsSheets:{id:"doc"}};
  const book=fixture();
  const api={
    read:async()=>book,write:async requests=>apply(book,requests),
    reviews:async summary=>{
      assert.deepEqual(summary,{title:"Enero 27",idColumn:"X",noteColumn:"G"});
      assert.match(book[1].rows[6][4],/^=\(0\+/);
      return new Set([other]);
    }
  };
  let report;
  const sync=createSheetSync(config,{api,admin:{hours:async()=>base},now:()=>now,
    readInactivity:async ids=>{assert.deepEqual(ids,[id,other]);return new Set([id]);},
    sendReport:async(week,list)=>{assert.equal(week,46384);report=list;}
  });
  assert.ok(await sync.refreshHours());
  assert.equal(book[1].rows[7][9],"Inact. total");
  assert.equal(report.find(p=>p.id===id).inactivity,undefined);
  assert.deepEqual(report.filter(p=>p.review).map(p=>p.id),[other]);
});

test("El resumen rechaza el canal administrativo, otro servidor o permisos insuficientes",async()=>{
  const {hoursChannel}=require("../src/features/otc/service-log");
  const {LOG_CHANNEL_ID}=require("../src/features/otc/onboarding");
  assert.equal(LOG_CHANNEL_ID,"1586462175713558608");
  const channel={id:LOG_CHANNEL_ID,guildId:"g",isSendable:()=>true,isThread:()=>false,
    guild:{members:{me:{}}},permissionsFor:()=>({has:()=>false})};
  const client={channels:{fetch:async()=>channel}};
  await assert.rejects(hoursChannel(client,"g"),/canal/);
  channel.id="1588059121322565673";
  await assert.rejects(hoursChannel(client,"otro"),/canal/);
  await assert.rejects(hoursChannel(client,"g"),/permisos/);
});
