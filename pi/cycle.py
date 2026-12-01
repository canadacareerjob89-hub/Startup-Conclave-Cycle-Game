#!/usr/bin/env python3
"""
Neon Sprint – Raspberry Pi sensor script (one Pi, two bikes).

Reads a hall-effect sensor on each bike's wheel and crank and sends speed + cadence for
both riders to the race display (NeonSprint.exe, or `npm start`) about 10 times a second.

    python3 cycle.py --server http://192.168.1.50:3000          # real sensors
    python3 cycle.py --server http://192.168.1.50:3000 --fake   # no sensors: simulated riders
    python3 cycle.py --print-only                               # just print readings (no display)

NeonSprint.exe prints the exact --server address to use when it starts.
Only the Python standard library + gpiozero (pre-installed on Raspberry Pi OS) are needed.
"""

import argparse
import json
import math
import random
import threading
import time
import urllib.request
import sys

sys.stdout.reconfigure(line_buffering=True)  # show output immediately, even when logged to a file

# ---------------- CONFIGURATION ----------------

# Wheel circumference in meters
WHEEL_CIRCUMFERENCE = 2.10

# One magnet per rotation
WHEEL_PULSES_PER_ROTATION = 1
CRANK_PULSES_PER_ROTATION = 1

# GPIO Pins (BCM numbering)
RIDER1_WHEEL_PIN = 17
RIDER1_CRANK_PIN = 22

RIDER2_WHEEL_PIN = 27
RIDER2_CRANK_PIN = 23

# A rider who hasn't triggered a sensor for this long is reported as stopped
STOP_AFTER_SECONDS = 3

# ---------------- SENSOR DATA ----------------

lock = threading.Lock()

riders = {
    name: {"wheel_last": 0, "crank_last": 0, "wheel_interval": 0, "crank_interval": 0, "speed": 0, "cadence": 0}
    for name in ("rider1", "rider2")
}

# ---------------- CALCULATIONS ----------------


def wheel_detected(rider):
    now = time.monotonic()
    with lock:
        previous = riders[rider]["wheel_last"]
        if previous != 0:
            interval = now - previous
            if interval > 0:
                wheel_rpm = (60 / interval) / WHEEL_PULSES_PER_ROTATION
                speed = wheel_rpm * WHEEL_CIRCUMFERENCE * 60 / 1000
                riders[rider]["speed"] = round(speed, 1)
                riders[rider]["wheel_interval"] = interval
        riders[rider]["wheel_last"] = now


def crank_detected(rider):
    now = time.monotonic()
    with lock:
        previous = riders[rider]["crank_last"]
        if previous != 0:
            interval = now - previous
            if interval > 0:
                cadence = (60 / interval) / CRANK_PULSES_PER_ROTATION
                riders[rider]["cadence"] = round(cadence)
                riders[rider]["crank_interval"] = interval
        riders[rider]["crank_last"] = now


def get_output():
    """Current speed (km/h) and cadence (rpm) for both riders."""
    now = time.monotonic()
    out = {}
    with lock:
        for name, r in riders.items():
            speed, cadence = r["speed"], r["cadence"]

            # Slowing down: if the next pulse is late, the rider must be going slower than the
            # last reading – ease the value down instead of holding it until the next pulse.
            since = now - r["wheel_last"] if r["wheel_last"] else None
            if since is not None and r["wheel_interval"] and since > r["wheel_interval"]:
                speed = min(speed, (3600 / since) * WHEEL_CIRCUMFERENCE / WHEEL_PULSES_PER_ROTATION / 1000)
            since_c = now - r["crank_last"] if r["crank_last"] else None
            if since_c is not None and r["crank_interval"] and since_c > r["crank_interval"]:
                cadence = min(cadence, 60 / since_c / CRANK_PULSES_PER_ROTATION)

            # Reset values when rider stops
            if since is not None and since > STOP_AFTER_SECONDS:
                speed = r["speed"] = 0
            if since_c is not None and since_c > STOP_AFTER_SECONDS:
                cadence = r["cadence"] = 0

            out[name] = {"speed": round(speed, 1), "cadence": round(cadence)}
    return out


