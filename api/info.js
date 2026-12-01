const { authOn, send } = require("./_lib");
// The TV page asks this once: is central sign-in configured? (The event server answers the same question.)
module.exports = (req, res) => send(res, 200, { auth: authOn(), ips: [], port: null, hosted: true });
