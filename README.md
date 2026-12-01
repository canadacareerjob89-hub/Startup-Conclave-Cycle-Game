# Cycling Power Challenge

End-to-end software for the two-bike challenge: players register on their phones, the real 60-second
**Neon Sprint** race plays on the TV from the bikes' sensor data, and results go onto a saved leaderboard.

```
 phones (join.html)  ──┐
                       ├──  CyclingPowerChallenge.exe  ──►  TV screen (lobby + race + leaderboard)
 Raspberry Pi (cycle.py)┘     one program on the TV PC      saved results in the "data" folder
```

## What happens at the event

1. The TV shows two QR codes (Player 01 / Player 02, one per bicycle) and the leaderboard.
2. A player scans the code at their bike, types their name and taps **Join**. Their name appears on the TV.
3. They get on the bike and tap **I'm ready**.
4. The race starts only when **both** bicycles have a rider who is ready. A lone rider waits for the other one;
   the race never starts with one rider.
5. The TV plays the Neon Sprint: 3-2-1-GO, then 60 seconds. **Most energy (kJ) wins.** Names, speed, power,
   energy and the live energy gap are on screen. Phones show live power, energy and leaderboard rank.
6. The winner screen plays, then the TV shows each rider's result and the leaderboard slides into its new
   order with rank-change arrows. Phones show the result, personal best and rank.
7. After about 12 seconds the screen resets with fresh QR codes for the next pair.

The leaderboard ranks each person by their **best** race, top 10 shown. A rider who did not pedal
(under 0.05 kJ) is not recorded.

## Running it

### On the TV computer (Windows)

Double-click `CyclingPowerChallenge.exe` (or run `npm start` with Node 18+). It:

- starts the server on port 3000 (`--port 3001` to change it) and opens the TV screen
- prints the exact command to run on the Pi
- saves everything in a `data` folder next to the EXE
- needs **no internet and no Node.js** (the 3D riders, QR codes and screens are inside the EXE)

Options: `--kiosk` (full-screen Edge window), `--no-open`, `--data D:\folder` (where to save),
`--host 192.168.1.50` (which network address goes into the QR codes, if the automatic choice is wrong).

Phones must be on **the same Wi-Fi/network as the TV computer**. If Windows asks, allow the app through the
firewall on private networks.

### With a Raspberry Pi Pico over USB (reads the bikes directly)

The Pico plugs into the TV computer by USB and the EXE reads it itself. Nothing else to install.

1. Copy `pi/pico_main.py` onto the Pico and save it there as **`main.py`** (Thonny: File > Save as > Raspberry Pi Pico).
   It reads one wheel sensor per rider on GP12 (rider 1) and GP13 (rider 2). Crank (pedal) sensors are optional:
   set `CRANK_PINS` at the top of the file, otherwise cadence is estimated by the race screen.
2. **Close Thonny** (it holds the USB port) and unplug and replug the Pico.
3. Start the EXE with the Pico option:

```
CyclingPowerChallenge.exe --serial          (finds the Pico's COM port automatically)
CyclingPowerChallenge.exe --serial COM5     (or name the port, see Device Manager)
```

The TV shows each bike's live reading under its name (for example "Wheel 31.2 km/h"). A bike that shows
"pedal to test" and stays at 0.0 while the wheel turns has a sensor, wiring or magnet problem. To isolate it, run
`pi/pico_sensor_test.py` in Thonny: it prints each pin's state and pulse count.
A bike that does not pedal in a race scores nothing and is not put on the leaderboard.

No hardware? `CyclingPowerChallenge.exe --serial-cmd "python pi/pico_sim.py"` feeds the same data from a simulation.
The Pico reader runs on Windows (PowerShell is used to read the port); on Linux/macOS it reads `/dev/ttyACM*`
(not tested there).

### On a full Raspberry Pi (gpiozero, network)

```bash
python3 cycle.py --server http://<tv-computer-ip>:3000
```

`--fake` simulates both riders (test without sensors), `--print-only` just prints readings.
Wiring is in `pi/cycle.py` (BCM pins: rider 1 wheel 17 / crank 22, rider 2 wheel 27 / crank 23).

