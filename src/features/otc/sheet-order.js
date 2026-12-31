const { promotion } = require("./monthly-hours");

const compare = new Intl.Collator("es", { sensitivity: "base", numeric: true });
const key = s => s.replace(/ · \d{17,20}$/, "").trim();

// Reorder only editable inputs. Keep the spreadsheet's positional formulas,
// validation, hidden departure rows and summary tables at their original rows.
// Plan against the post-update values so hiring and sorting form one batch.
function ordered(sheets, requests) {
  const result = [...requests];
  const book = sheets.find(s => s.title === "Personal Totales");
  if (!book) return result;
  const virtual = new Map();
  for (const sheet of sheets) {
    const rows = [];
    for (let i=6;i<=95;i++) rows[i] = [...(sheet.rows[i] || [])];
    virtual.set(sheet.sheetId,rows);
  }
  const changed = new Map();
  for (const {updateCells:u} of requests) {
    if (!u) continue;
    const {sheetId,rowIndex,columnIndex} = u.start;
    const v = u.rows[0].values[0].userEnteredValue;
    virtual.get(sheetId)[rowIndex+1][columnIndex] = v && Object.values(v)[0];
    changed.set([sheetId,rowIndex+1,columnIndex].join("/"),v);
  }
  const people = virtual.get(book.sheetId);
  const inactive = new Set(people.filter(r => r?.[4]).map(r=>r[2]));
  for (const sheet of sheets) {
    const master = sheet === book;
    if (!master && !sheet.title.endsWith(" 27")) continue;
    const rows = virtual.get(sheet.sheetId);
    const weeks = master ? 0 : [4,7,10,13,16].filter(c=>Number.isInteger(sheet.rows[4]?.[c])).length;
    if (!master && (weeks < 4 || sheet.rows[5]?.[3] !== "Nombre IC y Discord ID")) throw new Error("plantilla");
    const slots = [];
    for(let i=6;i<=95;i++) {
      const row = rows[i];
      const id = master ? row[2] : String(row[3] || "").match(/ · (\d{17,20})$/)?.[1];
      if (typeof id !== "string" || !/^\d{17,20}$/.test(id) || inactive.has(id)) continue;
      const name = row[master?1:3];
      if (typeof name === "string" && name) slots.push({ i, name:key(name), id });
    }
    const sorted = [...slots].sort((a,b)=>compare.compare(a.name,b.name));
    const ranges = master ? [[1,6],[9,9],[12,12]] : [[1,3+3*weeks]];
    for (const [pos,source] of sorted.entries()) {
      const dest = slots[pos].i;
      if (dest === source.i) continue;
      if (master && sheet.rows[5]?.[12] !== "Horas del 28/12 ya incluidas en F") throw new Error("plantilla");
      for (const [start,last] of ranges) {
        const values = [];
        for (let c=start;c<=last;c++) {
          const value = rows[source.i][c];
          const raw = sheet.raw?.[source.i]?.[c];
          let entry = raw?.userEnteredValue;
          const coord = [sheet.sheetId,source.i,c].join("/");
          if (changed.has(coord)) entry = changed.get(coord);
          else if (!entry) {
            if (value == null || value === "") entry = undefined;
            else if (typeof value === "boolean") entry = {boolValue:value};
            else if (typeof value === "number") entry = {numberValue:value};
            else if (value.startsWith("=")) entry = {formulaValue:value};
            else entry = {stringValue:value};
          }
          if (!master && c>=5 && (c-5)%3===0 && /anterior[;,]MATCH\(/i.test(entry?.formulaValue)) {
            entry = {formulaValue:promotion(dest,(c-5)/3,weeks)};
          }
          values.push({userEnteredValue:entry,note:raw?.note});
        }
        result.push({updateCells:{ start:{sheetId:sheet.sheetId,rowIndex:dest-1,columnIndex:start},
          rows:[{values}], fields:"userEnteredValue,note" }});
      }
    }
  }
  return result;
}
module.exports = { ordered };
