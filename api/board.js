const { authOn, send, q } = require("./_lib");
// Saved leaderboard (best energy per person). Only used when central sign-in is configured;
// otherwise the page keeps its own per-browser leaderboard (keyboard test version).
module.exports = async (req, res) => {
  if (!authOn()) return send(res, 404, { ok: false });
  try {
    const rows = await q("select id, name, energy, avg, peak, races, floor(extract(epoch from at) * 1000)::bigint as at from cpc_board order by energy desc, at asc limit 100", []);
    send(res, 200, { board: rows.map((r) => ({ ...r, at: Number(r.at) })) });
  } catch (e) { send(res, 503, { ok: false, error: e.message }); }
};
