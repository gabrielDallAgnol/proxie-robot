# Proxi Remote

A Web Bluetooth remote for the KOSMOS Proxi robot (a BBC micro:bit running the Kosmos program "12 – App-Fernbedienung").

Open the page on an iPhone with the Bluefy browser, tap **Connect** and choose "BBC micro:bit".

## Proxi OS (optional custom program)

`proxi-os.hex` is a one-time replacement for the Kosmos program, for a micro:bit V2. It keeps the Kosmos remote commands and adds sounds, sensor readings, built-in moves, simple autopilot modes and rules, all driven from the web page. Source: `main.ts` and `pxt.json` (a MakeCode project). Install it with the micro:bit app; the Kosmos program can be put back the same way.
