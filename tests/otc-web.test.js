const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdminWeb, department } = require("../src/features/otc/admin-web");

const account = { username: "testAdmin", password: "admin-test" };
const discordId = "900000000000000001";
const employee = { discordId, name: "Ana Prueba", password: "test-only" };

// Every URL is fulfilled locally, including unrecognised pages. No real session or OTC requests.
function fixture(initialRole, company = "EMS-LANARANJARP", behavior = "normal") {
  const calls = [];
  const table = "<tr><th></th><th>Username</th><th>Digit ID</th><th>Full Name</th><th>Department</th><th>Role</th></tr>";
  const pages = {
    "/app.html": `<input id="txtCompanyName"><input type="radio" id="radDesktop">
      <button id="btnSignIn" onclick="if(txtCompanyName.value==='EMS-LANARANJARP' && radDesktop.checked) location='/t1/index.html'">Login</button>`,
    "/t1/index.html": `<span id="lblCompanyName">${company}</span><span id="lblIndexCompanyId">Company ID: 136217</span>
      <input id="txtIndexUser"><input id="txtIndexPassword" type="password">
      <button id="btnIndexLogin" onclick="if(txtIndexUser.value==='testAdmin' && txtIndexPassword.value==='admin-test') headSetting.hidden=false">Login</button>
      <button hidden id="headSetting">Setting</button>`,
    "/t1/mUsers.html": `<input id="txtSearch"><select id="cmbDepartments"><option value="-1">All</option></select>
      <button id="btnShowArchivedUsers" onclick="tblEmployeeArchives.hidden=false">Show</button>
      <table id="tblEmployees">${table}<tr><td></td><td>testAdmin</td><td>${discordId}</td><td>Admin</td><td></td><td>Admin</td></tr></table>
      <table hidden id="tblEmployeeArchives">${table}</table>
      <button id="btnAdd" onclick="location='/t1/mEditUsers.html?action=add'">Add User</button>
      <button id="btnArchiveSelectdUsers" onclick="if(document.querySelector('input:checked'))dialogGroupChange.hidden=false">Archive</button>
      <div id="dialogGroupChange" hidden><div id="lblGroupContent"><span>Ana Prueba</span></div>
        <input id="txtUserName"><input id="txtPassword" type="password">
        <button id="btnGroupChangeSave" onclick="if(txtUserName.value==='testAdmin' && txtPassword.value==='admin-test'){sessionStorage.role='Inactive';location.reload()}">Confirm Archive</button>
      </div>
      <script>
        const role = sessionStorage.role || "${initialRole || ""}";
        if(role) {
          const tr = (role==='Inactive' ? tblEmployeeArchives : tblEmployees).insertRow();
          window.acEmployees = [{UserId: 23, UserName: "${discordId}"},{UserId: 10, UserName: "testAdmin", Role:"Admin"}];
          tr.setAttribute("index", "0");
          tr.innerHTML = '<td><input type="checkbox" name="checkedUser"></td><td>${discordId}</td><td></td><td>Ana Prueba</td><td>${department}</td><td>'+role+'</td>';
        } else tblEmployeeArchives.textContent="There is no inactive user in selected department.";
      </script>`,
    "/t1/mListview.html": `<input id="txtStart"><input id="txtEnd">
      <select id="cmbDepartments"><option value="-1">All</option></select>
      <table id="tblUsers"><tr userid="-1" onclick="selectEmployee(-1)"><td>All Users</td></tr><tr userid="23" sname="Ana Prueba" onclick="selectEmployee()"><td>Ana Prueba</td></tr></table>
      <div id="divLocations"><button id="mListView_btnAddTime">Add</button></div>
      <div id="dialogEditTimeCards" hidden>
        <span id="dialogTcTitle">Modify Working Entry</span>
        <input id="txtWorkStartDate" value="22/12/2025"><input type="checkbox" id="cbxEditWorking">
        <input id="txtWorkInTime" value="17:56"><input id="txtWorkOutTime" value="20:46">
        <textarea id="txtNote">Nota previa</textarea><button id="btnCreate" onclick="save()">Save</button>
      </div>
      <script>
      function selectEmployee(uid=23) {
        window.employeeId=uid;
        divLocations.innerHTML="loading ...";
        setTimeout(() => {
          if(!['21/12/2025','22/12/2025'].includes(txtStart.value) || txtEnd.value!=='22/12/2025') return;
          const original={ UserId:23, TimeCardId:42, EntryType:0, InDateTime:'2025-12-22 17:56:00',
            OutDateTime:'2025-12-22 '+(sessionStorage.out || '20:46')+':00', ManagerComment:'Nota previa' };
          window.aLocations=[{...original, UserId:24}, {...original, EntryType:1}, {...original, OutDateTime:'0000-00-00 00:00:00'}, original];
          window.acTimeCards=aLocations;
          if ('${behavior}'==='duplicate') aLocations.push({...original,TimeCardId:55});
          divLocations.innerHTML='<button id="mListView_btnAddTime">Add</button><table><tr index="3"><td><a href="#" action="edit" onclick="modify()">edit</a></td></tr></table>';
        }, 20);
      }
      function modify(){
        window.action='edit';
        window.acOldTimeFile=[{...aLocations[3]}];
        if ('${behavior}'==='wrong') acOldTimeFile[0].UserId=24;
        dialogEditTimeCards.hidden=false;
      }
      function save(){
        console.log('fixture-save');
        if ('${behavior}'!=='unchanged' && txtNote.value==='Nota previa' && txtWorkInTime.value==='17:56')
          sessionStorage.out=txtWorkOutTime.value;
        dialogEditTimeCards.hidden=true;
        selectEmployee();
      }
      </script>`,
    "/t1/mEditUsers.html": `<div id="lblLegend">Add User</div><input id="txtName"><input id="txtUserName"><input id="txtPassword">
      <select id="cmbTimeZoneRule"><option>Use company setting</option></select>
      <select id="cmbRole"><option value="3">Admin</option><option value="0">Employee</option></select>
      <select hidden id="cmbDepartments"><option>Other</option><option>${department}</option></select>
      <button id="btnSave" onclick="if(txtName.value==='Ana Prueba' && txtUserName.value==='${discordId}' && txtPassword.value==='test-only'
        && cmbRole.value==='0' && cmbDepartments.value==='${department}'){sessionStorage.role='Employee';location='/t1/mUsers.html'}">Add</button>`
  };
  const admin = createAdminWeb(account, async page => {
    page.setDefaultTimeout(5000);
    page.on("console", msg => { if (msg.text() === "fixture-save") calls.push("save"); });
    await page.route("**/*", route => {
      const path = new URL(route.request().url()).pathname;
      calls.push(path);
      return route.fulfill({ contentType: "text/html", body: pages[path] || "unavailable" });
    });
  });
  return { admin, calls };
}

