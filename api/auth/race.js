const { authOn, send, body } = require("../_lib");
const { race } = require("../_bikes");
// TV -> server: {action: start | go | end | abort, ...}. Reports the race to the central system.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { ok: false });
  if (!authOn()) return send(res, 200, { ok: true, auth: false });
  try { const b = await body(req); send(res, 200, { ok: true, bikes: await race(String(b.action || ""), b) }); }
  catch (e) { send(res, 500, { ok: false, error: e.message }); }
};
