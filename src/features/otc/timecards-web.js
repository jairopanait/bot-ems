// T1 List View, using the same logged-in page as the Users form.
const { stamp } = require("./weekly-cards");
const { parseOtcDateTime } = require("./time");

const listUrl = "https://www.opentimeclock.com/t1/mListview.html";
const dateUK = iso => iso.slice(0, 10).split("-").reverse().join("/");
const hm = ms => stamp(ms).slice(11);
const local = s => parseOtcDateTime(s, "Europe/Madrid");
const minute = 60000;

function check(ok) {
  if (!ok) throw new Error("No se pudo verificar el fichaje OTC.");
}

async function loadView(page, employee, from, to) {
  await page.goto(listUrl, { waitUntil: "domcontentloaded" });
  check(page.url().split(/[?#]/)[0] === listUrl);
  const loaded = page.locator("#divLocations #mListView_btnAddTime");
  await loaded.waitFor({ state: "attached" });
  const selected = page.locator('#tblUsers tr[userid="' + employee.uid + '"]');
  check(await selected.count() === 1);
  if (employee.uid !== "-1") check((await selected.getAttribute("sname"))?.trim() === employee.name);
  // Set both fields before triggering the single refresh via the employee row.
  await page.evaluate(({ from, to }) => {
    document.querySelector("#txtStart").value = from;
    document.querySelector("#txtEnd").value = to;
  }, { from: dateUK(from), to: dateUK(to) });
  await selected.click();
  await loaded.waitFor({ state: "attached" });
  check(await page.locator("#txtStart").inputValue() === dateUK(from) &&
    await page.locator("#txtEnd").inputValue() === dateUK(to));
}

// Read a single complete List View instead of logging in once per employee.
// Only pass exact Discord usernames, opaque timecard IDs and dates to Node.
async function teamHours(page, admin, from, to) {
  await page.locator("#tblEmployees tr td").first().waitFor();
  const accounts = await page.evaluate(admin => {
    const users = window.acEmployees;
    if (!Array.isArray(users) || !users.some(v => v.UserName === admin && v.Role === "Admin") ||
        document.querySelector("#cmbDepartments")?.value !== "-1" || document.querySelector("#txtSearch")?.value !== "") return null;
    return users.filter(v => v.Role !== "Inactive" && typeof v.UserName === "string" && /^\d{17,20}$/.test(v.UserName))
      .map(v => [String(v.UserId), v.UserName]);
  }, admin);
  if (!accounts?.length) throw new Error("usuarios");
  await loadView(page, { uid: "-1" }, from, to);
  const records = await page.evaluate(accounts => {
    if (String(window.employeeId) !== "-1" || !Array.isArray(window.acTimeCards) ||
        document.querySelector("#cmbDepartments")?.value !== "-1") return null;
    const listed = new Set([...document.querySelectorAll("#tblUsers tr[userid]")].map(r => r.getAttribute("userid")));
    const users = accounts.filter(([uid]) => listed.has(uid));
    const byId = new Map(users);
    if (!users.length || users.length !== byId.size || users.some(([uid]) => !/^[1-9]\d*$/.test(uid))) return null;
    return {
      users: users.map(([,id]) => id),
      shifts: window.acTimeCards.flatMap(v => {
        const id = byId.get(String(v.UserId));
        return id && String(v.EntryType) === "0" ?
          [{ id, card: String(v.TimeCardId), start: v.InDateTime, end: v.OutDateTime }] : [];
      })
    };
  }, accounts);
  if (!records) throw new Error("listado");
  return records;
}

async function list(page, employee, from, to) {
  await loadView(page, employee, from, to);
  // These are the rows behind List View's edit links. Only return the bound
  // employee's working entries, never the rest of the table or private notes.
  const entries = await page.evaluate(uid => {
    if (String(window.employeeId) !== uid || !Array.isArray(window.aLocations)) return null;
    return window.aLocations.flatMap((v, index) =>
      String(v.UserId) === uid && String(v.EntryType) === "0" && v.OutDateTime &&
      !v.OutDateTime.startsWith("0000-") ? [{
        index, cardId: String(v.TimeCardId), start: v.InDateTime, end: v.OutDateTime
      }] : []);
  }, employee.uid);
  check(entries);
  const cards = [];
  for (const e of entries) {
    const start = local(e.start), end = local(e.end);
    if (!/^[1-9]\d*$/.test(e.cardId) || !Number.isFinite(start) || !Number.isFinite(end) ||
        end <= start || stamp(start).slice(0, 10) < from || stamp(start).slice(0, 10) > to) continue;
    cards.push({ ...employee, index: e.index, cardId: e.cardId, start, end });
  }
  return cards.sort((a, b) => b.start - a.start);
}

function safeExit(r) {
  const { start, end, minutes } = r;
  const exit = end - minutes * minute;
  // T1's Edit dialog accepts minutes, assumes the next day for earlier times,
  // and cannot disambiguate a DST change or represent shifts of 24h or more.
  const wall = ms => Date.parse(stamp(ms).replace(" ", "T") + ":00Z");
  check(Number.isSafeInteger(minutes) && minutes > 0 && start < exit && end - start < 1440 * minute &&
    [start, exit, end].every(ms => Number.isSafeInteger(ms) && ms % minute === 0 && local(stamp(ms)) === ms) &&
    wall(end) - wall(start) === end - start && wall(exit) - wall(start) === exit - start);
  return exit;
}

async function deduct(page, employee, r) {
  const exit = safeExit(r);
  check(employee.uid === r.uid && r.end <= Date.now());
  const day = stamp(r.start).slice(0, 10);
  async function current() {
    const cards = await list(page, employee, day, day);
    const matches = cards.filter(c => c.cardId === r.cardId || c.start === r.start);
    check(matches.length === 1 && matches[0].cardId === r.cardId && matches[0].start === r.start);
    return matches[0];
  }
  const original = await current();
  check(original.end === r.end);
  const edit = page.locator('#divLocations tr[index="' + original.index + '"] a[action="edit"]');
  check(await edit.count() === 1);
  await edit.click();
  const dialog = page.locator("#dialogEditTimeCards");
  await dialog.waitFor();
  const out = dialog.locator("#txtWorkOutTime");
  const save = dialog.locator("#btnCreate").filter({ hasText: /^Save$/ });
  async function verify(expected) {
    check((await dialog.locator("#dialogTcTitle").innerText()).trim() === "Modify Working Entry" &&
      !(await dialog.locator("#cbxEditWorking").isChecked()) && await out.isEditable() &&
      await dialog.locator("#txtWorkStartDate").inputValue() === dateUK(day) &&
      (await dialog.locator("#txtWorkInTime").inputValue()).padStart(5, "0") === hm(r.start) &&
      (await out.inputValue()).padStart(5, "0") === hm(expected));
    check(await page.evaluate(({ uid, cardId, start, end }) => {
      const old = window.acOldTimeFile;
      const v = old?.[0];
      return window.action === "edit" && old?.length === 1 && String(v.UserId) === uid &&
        String(v.TimeCardId) === cardId && String(v.EntryType) === "0" &&
        v.InDateTime === start && v.OutDateTime === end &&
        document.querySelector("#txtNote").value === (v.ManagerComment || "") &&
        v.ManagerComment !== "comment";
    }, { uid: r.uid, cardId: r.cardId, start: stamp(r.start) + ":00", end: stamp(r.end) + ":00" }));
  }
  await verify(r.end);
  await out.fill(hm(exit));
  await out.blur();
  await verify(exit);
  // Never retry Save, including when a timeout leaves the outcome uncertain.
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#divLocations #mListView_btnAddTime").waitFor({ state: "attached" });
  check((await current()).end === exit);
  return { cardId: r.cardId, end: exit };
}

module.exports = { list, deduct, safeExit, teamHours };