test("T1 crea un Employee en Aprendiz, aunque otro Digit ID coincida, y verifica la tabla", async () => {
  assert.equal(await fixture().admin.create(employee), "created");
});

test("T1 no sobrescribe cuentas activas ni archivadas", async () => {
  for (const [role, result] of [["Employee", "exists"], ["Inactive", "archived"]]) {
    const { admin, calls } = fixture(role);
    assert.equal(await admin.create(employee), result);
    assert.ok(!calls.includes("/t1/mEditUsers.html"));
  }
});

test("T1 solo archiva Employee por Username exacto y verifica el resultado", async () => {
  assert.deepEqual(await fixture("Employee").admin.archive(discordId), {status:"archived",name:"Ana Prueba",uid:"23"});
  assert.equal(await fixture("Manager").admin.archive(discordId), "protected");
  assert.equal(await fixture().admin.archive(discordId), "missing");
});

test("T1 bloquea otra empresa antes de entrar en Users y no arranca sin credenciales", async () => {
  assert.equal(createAdminWeb({}), null);
  const { admin, calls } = fixture(null, "OTRA");
  await assert.rejects(admin.create(employee), /no confirmó/);
  assert.deepEqual(calls, ["/app.html", "/t1/index.html"]);
});

const request = { userId: discordId, uid: "23", cardId: "42", minutes: 30,
  start: Date.parse("2025-12-22T16:56:00Z"), end: Date.parse("2025-12-22T19:46:00Z") };
test("List View lee solo el turno propio cerrado, cambia la salida y vuelve a comprobarla", async () => {
  const { admin, calls } = fixture("Employee");
  const cards = await admin.listCards(discordId, "23", "2025-12-21", "2025-12-22");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].start, request.start);
  assert.equal(cards[0].end, request.end);
  assert.equal(cards[0].cardId, request.cardId);
  assert.deepEqual(await admin.deduct(request), { cardId: "42", end: request.end - 1800000 });
  assert.equal(calls.filter(v => v === "save").length, 1);
  assert.equal(calls.filter(v => v === "/t1/mListview.html").length, 3);
});
test("List View rechaza UID, salida, registro o diálogo distintos y no repite un guardado incierto", async () => {
  for (const [mode, patch = {}] of [["normal", {uid:"24"}], ["normal", {end:request.end-60000}],
    ["duplicate"], ["wrong"], ["unchanged"]]) {
    const { admin, calls } = fixture("Employee", undefined, mode);
    await assert.rejects(admin.deduct({ ...request, ...patch }));
    assert.equal(calls.filter(v => v === "save").length, mode === "unchanged" ? 1 : 0);
  }
});

test("El informe colectivo lee la semana en una sola página sin editar ni devolver notas privadas", async () => {
  const { admin, calls }=fixture("Employee");
  const data=await admin.hours("2025-12-21","2025-12-22");
  assert.deepEqual(data.users,[discordId]);
  assert.equal(data.shifts.length,2);
  assert.equal(data.shifts[1].end,"2025-12-22 20:46:00");
  assert.doesNotMatch(JSON.stringify(data),/Nota previa|testAdmin/);
  assert.equal(calls.filter(v=>v==="/t1/mListview.html").length,1);
  assert.ok(!calls.includes("save"));
});
