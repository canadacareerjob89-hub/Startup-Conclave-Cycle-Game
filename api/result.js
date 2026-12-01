const { authOn, send, body, q, clean, num } = require("./_lib");
// A finished race for one person: keep their best energy, log every race, answer with rank and the new board.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { ok: false });
  if (!authOn()) return send(res, 404, { ok: false });
  try {
    const r = await body(req), id = clean(r.id, 60), name = clean(r.name) || "Rider";
    if (!id) return send(res, 400, { ok: false, error: "missing id" });
    const energy = Math.max(0, Math.round(num(r.energy) * 100) / 100), avg = Math.round(num(r.avg)), peak = Math.round(num(r.peak));
    const prev = (await q("select energy from cpc_board where id = $1", [id]))[0];
    const best = !prev || energy > prev.energy;
    await q(`insert into cpc_board (id, name, energy, avg, peak, races) values ($1, $2, $3, $4, $5, 1)
             on conflict (id) do update set name = excluded.name, races = cpc_board.races + 1,
               energy = case when excluded.energy > cpc_board.energy then excluded.energy else cpc_board.energy end,
               avg = case when excluded.energy > cpc_board.energy then excluded.avg else cpc_board.avg end,
               peak = case when excluded.energy > cpc_board.energy then excluded.peak else cpc_board.peak end,
               at = case when excluded.energy > cpc_board.energy then now() else cpc_board.at end`, [id, name, energy, avg, peak]);
    await q("insert into cpc_races (user_id, name, seat, energy, avg, peak, dist, duration, winner) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, name, num(r.seat), energy, avg, peak, Math.round(num(r.dist)), Math.round(num(r.duration)), !!r.winner]);
    const board = (await q("select id, name, energy, avg, peak, races, floor(extract(epoch from at) * 1000)::bigint as at from cpc_board order by energy desc, at asc limit 100", [])).map((x) => ({ ...x, at: Number(x.at) }));
    send(res, 200, { ok: true, best, rank: board.findIndex((x) => x.id === id) + 1, board });
  } catch (e) { send(res, 503, { ok: false, error: e.message }); }
};
