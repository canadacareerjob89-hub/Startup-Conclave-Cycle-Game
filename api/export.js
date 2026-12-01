const { authOn, q } = require("./_lib");
// Organisers' spreadsheet of every race: /api/export.csv (rewritten in vercel.json)
module.exports = async (req, res) => {
  if (!authOn()) { res.statusCode = 404; return res.end("Not found"); }
  try {
    const rows = await q("select at, user_id, name, seat, energy, avg, peak, dist, duration, winner from cpc_races order by at", []);
    const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const out = [["time", "user_id", "name", "bicycle", "energy_kj", "avg_w", "peak_w", "distance_m", "duration_s", "winner"]]
      .concat(rows.map((r) => [new Date(r.at).toISOString(), r.user_id, r.name, r.seat, r.energy, r.avg, r.peak, r.dist, r.duration, r.winner ? "yes" : ""]));
    res.statusCode = 200; res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", 'attachment; filename="cycling-power-challenge-results.csv"');
    res.end("\ufeff" + out.map((r) => r.map(esc).join(",")).join("\r\n"));
  } catch (e) { res.statusCode = 503; res.end(e.message); }
};