A small dot on each bike badge on the TV shows the sensor link: green = the Pi is sending, flashing orange
= no data (start `cycle.py`). The race screen also says **LIVE · SENSORS CONNECTED** when real data arrives.

> The sensors give speed and cadence only, so power is **estimated from speed** (P ≈ 0.25·v³). Energy is that
> power added up over the race. If you fit a real power meter later, send `power` in the data and it is used instead.

### Organiser notes

| What | How |
|---|---|
| Reset to a clean lobby (e.g. a stuck race) | **Ctrl+R** on the TV |
| Download all results (Excel / CSV) | `http://<tv-computer>:3000/api/export.csv` |
| Clear the leaderboard before the real event | on the TV computer, run `curl -X POST http://localhost:3000/api/admin/clear` (old files are kept, renamed with a timestamp) |
| Try it without sensors or phones | open `http://localhost:3000/?demo=1`, press **D** (two riders join and get ready), **R** resets. Demo mode also shows sample names on the leaderboard |
| Shorter test race | add `?duration=15` to the TV address |

Saved files in `data/`: `leaderboard.json` (best per person), `races.jsonl` (every race),
`registrations.jsonl` (everyone who joined). Back this folder up after the event.

## Test deployment on Vercel (keyboard riders, no bikes)

`public/` is a static site, so Vercel hosts it as is (`vercel.json` already points at it). On a `*.vercel.app` address
(or with `?test=1` anywhere) the app runs in **test mode**: the full flow works, but the bikes are replaced by keys.

| | Rider 1 (Player 01) | Rider 2 (Player 02) |
|---|---|---|
| Pedal | **W** | **↑** |
| Sprint (about 6 s of stamina, refills when you stop) | **Left Shift** (with W) | **Right Shift** (with ↑) |
| Brake | **S** | **↓** |

How to use it: open the site (the TV screen), then use the **Open sign-in in a new tab** link under each QR code.
Register a name in each tab and tap Ready; the race starts and you drive both riders from the keyboard.
Results, the leaderboard and each phone's stats work as at the event.

Limits of the hosted test: Vercel has no live server, so the TV page and the sign-in pages talk to each other only
inside **one browser** (different tabs of the same browser). Scanning the QR code with a separate phone will not
connect to the TV, and the leaderboard is saved in that browser only. Real cross-device use needs the event server
(`CyclingPowerChallenge.exe` or `npm start`), or a hosted backend, which this test deployment does not have.
Test mode on your own machine: `http://localhost:3000/?test=1`.

Deploy: `npx vercel` in this folder (preview) or `npx vercel --prod`, or push to the Git repository connected to the
Vercel project. Note that the site root is now the TV screen; the old standalone race demo is at `/sprint/`.

## Build the EXE

```bash
npm install
npm run build:exe
```

Writes `dist/CyclingPowerChallenge.exe` (about 95 MB, because it contains the Node runtime). Needs Node 22+ and
internet on the first build (it downloads the official Windows `node.exe`).

## Project layout

```
public/index.html        TV screen: lobby, QR sign-in, podium, leaderboard, race hand-off, results
public/join.html         player phone app: join, bike confirmation, ready, live race, result, leaderboard, stats, history
public/lobby/            shared theme (theme.css) and messaging (bridge.js)
public/sprint/           the Neon Sprint race display (3D riders). Also works standalone at /sprint/
public/logos/, vendor/   partner logos, QR code library
server/server.js         event server (also the EXE): pages, live messages, sensor feed, saved results
pi/cycle.py              Raspberry Pi script: hall sensors -> server
scripts/build-exe.js     builds dist/CyclingPowerChallenge.exe
```

## Technical notes

- **Live messages:** the TV, phones and race display talk through the server (`/cpc/events`, `/cpc/send`).
  Without a server (for example the Vercel demo) they fall back to a same-browser link, so the full flow can
  still be shown with the TV and phone pages in two tabs of one browser.
- **Sensor data:** `POST /api/data` (same format as before), streamed to the race display on `/events`.
  Race results are produced by the race display itself and sent to the TV page, which saves them through
  `POST /api/result`.
