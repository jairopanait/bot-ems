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

test("Informe solo en el canal de logs, sin reenvíos al reiniciar, actualiza el original tras cerrar un turno",async t=>{
  const {weeklyLog}=require("../src/features/otc/weekly-log");
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),"ems-week-"));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const posted=[], edited=[];
  const log = {id:"1586462175713558608",guildId:"g",isTextBased:()=>true,
    send:async msg=>{posted.push(msg);return {id:String(posted.length)};},
    messages:{edit:async(id,msg)=>{ edited.push(msg);return {id}; }}};
  const start=()=>weeklyLog({channels:{fetch:async id=>{assert.equal(id,log.id);return log;}}},{dataDir,guildId:"g"});
  const list=Array.from({length:56},(_,i)=>({id:String(i),name:"EMS "+i,days:2,minutes:1300-i,open:i===0}));
  await start()(46384,list);
  await start()(46384,list);
  assert.equal(posted.length,4);
  assert.ok(posted.every(p=>p.content.length<2000));
  assert.match(posted[0].content,/28.12.2026 al 03.01.2027/);
  assert.match(posted[0].content,/Top 1 · Abierto/);
  assert.equal(edited.length,0);
  list[0].open=false;
  await start()(46384,list);
  assert.equal(edited.length,1);
  assert.equal(posted.length,4);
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
