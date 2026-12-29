const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdminWeb, department } = require("../src/features/otc/admin-web");

const account = { username: "testAdmin", password: "admin-test" };
const discordId = "900000000000000001";
const employee = { discordId, name: "Ana Prueba", password: "test-only" };

// Every URL is fulfilled locally, including unrecognised pages. No real session or OTC requests.
function fixture(initialRole, company = "EMS-LANARANJARP") {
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
          tr.innerHTML = '<td><input type="checkbox" name="checkedUser"></td><td>${discordId}</td><td></td><td>Ana Prueba</td><td>${department}</td><td>'+role+'</td>';
        } else tblEmployeeArchives.textContent="There is no inactive user in selected department.";
      </script>`,
    "/t1/mEditUsers.html": `<div id="lblLegend">Add User</div><input id="txtName"><input id="txtUserName"><input id="txtPassword">
      <select id="cmbTimeZoneRule"><option>Use company setting</option></select>
      <select id="cmbRole"><option value="3">Admin</option><option value="0">Employee</option></select>
      <select hidden id="cmbDepartments"><option>Other</option><option>${department}</option></select>
      <button id="btnSave" onclick="if(txtName.value==='Ana Prueba' && txtUserName.value==='${discordId}' && txtPassword.value==='test-only'
        && cmbRole.value==='0' && cmbDepartments.value==='${department}'){sessionStorage.role='Employee';location='/t1/mUsers.html'}">Add</button>`
  };
  const admin = createAdminWeb(account, async page => {
    page.setDefaultTimeout(2500);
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
  assert.equal(await fixture("Employee").admin.archive(discordId), "archived");
  assert.equal(await fixture("Manager").admin.archive(discordId), "protected");
  assert.equal(await fixture().admin.archive(discordId), "missing");
});

test("T1 bloquea otra empresa antes de entrar en Users y no arranca sin credenciales", async () => {
  assert.equal(createAdminWeb({}), null);
  const { admin, calls } = fixture(null, "OTRA");
  await assert.rejects(admin.create(employee), /no confirmó/);
  assert.deepEqual(calls, ["/app.html", "/t1/index.html"]);
});
