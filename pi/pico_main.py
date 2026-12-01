# Cycling Power Challenge - Raspberry Pi Pico firmware (MicroPython).
#
# Save this on the Pico under the name  main.py  (not mains.py) so it starts by itself when the Pico is
# powered over USB. The race computer reads it through CyclingPowerChallenge.exe --serial.
#
# Output: one JSON line about 10 times a second, e.g.
#   {"rider1": {"speed": 31.5, "cadence": 92}, "rider2": {"speed": 0.0}}
#
# Sensors: one hall sensor on each wheel (required). A second sensor on each crank (the pedals) is optional:
# set the CRANK pins below. Without a crank sensor "cadence" is left out and the race display estimates it.
from machine import Pin, disable_irq, enable_irq
import json
import time

# ---------------- CONFIGURATION (GP numbers, NOT the physical pin numbers) ----------------
WHEEL_PINS = (12, 13)           # rider 1, rider 2
CRANK_PINS = (None, None)       # e.g. (14, 15) when crank sensors are fitted
WHEEL_CIRCUMFERENCE = 2.10      # metres
WHEEL_PULSES_PER_ROTATION = 1   # magnets on the wheel
CRANK_PULSES_PER_ROTATION = 1   # magnets on the crank
DEBOUNCE_MS = 30                # ignore edges closer together than this (contact bounce)
STOP_AFTER_MS = 3000            # no pulse for this long = stopped
MAX_SPEED_KMH = 90              # readings above this are noise, ignored

# ---------------- STATE (written by the interrupt handlers) ----------------
# per sensor: [last_pulse_ms, interval_ms, pulse_count]
wheel = [[None, 0, 0], [None, 0, 0]]
crank = [[None, 0, 0], [None, 0, 0]]


def make_handler(state):
    def handler(_pin):
        now = time.ticks_ms()
        last = state[0]
        if last is None or time.ticks_diff(now, last) > STOP_AFTER_MS:
            # first pulse, or the first one after a stop: it only starts the timing
            # (otherwise the whole idle gap would be read as one very slow rotation)
            state[0] = now
            state[1] = 0
            state[2] += 1
            return
        elapsed = time.ticks_diff(now, last)
        if elapsed >= DEBOUNCE_MS:
            state[1] = elapsed
            state[0] = now
            state[2] += 1
    return handler


pins = []
for i in range(2):
    wp = Pin(WHEEL_PINS[i], Pin.IN, Pin.PULL_UP)
    wp.irq(trigger=Pin.IRQ_FALLING, handler=make_handler(wheel[i]))
    pins.append(wp)
    if CRANK_PINS[i] is not None:
        cp = Pin(CRANK_PINS[i], Pin.IN, Pin.PULL_UP)
        cp.irq(trigger=Pin.IRQ_FALLING, handler=make_handler(crank[i]))
        pins.append(cp)


def snapshot(state):
    irq = disable_irq()             # read the three values together, never half-updated
    last, interval = state[0], state[1]
    enable_irq(irq)
    return last, interval


def rate_per_min(state, pulses_per_rotation, now):
    """Rotations per minute, easing down while the next pulse is late. 0 when stopped."""
    last, interval = snapshot(state)
    if last is None or not interval:
        return 0.0
    since = time.ticks_diff(now, last)
    if since > STOP_AFTER_MS:
        return 0.0
    return 60000.0 / max(interval, since) / pulses_per_rotation


print("NEON_SPRINT_READY")
print("wheel pins:", WHEEL_PINS, "crank pins:", CRANK_PINS)

while True:
    now = time.ticks_ms()
    out = {}
    for i in range(2):
        wheel_rpm = rate_per_min(wheel[i], WHEEL_PULSES_PER_ROTATION, now)
        speed = wheel_rpm * WHEEL_CIRCUMFERENCE * 60 / 1000          # km/h
        if speed > MAX_SPEED_KMH:
            speed = 0.0
        rider = {"speed": round(speed, 1)}
        if CRANK_PINS[i] is not None:
            rider["cadence"] = round(rate_per_min(crank[i], CRANK_PULSES_PER_ROTATION, now))
        out["rider%d" % (i + 1)] = rider
    print(json.dumps(out))
    time.sleep_ms(100)
