// Normal T1 desktop forms. No saved browser profile or API token is needed.
const { COMPANY_ID, COMPANY_NAME } = require("./client");
const timecards = require("./timecards-web");
const origin = "https://www.opentimeclock.com";
const usersUrl = origin + "/t1/mUsers.html";
const department = "Enfermero/a Aprendiz";

function ensure(condition) {
  if (!condition) throw new Error("OTC no confirmó la operación.");
}

async function login(page, admin) {
  await page.goto(origin + "/app.html?page=company", { waitUntil: "domcontentloaded" });
  await page.locator("#txtCompanyName").fill(COMPANY_NAME);
  await page.locator("#radDesktop").check();
  await page.locator("#btnSignIn").click();
  await page.waitForURL(url => url.origin === origin && url.pathname === "/t1/index.html");
  const input = page.locator("#txtIndexUser:visible, #txtLoginOnlyUser:visible");
  await input.waitFor();
  const mode = await input.getAttribute("id") === "txtIndexUser" ? "Index" : "LoginOnly";
  const companyId = page.locator("#lbl" + mode + "CompanyId");
  await companyId.filter({ hasText: new RegExp("^Company ID: " + COMPANY_ID + "$") }).waitFor({ state: "attached" });
  ensure((await page.locator("#lblCompanyName").textContent()).trim().toUpperCase() === COMPANY_NAME);
  await input.click();
  await input.fill(admin.username);
  const password = page.locator("#txt" + mode + "Password");
  await password.click();
  await password.fill(admin.password);
  await page.locator("#btn" + mode + "Login").click();
  await page.locator("#headSetting").waitFor();
  await page.goto(usersUrl, { waitUntil: "domcontentloaded" });
}

async function findUser(page, id, username) {
  ensure(new URL(page.url()).origin === origin && new URL(page.url()).pathname === "/t1/mUsers.html");
  await page.locator("#tblEmployees tr td").first().waitFor();
  await page.locator("#btnShowArchivedUsers").click();
  await page.locator("#tblEmployeeArchives").filter({ hasText: /Username|There is no inactive user/i }).waitFor();
  ensure(await page.locator("#cmbDepartments").inputValue() === "-1");
  ensure(await page.locator("#txtSearch").inputValue() === "");
  // Match only the Username column. Digit ID and Employee No are not unique.
  return page.evaluate(({ id, admin }) => {
    function lookup(selector) {
      const table = document.querySelector(selector);
      if (table.textContent.trim() === "There is no inactive user in selected department.") return [];
      const cols = [...table.querySelectorAll("th")].map(cell => cell.textContent.trim());
      const required = ["Username", "Full Name", "Department", "Role"];
      if (!required.every(key => cols.filter(c => c === key).length === 1)) throw new Error("Formato de tabla inesperado.");
      const users = [];
      for (const [index, row] of [...table.rows].entries()) {
        const value = label => row.cells[cols.indexOf(label)]?.textContent.trim();
        if (row.querySelector("td") && [id, admin].includes(value("Username"))) {
          const matches = Array.isArray(window.acEmployees)
            ? window.acEmployees.filter(v => String(v.UserName) === value("Username")) : [];
          const uid = matches.length === 1 && /^[1-9]\d*$/.test(matches[0].UserId) ? String(matches[0].UserId) : null;
          users.push({ index, uid, username: value("Username"), name: value("Full Name"),
            role: value("Role"), department: value("Department") });
        }
      }
      return users;
    }
    const active = lookup("#tblEmployees");
    const archived = lookup("#tblEmployeeArchives");
    if (!active.some(u => u.username === admin && u.role === "Admin")) throw new Error("No se pudo verificar al administrador.");
    const found = [...active, ...archived].filter(u => u.username === id);
    if (found.length > 1) throw new Error("Identidad ambigua.");
    return found[0] || null;
  }, { id, admin: username });
}

