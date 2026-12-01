#!/usr/bin/env python3
"""Pretends to be the Pico: prints the same JSON lines as pico_main.py. For testing the USB path without hardware.

    CyclingPowerChallenge.exe --serial-cmd "python pi/pico_sim.py"
    CyclingPowerChallenge.exe --serial-cmd "python pi/pico_sim.py --only 2"    (rider 1's sensor 'dead')
"""
import json, math, random, sys, time

only = int(sys.argv[sys.argv.index("--only") + 1]) if "--only" in sys.argv else 0
print("NEON_SPRINT_READY", flush=True)
t0 = time.time()
while True:
    t = time.time() - t0
    out = {}
    for i in (1, 2):
        speed = 0.0 if only and only != i else max(0.0, 31 + 7 * math.sin(t * 0.6 + i) + random.uniform(-1, 1))
        out["rider%d" % i] = {"speed": round(speed, 1)}
    print(json.dumps(out), flush=True)
    time.sleep(0.1)
