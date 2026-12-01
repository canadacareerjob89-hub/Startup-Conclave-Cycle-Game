const { authOn, send } = require("./_lib");
// Sign-in is by event pass; the central system already holds the registration. Nothing to store here.
module.exports = (req, res) => send(res, authOn() ? 200 : 404, { ok: authOn() });
