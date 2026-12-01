# Handover: Cycling Power Challenge (hardware + software integration)

Written for whoever connects the bikes. The software side is finished and tested with simulated sensors only.
**Nothing has been tried with real bikes, a real Pico, or real phones on the venue Wi-Fi.** The checklist below
is the work that is left.

## What is in this package

| File | What it is |
|---|---|
| `CyclingPowerChallenge.exe` | The whole program for the TV computer (Windows). Registration, race, leaderboard, USB reader. No install |
| `pi/pico_main.py` | Firmware for the Raspberry Pi Pico. Save on the Pico as `main.py` |
| `pi/pico_sensor_test.py` | Run in Thonny to check each sensor input (pulses and pin state) |
| `pi/pico_sim.py` | Fake Pico for testing the PC side without hardware |
| `pi/cycle.py` | Alternative for a full Raspberry Pi (not a Pico) sending over the network |
| `auth.env.example` | Settings template for the event-pass sign-in (copy to `auth.env`) |
| `scripts/mock-auth.js` | Stand-in auth service for testing without the real one (needs Node) |
| `README.md` | Full runbook |
| `source.zip` (separate) | Project source, to change something and rebuild (`npm install`, `npm run build:exe`, Node 22+) |

## How it works

```
sensors on the wheels -> Pico (pico_main.py) --USB--> TV computer: CyclingPowerChallenge.exe --serial
                                                        |-- TV screen: QR codes, race, leaderboard
                                       players' phones -+   (same Wi-Fi as the TV computer)
```

Players scan the QR code on the TV with their phone, type a name and tap Ready. When both are ready the 60-second
race runs on the TV from the sensor readings. Most energy (kJ) wins. Results are saved in a `data` folder next to the EXE.

## Setup steps (in order)

1. **Wire the sensors.** One hall sensor per wheel: rider 1 on **GP12**, rider 2 on **GP13** (GP numbers, not the
   physical pin numbers). Each needs 3.3 V, GND and its signal pin. The code uses the Pico's internal pull-up, so
   the sensor output pulls the pin to GND when the magnet passes. Crank sensors are optional (`CRANK_PINS` in `pico_main.py`).
2. **Check the inputs first.** In Thonny run `pi/pico_sensor_test.py`, turn each wheel by hand. Both lines must show
   the level dropping to 0 and the edge count rising. If one never does, it is wiring, the sensor, or the magnet gap.
3. **Install the firmware.** Save `pico_main.py` on the Pico as `main.py`. Edit the constants at the top if needed
   (see "Settings to confirm"). Close Thonny (it holds the USB port), unplug and replug the Pico.
4. **Start the program** on the TV computer: `CyclingPowerChallenge.exe --serial` (or `--serial COM5`). Allow it
   through the Windows firewall for private networks. The black window prints the address and COM port it found.
5. **Check the TV.** Under each player name it should show `Wheel xx.x km/h` and change as the wheel turns. A bike
   stuck at "pedal to test" while the wheel moves has a sensor problem.
6. **Check a phone.** On the same Wi-Fi, scan the Player 01 code, register, tap Ready. Do the same for Player 02 and
   run a full race. The result should appear on the phone and the leaderboard.
7. **Clear the test results** before the event: on the TV computer run
   `curl -X POST http://localhost:3000/api/admin/clear` (the old files are kept with a timestamp).

If the QR codes show a wrong network address, start with `--host <the Wi-Fi address of the TV computer>`.

## Settings to confirm (set for the real bikes)

| Setting | Where | Default | Why it matters |
|---|---|---|---|
| Wheel circumference | `pico_main.py` `WHEEL_CIRCUMFERENCE` | 2.10 m | Speed, and so power and score, scale with it. Measure the real wheel |
| Magnets per wheel | `WHEEL_PULSES_PER_ROTATION` | 1 | Wrong value gives wrong speed |
| Sensor pins | `WHEEL_PINS` | 12, 13 | Must match the wiring |
| Race length | TV address `?duration=60` | 60 s | |
| Max power for the display bar | race display setting (press S on `/sprint/`) | 800 W | Lower it if the bar looks low |

## Known limits, please check these on real hardware

