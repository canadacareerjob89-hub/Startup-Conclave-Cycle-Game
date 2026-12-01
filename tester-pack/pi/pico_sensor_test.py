# Raspberry Pi Pico (MicroPython) – find out which sensor is not working.
# Run it in Thonny (Run current script) INSTEAD of mains.py, then spin each wheel by hand.
#
#  * "level"  : live state of the pin. Should read 1 normally and drop to 0 when the magnet passes.
#  * "edges"  : how many falling edges (pulses) were counted for that sensor since the start.
#
# Rider 1 shows 0 edges and level never changes  -> wiring / pin number / sensor / magnet gap (not the code)
# Rider 1 level stuck at 0                       -> sensor output shorted to GND or a magnet sitting on it
# Rider 1 level stuck at 1 but rider 2 changes   -> sensor 1 is not connected to GP12, or has no power
from machine import Pin
import time

PINS = {"rider1 (GP12)": 12, "rider2 (GP13)": 13}   # GP number, NOT the physical pin number
pins = {name: Pin(num, Pin.IN, Pin.PULL_UP) for name, num in PINS.items()}
edges = {name: 0 for name in PINS}


def make_handler(name):
    def handler(_pin):
        edges[name] += 1
    return handler


for name, pin in pins.items():
    pin.irq(trigger=Pin.IRQ_FALLING, handler=make_handler(name))

print("Spin each wheel slowly. Ctrl+C to stop.")
while True:
    print(" | ".join("%s level=%d edges=%d" % (n, pins[n].value(), edges[n]) for n in PINS))
    time.sleep_ms(300)
