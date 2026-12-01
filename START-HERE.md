# Cycling Power Challenge: tester pack (start here)

Two cycles, each with a wheel sensor, connected to a Raspberry Pi Pico. A TV computer runs the game. Two riders sign in with
their event pass (QR), race for 60 seconds, and the most energy (kJ) wins. **Nothing here has been tried on real hardware yet;
your job is to find out what works and what does not.**

## What is in this folder

| File | Use |
|---|---|
| `CyclingPowerChallenge.exe` | The game. Run on the TV computer (Windows). No install |
| `pi\pico_main.py` | Firmware for the Pico. Save it on the Pico as `main.py` |
| `pi\pico_sensor_test.py` | Checks each sensor input (run in Thonny, spin each wheel) |
| `pi\pico_sim.py` | Fake Pico for testing the PC side with no hardware |
| `auth.env.example` | Sign-in settings template. Copy to `auth.env`, add the game secret (you get it from the organiser) |
| `HANDOVER.md`, `README.md` | Full details and troubleshooting |

## Steps

1. **Wire the sensors.** Wheel sensor of bicycle 1 to **GP12**, bicycle 2 to **GP13** (GP numbers, not physical pin numbers).
2. **Test the inputs.** In Thonny run `pi\pico_sensor_test.py` and turn each wheel by hand. Both lines must change and count up.
3. **Install the firmware.** Save `pico_main.py` on the Pico as `main.py`. In that file set `WHEEL_CIRCUMFERENCE` to the real wheel
   (metres) and `WHEEL_PULSES_PER_ROTATION` to the number of magnets. Close Thonny, unplug and replug the Pico.
4. **Sign-in settings.** Copy `auth.env.example` to `auth.env` in this folder and paste the real `CYCLING_GAME_SECRET`.
   Keep `auth.env` private. The TV computer needs internet for sign-in.
5. **Start the game.** In PowerShell, in this folder:

```
.\CyclingPowerChallenge.exe --serial
```

   Allow the firewall prompt (private networks). The black window must say **Player sign-in: central service** and
   **reading the Pico on COMx**. Leave it open. The game screen opens in the browser.
6. **Check the TV.** Under each player name you should see `Wheel xx.x km/h` change when that wheel turns.
7. **Sign in.** Scan the Player 01 QR with a registered test pass, then the Player 02 QR with a second one. The names appear.
   The race starts by itself once **both** riders are signed in (it never starts with one).
8. **Race and check:** the result shows on the TV; the leaderboard updates. Results are saved in the `data` folder next to the EXE
   (`http://localhost:3000/api/export.csv` downloads a spreadsheet).

## Please report

- Does each bicycle's reading on the TV match its wheel? Is the speed right (compare with a known speed)?
- Do both QR sign-ins show the correct name, on the correct bicycle (QR 1 = left / Bicycle 1)?
- Is the race screen smooth? (It lowers its own quality when slow; `chrome://gpu` should say WebGL "Hardware accelerated".)
- Anything shown in red or "offline" on the TV, and any message in the black window.

Problems and fixes: see the troubleshooting table in `HANDOVER.md`.