- **Power is an estimate.** With wheel sensors only, power is computed from speed (P = 0.25 x v^3) and energy is that
  power added up. It is not a real power measurement. Fine for a game; do not present it as exact watts. The formula
  is in `public/sprint/js/data.js` (`K_AERO`) if it needs tuning for the bikes (a trainer with resistance behaves differently from a road).
- **Cadence is estimated** unless crank sensors are fitted.
- **Untested:** the real Pico, the automatic COM-port search with a real Pico, phones across the real Wi-Fi, and a real 60-second race.
- **Windows only** for the USB reader. Linux/macOS reading of `/dev/ttyACM*` is written but not run.
- **No login.** The server is for a closed event network. Do not expose it to the internet.
- A bike whose sensor is dead scores 0 and is not put on the leaderboard (the TV shows "No ride recorded").
- Keep the TV page as the visible browser tab; browsers pause animation in hidden tabs.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| TV shows "No sensor data" | Pico not running `main.py`, wrong/busy COM port (close Thonny), or EXE started without `--serial` |
| One bike stays at 0 | Sensor, wiring, magnet gap or pin number. Use `pico_sensor_test.py` |
| Speed looks too high/low | Wheel circumference or magnets-per-wheel wrong |
| Phone cannot reach the TV | Not on the same Wi-Fi, firewall blocking, or wrong address in the QR (use `--host`) |
| Results missing after the event | They are in `data\` next to the EXE; `http://<tv-computer>:3000/api/export.csv` downloads a spreadsheet |
| Test with no hardware | `CyclingPowerChallenge.exe --serial-cmd "python pi/pico_sim.py"` |

---

## Event-pass sign-in (added): what the integrator must do

The software can sign players in with their registered event pass through the central auth service
(`GAME_TEAM_ONBOARDING.md`). It is built and was tested **only against a stand-in service I wrote from the guide
(`scripts/mock-auth.js`), never against the real service**, because no game secret was available.

To go live:
1. Ask the auth admin to **register the game** (suggested values in `auth.env.example`) and give you the `GAME_SECRET`.
2. Copy `auth.env.example` to `auth.env` next to the EXE and fill in the secret. Restart the EXE; the black window
   says `Player sign-in: central service (...)`.
3. Import a couple of test users (`POST /v1/admin/users/import`), scan each bicycle's QR with a test badge, run a race.
4. In the auth system, check that the session shows the right player, score, result and events.

**Questions to settle with the auth admin** (my code guesses where the guide is silent):
- Field names: I read the new session id as `sessionId`, players as `players[].userId` and `players[].displayName`,
  and a claimed pairing as `pairings[].status = "claimed"`. If the real names differ, change `readPlayer`/`refresh` in `server/server.js`.
- `POST .../end`: I send `endReason`, `score` (energy in joules), `result` and `stats`. Per the updated guide the valid end reasons are `finished`, `quit`, `timeout`, `player_left`, and kiosk games may send `playerScores` (done: slot 1 = the energy in joules). **The full result body (result/stats/playerScores) has not yet been tested live** - if it is refused the program falls back to sending only `endReason` and `score`. Is that what the organisers want?
  Is there a per-player score field to fill (`session_players.score`)?
- One session per bicycle (1 slot each) so a single rider can race. Is that acceptable, or must both riders share a 2-slot session?
- Leaderboard names: the guide says names come from the session, but a leaderboard needs names of people who are no longer
  in a session. I keep a name next to the `userId` in the local leaderboard file. Is there an endpoint to look names up?
- Storage: the guide asks games to store data in the shared Postgres. This program stores results in local files and
  reports to the auth service; moving to Postgres needs a Postgres driver bundled into the EXE (not done).

---

## Hardware with the hosted game (added)

The recommended hardware test now uses the hosted site as the game screen: `auth.env` only needs `SITE_URL` (no game secret on the
TV computer), and `CyclingPowerChallenge.exe --serial` reads the Pico and feeds the hosted page through `localhost`.
Tested only with a simulated Pico and a stand-in sign-in service, with the page and the program on different addresses as in real use.
**Not yet tested:** the real hosted site doing this, and Chrome's "local network" permission prompt on a real PC (allow it).
The hosted site must be redeployed with the latest push for this to work.
