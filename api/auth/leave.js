const { authOn, send, body } = require("../_lib");
const { leave } = require("../_bikes");
// A rider gives up their place at a bicycle: {seat: 1 | 2}
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { ok: false });
  if (!authOn()) return send(res, 200, { ok: true, auth: false });
  try {
    const b = await body(req), n = Number(b.seat);
    if (n !== 1 && n !== 2) return send(res, 400, { ok: false });
    await leave(n); send(res, 200, { ok: true });
  } catch (e) { send(res, 500, { ok: false, error: e.message }); }
};
