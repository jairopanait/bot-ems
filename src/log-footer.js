const madrid = new Intl.DateTimeFormat("en-GB", {
  timeZone:"Europe/Madrid", day:"2-digit", month:"2-digit", year:"numeric",
  hour:"2-digit", minute:"2-digit", hourCycle:"h23"
});

function logFooter(at = Date.now()) {
  return { text: "Doctor Salidorro anda trabajando (" + madrid.format(at).replace(",", "") + ")" };
}

module.exports = { logFooter };