# ---------------- SENSORS (real or simulated) ----------------


def start_real_sensors():
    from gpiozero import Button  # imported here so --fake works on any computer

    pins = [
        (RIDER1_WHEEL_PIN, lambda: wheel_detected("rider1")),
        (RIDER1_CRANK_PIN, lambda: crank_detected("rider1")),
        (RIDER2_WHEEL_PIN, lambda: wheel_detected("rider2")),
        (RIDER2_CRANK_PIN, lambda: crank_detected("rider2")),
    ]
    buttons = []
    for pin, handler in pins:
        b = Button(pin, pull_up=True, bounce_time=0.03)
        b.when_pressed = handler
        buttons.append(b)
    return buttons  # keep references alive


_t0 = time.monotonic()


def fake_output():
    """Simulated riders for testing without sensors."""
    t = time.monotonic() - _t0
    out = {}
    for i, name in enumerate(("rider1", "rider2")):
        sprint = 8 if int(t / 6 + i * 1.7) % 3 == 0 else 0
        speed = max(0.0, 30 + 6 * math.sin(t * 0.5 + i * 2) + sprint + random.uniform(-1, 1))
        cadence = max(0, round(75 + speed * 0.6 + random.uniform(-3, 3)))
        out[name] = {"speed": round(speed, 1), "cadence": cadence}
    return out


# ---------------- SENDING ----------------


def post(url, payload, timeout=0.5):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=timeout).read()


def main():
    ap = argparse.ArgumentParser(description="Send bike sensor data to the Neon Sprint display.")
    ap.add_argument("--server", default="http://localhost:3000", help="display address, e.g. http://192.168.1.50:3000")
    ap.add_argument("--hz", type=float, default=10.0, help="updates per second (default 10)")
    ap.add_argument("--fake", action="store_true", help="simulate both riders (no sensors needed)")
    ap.add_argument("--print-only", action="store_true", help="only print readings, don't send")
    ap.add_argument("--start-pin", type=int, default=None, help="optional GPIO pin of a 'start race' push button")
    args = ap.parse_args()

    data_url = args.server.rstrip("/") + "/api/data"
    ctrl_url = args.server.rstrip("/") + "/api/control"

    if not args.fake:
        try:
            _keep = start_real_sensors()  # noqa: F841
        except Exception as exc:
            print(f"Could not start the GPIO sensors ({exc}).")
            print("On a computer without sensors, use:  python3 cycle.py --fake --server ...")
            return
        if args.start_pin is not None:
            from gpiozero import Button

            start_btn = Button(args.start_pin, pull_up=True, bounce_time=0.05)
            start_btn.when_pressed = lambda: post(ctrl_url, {"action": "start"})

    print("Hall Effect sensors started..." if not args.fake else "Simulated riders started (--fake)...")
    print("Printing only (not sending)\n" if args.print_only else f"Sending to {data_url} at {args.hz:g}/s\n")

    period = 1.0 / args.hz
    last_print = 0.0
    ok = fail = 0
    try:
        while True:
            started = time.monotonic()
            data = fake_output() if args.fake else get_output()

            if not args.print_only:
                try:
                    post(data_url, data)
                    ok += 1
                except Exception as exc:
                    fail += 1
                    if fail == 1 or fail % 50 == 0:
                        print(f"  ! cannot reach the display at {args.server} ({exc}) – retrying...")

            if started - last_print >= 1.0:
                last_print = started
                r1, r2 = data["rider1"], data["rider2"]
                status = "" if args.print_only else f"   sent {ok} / failed {fail}"
                print(f"R1 {r1['speed']:5.1f} km/h {r1['cadence']:3d} rpm | R2 {r2['speed']:5.1f} km/h {r2['cadence']:3d} rpm{status}")

            time.sleep(max(0.0, period - (time.monotonic() - started)))
    except KeyboardInterrupt:
        print("\nSensor system stopped.")


if __name__ == "__main__":
    main()
