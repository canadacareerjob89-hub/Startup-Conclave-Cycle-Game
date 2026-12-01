const { authOn, send } = require("../_lib");
const { state } = require("../_bikes");
// The TV polls this every ~2 s: current QR codes and who has signed in at each bicycle.
module.exports = async (req, res) => {
  if (!authOn()) return send(res, 200, { on: false });
  try { send(res, 200, await state()); }
  catch (e) { send(res, e.status === 503 ? 503 : 200, { on: true, ok: false, message: e.message, seats: {}, qr: {} }); }
};