- **Security:** the server has no login. It is meant for a closed event network; do not expose it to the internet.
  The clear-leaderboard call only works from the server computer.
- **Fonts:** the screens use Inter and Orbitron from Google Fonts. With no internet they fall back to system
  fonts and look slightly different but work the same.
- **Browser:** keep the TV page as the visible, foreground tab. Browsers pause animation in hidden tabs, which
  would pause the race display.

## Event-pass sign-in (central auth service)

When `auth.env` is present next to the program (see `auth.env.example`), players no longer type a name. The TV shows
a QR code per bicycle; an attendee opens their registered event pass on their phone, scans the code, and is signed
in with the **name and ID from their registration**. When the riders are signed in the race starts by itself.
Without `auth.env` (or with `--no-auth`) the older "type your name on your phone" sign-in is used.

- Each bicycle is its own 1-slot session in the central service, so a lone rider can race.
- The program (never the browser) holds `GAME_SECRET` and talks to the service. QR codes are renewed automatically.
- Each race is reported to the organisers' central system: the session ends with `score` = energy in **joules**,
  `result` (win / finished) and `stats` {bicycle, energy_kj, avg_w, peak_w, distance_m, duration_s, rank, personal_best, winner};
  events `race_countdown`, `race_start`, `race_end` are sent too. `playerScores` [{slot 1, score}] is sent too. If a race is stopped (Ctrl+R) the session ends with reason `quit`.
  (Valid end reasons per the guide: `finished`, `quit`, `timeout`, `player_left`; anything else is rejected.)
- Players are identified only by the service's `userId`; the saved leaderboard and `races.jsonl` use it as the ID.
- A session stays open on the service until it is ended and keeps its players "in a game" in every game. So the ids of open sessions are
  saved (`datauth-sessions.json`) and, after a crash or restart, ended with `quit` before new ones are created. Closing the window also
  tries to end them. A QR that expires, is used or is released is replaced straight away. A lone signed-in rider whose partner never
  arrives is dropped by the service after its lobby timeout (180 s by default) and the TV returns to the QR.
- If the service is unreachable the TV says "Sign-in service offline – retrying" and recovers on its own.
- Test without the real service: `node scripts/mock-auth.js` (stand-in following the onboarding guide), set
  `AUTH_BASE_URL=http://localhost:4010`, `GAME_ID=cycling-power-challenge`, `GAME_SECRET=test-secret`. In the mock,
  `POST /mock/claim {"pairingId","userId","displayName"}` plays the part of an attendee scanning the QR.
- In this mode the phone page (`join.html`) is not used; phone stats/history are not available.

## Hardware with the hosted game (Vercel): the "bridge"

The game screen can run from the hosted site while the bikes are plugged into **this** computer. Put `SITE_URL=https://<your-project>.vercel.app`
in `auth.env` (see `auth.env.example`) and start `CyclingPowerChallenge.exe --serial`. The program then:
- reads the Pico over USB and serves the readings on `http://localhost:3000` (`/events`, `/api/status`);
- opens the hosted game with `?bridge=http://localhost:3000` (remembered by the browser; `?bridge=0` forgets it);
- does **not** open sign-in sessions itself (the hosted game does, with its own secret), so no game secret is needed here.

The hosted page runs the race and reads each bicycle's speed from the program. Sign-in, the leaderboard and the organisers' records
are the hosted game's (Neon and the auth service). Needs Chrome or Edge on the same computer as the program; the browser may ask
for permission to reach "other apps and services on this device" once. `--local-ui` opens the program's own screen instead.
A different port: `--port 3001` and open the hosted game with `?bridge=http://localhost:3001`.

**Default and `--local`:** `CyclingPowerChallenge.exe` now targets the hosted game `https://startup-conclave-cycle-game.vercel.app` by default,
with no settings file. `SITE_URL` in `auth.env` or the environment points it elsewhere. `--local` runs the whole game from the program
itself instead (event-pass sign-in then needs `auth.env` with the game secret).
**Freeing a seat:** click **Leave this bicycle** on the player's panel on the TV, or press Ctrl+1 / Ctrl+2. The rider's session is ended
(`quit`) and a fresh QR appears.