async function createEmployee(page, admin, { discordId, name, password }) {
  const existing = await findUser(page, discordId, admin.username);
  if (existing) return existing.role === "Inactive" ? "archived" : "exists";
  await page.locator("#btnAdd").click();
  await page.waitForURL(url => url.origin === origin && url.pathname === "/t1/mEditUsers.html" && url.searchParams.get("action") === "add");
  await page.locator("#lblLegend").filter({ hasText: /^Add User$/ }).waitFor();
  await page.locator("#txtName").fill(name);
  await page.locator("#txtUserName").fill(discordId);
  await page.locator("#txtPassword").fill(password);
  await page.locator("#cmbTimeZoneRule").selectOption({ label: "Use company setting" });
  await page.locator("#cmbRole").selectOption({ label: "Employee" });
  // Bootstrap displays a picker with the underlying native select hidden.
  const select = page.locator("#cmbDepartments");
  await select.selectOption({ label: department }, { force: true });
  ensure(await select.locator("option:checked").textContent() === department);
  ensure(await page.locator("#cmbRole").inputValue() === "0");
  ensure(await page.locator("#txtUserName").inputValue() === discordId);
  ensure(await page.locator("#txtPassword").inputValue() === password);
  await page.locator("#btnSave").filter({ hasText: /^Add$/ }).click();
  await page.waitForURL(url => url.origin === origin && url.pathname === "/t1/mUsers.html");
  const created = await findUser(page, discordId, admin.username);
  ensure(created?.role === "Employee" && created.department === department && created.name === name);
  return "created";
}

async function archiveEmployee(page, admin, discordId) {
  const existing = await findUser(page, discordId, admin.username);
  if (!existing) return "missing";
  if (existing.role === "Inactive") return {status:"alreadyArchived", name:existing.name, uid:existing.uid};
  if (existing.role !== "Employee") return "protected";
  const row = page.locator("#tblEmployees tr").nth(existing.index);
  await row.locator("input[name=checkedUser]").check();
  ensure(await page.locator("input[name=checkedUser]:checked").count() === 1);
  const selected = await findUser(page, discordId, admin.username);
  ensure(selected?.index === existing.index && selected.role === "Employee" && selected.name === existing.name && selected.uid === existing.uid);
  await page.locator("#btnArchiveSelectdUsers").click();
  const dialog = page.locator("#dialogGroupChange");
  await dialog.waitFor();
  ensure((await dialog.locator("#lblGroupContent span").innerText()).trim() === existing.name);
  const confirm = dialog.locator("#btnGroupChangeSave").filter({ hasText: /^Confirm Archive$/ });
  await confirm.waitFor();
  await dialog.locator("#txtUserName").fill(admin.username);
  await dialog.locator("#txtPassword").fill(admin.password);
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#tblEmployeeArchives td").filter({ hasText: new RegExp("^" + discordId + "$") })
    .first().waitFor({ state: "attached" });
  ensure((await findUser(page, discordId, admin.username))?.role === "Inactive");
  return {status:"archived", name:existing.name, uid:existing.uid};
}

function createAdminWeb(admin, setupPage) {
  if (!admin?.username || !admin.password) return null;
  async function run(id, task, timeEntry = false) {
    ensure(/^\d{17,20}$/.test(id) && (timeEntry || id !== admin.username));
    return withSession(task);
  }
  async function withSession(task) {
    const { chromium } = require("playwright-core");
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
      env: { HOME: "/tmp", PATH: process.env.PATH, LANG: "C.UTF-8" }
    });
    try {
      const page = await browser.newPage({ timezoneId: "Europe/Madrid", serviceWorkers: "block" });
      page.setDefaultTimeout(15000);
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*opentimeclock\.com$/.test(url.hostname)) return route.abort();
        if (route.request().isNavigationRequest() && url.origin !== origin) return route.abort();
        return route.continue();
      });
      if (setupPage) await setupPage(page);
      await login(page, admin);
      return await task(page);
    } finally { await browser.close().catch(() => {}); }
  }
  function withEmployee(id, uid, task) {
    return run(id, async page => {
      const user = await findUser(page, id, admin.username);
      ensure(user && ["Employee", "Admin", "Manager"].includes(user.role) && /^[1-9]\d*$/.test(uid));
      // Cross-check the internal OTC ID from the employee login against the
      // active Users row, even if a different account now uses the same name.
      const linked = await page.locator("#tblEmployees tr").nth(user.index).evaluate((row, args) => {
        const index = row.getAttribute("index");
        const record = index != null && window.acEmployees?.[index];
        return String(record?.UserId) === args.uid && String(record?.UserName) === args.id;
      }, { uid, id });
      ensure(linked);
      return task(page, { username: id, uid, name: user.name });
    }, true);
  }
  return {
    hours: (from, to) => withSession(page => timecards.teamHours(page, admin.username, from, to)),
    listCards: (id, uid, from, to) => withEmployee(id, uid, (page, user) => timecards.list(page, user, from, to)),
    deduct: request => withEmployee(request.userId, request.uid, (page, user) => timecards.deduct(page, user, request)),
    create: data => run(data.discordId, page => createEmployee(page, admin, data)),
    archive: id => run(id, page => archiveEmployee(page, admin, id))
  };
}

module.exports = { createAdminWeb, department };
