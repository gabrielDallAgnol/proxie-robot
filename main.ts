/**
 * Proxi OS - one-time firmware for the KOSMOS Proxi robot (BBC micro:bit V2).
 *
 * Idea: this program knows how to move, show, beep and sense, and takes all
 * its orders as short text lines over the Bluetooth UART service. Everything
 * that decides WHAT Proxi does lives in the web remote, so new tricks are
 * added by updating the web page, not by installing a new program here.
 *
 * It still understands the commands of the Kosmos program
 * "12 - App-Fernbedienung" (A0..A8, C01..C09, C + 10 digits, Z text).
 *
 * Wiring (taken from the Kosmos / Tobbie II MakeCode sources):
 *   walk motor  P13 / P14      turn motor  P15 / P16
 *   IR emitter  P12            IR receivers P1 (left), P2 (right)
 *   P8  input the Kosmos code checks before walking forward
 *
 * Lines the remote sends (lowercase = Proxi OS):
 *   v                  hello; answers "V proxi-os <version>" and starts reporting
 *   x                  stop everything
 *   m <walk> <turn> [ms]   motors now: -1 / 0 / 1 each, optional auto-stop
 *   g <walk> <turn> <ms>   same, but waits until done (for sequences)
 *   f <25 chars>       face: # or 1-9 = on (brightness), anything else = off
 *   c                  clear the screen
 *   t <text>           scroll text
 *   s <hz> <ms>        tone          e <name>   built-in sound (giggle, happy...)
 *   o <0-255>          volume
 *   b <stomp|shake|dance> [n]   built-in moves
 *   w <ms>             wait (for sequences)
 *   a <0-3>            autopilot: 0 off, 1 explore, 2 follow, 3 shy
 *   k <threshold>      IR sensitivity (default 512)
 *   r <ms>             send sensor readings every <ms> (0 = off)
 *   q                  send sensor readings once
 *   on <event> <cmds>  when <event> happens run <cmds> (separated by ;)
 *   off <event|*>      forget those rules
 *   pw/pr/pa/pp        raw pin write / read / analog read / PWM
 *   The same lines work over the USB serial cable (115200 baud).
 *   Several commands on one line, separated by ";", run one after another.
 *
 * Lines Proxi sends:
 *   V proxi-os <version>
 *   E <event>          a, b, ab, logo, shake, loud, irl, irr, con, dis
 *   S <irL> <irR> <sound> <ax> <ay> <az> <temp>
 *   M <mode>           P <pin> <value>
 */
const VERSION = 3

const FACE_HAPPY = ".....,.#.#.,.....,#...#,.###."
const FACE_SAD = ".....,.#.#.,.....,.###.,#...#"
const FACE_UNSURE = ".....,.#.#.,.....,.#.#.,#.#.#"
const FACE_ANGRY = "#...#,.#.#.,.....,#####,#.#.#"
const FACE_MEH = ".....,##.##,.....,.###.,....."
const FACE_WOW = ".#.#.,.....,..#..,.#.#.,..#.."
const FACE_SILLY = "#...#,.....,#####,...##,...##"
const FACE_LOVE = ".#.#.,#####,#####,.###.,..#.."
const FACE_SKULL = ".###.,#.#.#,#####,.###.,.###."
const FACE_SLEEP = "##.##,##.##,.....,.###.,.###."
const ICON_STOP = ".###.,#...#,#...#,#...#,.###."
const ICON_FWD = ".....,.....,#...#,.#.#.,..#.."
const ICON_BACK = "..#..,.#.#.,#...#,.....,....."
const ICON_LEFT = "..#..,...#.,....#,...#.,..#.."
const ICON_RIGHT = "..#..,.#...,#....,.#...,..#.."
const ICON_FL = ".....,#..#.,#.#..,##...,####."
const ICON_FR = ".....,.#..#,..#.#,...##,.####"
const ICON_BL = "####.,##...,#.#..,#..#.,....."
const ICON_BR = ".####,...##,..#.#,.#..#,....."

let connected = false
let talk = false
let walkDir = 0
let turnDir = 0
let motorDeadline = 0
let moving = false
let sounding = false
let lastNoise = 0
let mode = 0
let irThreshold = 512
let irLv = 0
let irRv = 0
let irL = false
let irR = false
let reportMs = 0
let lastReport = 0
let lastSerial = 0
let gen = 0
let queue: string[] = []
let outbox: string[] = []
let ruleEvt: string[] = []
let ruleCmd: string[] = []

// ---------- motors ----------
function setWalk(d: number) {
    if (d > 0) {
        // The Kosmos code only walks forward while P8 reads 1.
        if (pins.digitalReadPin(DigitalPin.P8) == 1) {
            pins.digitalWritePin(DigitalPin.P13, 1)
            pins.digitalWritePin(DigitalPin.P14, 0)
            walkDir = 1
        }
    } else if (d < 0) {
        pins.digitalWritePin(DigitalPin.P13, 0)
        pins.digitalWritePin(DigitalPin.P14, 1)
        walkDir = -1
    } else {
        pins.digitalWritePin(DigitalPin.P13, 0)
        pins.digitalWritePin(DigitalPin.P14, 0)
        walkDir = 0
    }
}

function setTurn(d: number) {
    if (d > 0) {
        pins.digitalWritePin(DigitalPin.P15, 0)
        pins.digitalWritePin(DigitalPin.P16, 1)
        turnDir = 1
    } else if (d < 0) {
        pins.digitalWritePin(DigitalPin.P15, 1)
        pins.digitalWritePin(DigitalPin.P16, 0)
        turnDir = -1
    } else {
        const was = turnDir
        turnDir = 0
        if (was != 0) {
            // short reverse pulse as a brake, like the Kosmos code
            if (was > 0) {
                pins.digitalWritePin(DigitalPin.P15, 1)
                pins.digitalWritePin(DigitalPin.P16, 0)
            } else {
                pins.digitalWritePin(DigitalPin.P15, 0)
                pins.digitalWritePin(DigitalPin.P16, 1)
            }
            basic.pause(50)
        }
        if (turnDir == 0) {
            pins.digitalWritePin(DigitalPin.P15, 0)
            pins.digitalWritePin(DigitalPin.P16, 0)
        }
    }
}

function motorsOff() {
    motorDeadline = 0
    setWalk(0)
    setTurn(0)
}

function stopAll() {
    gen += 1
    queue = []
    mode = 0
    motorsOff()
    led.stopAnimation()
    music.stopAllSounds()
}

// ---------- infrared ----------
function irRead(left: boolean): number {
    const pin = left ? AnalogPin.P1 : AnalogPin.P2
    const low = pins.analogReadPin(pin)
    pins.digitalWritePin(DigitalPin.P12, 1)
    control.waitMicros(250)
    const high = pins.analogReadPin(pin)
    pins.digitalWritePin(DigitalPin.P12, 0)
    return high - low
}

// ---------- screen ----------
function showPattern(p: string) {
    led.stopAnimation()
    let i = 0
    for (let n = 0; n < p.length && i < 25; n++) {
        const c = p.charCodeAt(n)
        if (c == 44) continue // "," between rows is optional
        let v = 0
        if (c == 35) v = 255
        else if (c >= 49 && c <= 57) v = (c - 48) * 28 + 3
        led.plotBrightness(i % 5, Math.idiv(i, 5), v)
        i += 1
    }
    while (i < 25) {
        led.plotBrightness(i % 5, Math.idiv(i, 5), 0)
        i += 1
    }
}

// Kosmos app format: "C" + five two-digit numbers, one per row, bit 0 = left
function drawFace10(data: string) {
    led.stopAnimation()
    basic.clearScreen()
    for (let y = 0; y <= 4; y++) {
        let bits = parseInt(data.substr(y * 2 + 1, 2))
        for (let x = 0; x <= 4; x++) {
            if (bits % 2 == 1) {
                led.plot(x, y)
                bits = bits - 1
            }
            bits = bits / 2
        }
    }
}

// ---------- talking back ----------
function say(line: string) {
    // goes to the USB cable always, and to the remote once it said hello
    if (outbox.length < 12) outbox.push(line)
}

function status(): string {
    return "S " + irLv + " " + irRv + " " + input.soundLevel() + " "
        + input.acceleration(Dimension.X) + " " + input.acceleration(Dimension.Y) + " "
        + input.acceleration(Dimension.Z) + " " + input.temperature()
}

// ---------- helpers ----------
function words(line: string): string[] {
    const out: string[] = []
    const parts = line.split(" ")
    for (let i = 0; i < parts.length; i++) {
        if (parts[i].length > 0) out.push(parts[i])
    }
    return out
}

function num(a: string[], i: number, def: number): number {
    if (i < a.length) {
        const v = parseInt(a[i])
        if (!isNaN(v)) return v
    }
    return def
}

function rest(line: string): string {
    const sp = line.indexOf(" ")
    if (sp < 0) return ""
    return line.substr(sp + 1)
}

function waitMs(ms: number) {
    const g = gen
    const end = input.runningTime() + Math.min(ms, 60000)
    while (gen == g && input.runningTime() < end) basic.pause(20)
}

function enqueueList(cmds: string) {
    const parts = cmds.split(";")
    for (let i = 0; i < parts.length; i++) {
        const p = parts[i].trim()
        if (p.length > 0 && queue.length < 40) queue.push(p)
    }
}

function fire(evt: string) {
    say("E " + evt)
    if (queue.length > 20) return
    for (let i = 0; i < ruleEvt.length; i++) {
        if (ruleEvt[i] == evt) enqueueList(ruleCmd[i])
    }
}

function quiet(): boolean {
    return !moving && !sounding && walkDir == 0 && turnDir == 0
        && input.runningTime() - lastNoise > 600
}

// ---------- raw pins ----------
function pinOk(n: number): boolean {
    return n == 0 || n == 1 || n == 2 || n == 8 || (n >= 12 && n <= 16)
}

function dpin(n: number): DigitalPin {
    switch (n) {
        case 1: return DigitalPin.P1
        case 2: return DigitalPin.P2
        case 8: return DigitalPin.P8
        case 12: return DigitalPin.P12
        case 13: return DigitalPin.P13
        case 14: return DigitalPin.P14
        case 15: return DigitalPin.P15
        case 16: return DigitalPin.P16
    }
    return DigitalPin.P0
}

function apin(n: number): AnalogPin {
    switch (n) {
        case 1: return AnalogPin.P1
        case 2: return AnalogPin.P2
        case 8: return AnalogPin.P8
        case 12: return AnalogPin.P12
        case 13: return AnalogPin.P13
        case 14: return AnalogPin.P14
        case 15: return AnalogPin.P15
        case 16: return AnalogPin.P16
    }
    return AnalogPin.P0
}

// ---------- sounds and moves ----------
function playExpr(name: string) {
    sounding = true
    if (name == "giggle") soundExpression.giggle.playUntilDone()
    else if (name == "happy") soundExpression.happy.playUntilDone()
    else if (name == "hello") soundExpression.hello.playUntilDone()
    else if (name == "mysterious") soundExpression.mysterious.playUntilDone()
    else if (name == "sad") soundExpression.sad.playUntilDone()
    else if (name == "slide") soundExpression.slide.playUntilDone()
    else if (name == "soaring") soundExpression.soaring.playUntilDone()
    else if (name == "spring") soundExpression.spring.playUntilDone()
    else if (name == "twinkle") soundExpression.twinkle.playUntilDone()
    else if (name == "yawn") soundExpression.yawn.playUntilDone()
    sounding = false
    lastNoise = input.runningTime()
}

function move(name: string, times: number) {
    const g = gen
    const n = Math.min(Math.max(times, 1), 20)
    mode = 0
    motorDeadline = 0
    moving = true
    for (let i = 0; i < n && gen == g; i++) {
        if (name == "stomp") {
            pins.digitalWritePin(DigitalPin.P13, 1)
            pins.digitalWritePin(DigitalPin.P14, 0)
            basic.pause(150)
            pins.digitalWritePin(DigitalPin.P13, 0)
            pins.digitalWritePin(DigitalPin.P14, 1)
            basic.pause(150)
        } else if (name == "shake") {
            pins.digitalWritePin(DigitalPin.P15, 1)
            pins.digitalWritePin(DigitalPin.P16, 0)
            basic.pause(250)
            pins.digitalWritePin(DigitalPin.P15, 0)
            pins.digitalWritePin(DigitalPin.P16, 1)
            basic.pause(250)
        } else if (name == "dance") {
            pins.digitalWritePin(DigitalPin.P13, 0)
            pins.digitalWritePin(DigitalPin.P14, 1)
            pins.digitalWritePin(DigitalPin.P15, 0)
            pins.digitalWritePin(DigitalPin.P16, 1)
            basic.pause(250)
            pins.digitalWritePin(DigitalPin.P13, 1)
            pins.digitalWritePin(DigitalPin.P14, 0)
            pins.digitalWritePin(DigitalPin.P15, 1)
            pins.digitalWritePin(DigitalPin.P16, 0)
            basic.pause(250)
        }
    }
    pins.digitalWritePin(DigitalPin.P13, 0)
    pins.digitalWritePin(DigitalPin.P14, 0)
    pins.digitalWritePin(DigitalPin.P15, 0)
    pins.digitalWritePin(DigitalPin.P16, 0)
    walkDir = 0
    turnDir = 0
    moving = false
    lastNoise = input.runningTime()
}

// ---------- commands that never wait ----------
function immediate(line: string): boolean {
    const a = words(line)
    if (a.length == 0) return true
    const cmd = a[0]
    if (cmd == "x") {
        stopAll()
    } else if (cmd == "v") {
        talk = true
        say("V proxi-os " + VERSION)
    } else if (cmd == "m") {
        mode = 0
        const ms = num(a, 3, 0)
        motorDeadline = ms > 0 ? input.runningTime() + ms : 0
        setWalk(num(a, 1, 0))
        setTurn(num(a, 2, 0))
    } else if (cmd == "a") {
        mode = Math.min(Math.max(num(a, 1, 0), 0), 3)
        motorsOff()
        say("M " + mode)
    } else if (cmd == "k") {
        irThreshold = Math.min(Math.max(num(a, 1, 512), 20), 1023)
    } else if (cmd == "r") {
        const every = num(a, 1, 0)
        reportMs = every > 0 ? Math.max(every, 100) : 0
    } else if (cmd == "q") {
        say(status())
    } else if (cmd == "o") {
        music.setVolume(Math.min(Math.max(num(a, 1, 128), 0), 255))
    } else if (cmd == "on") {
        if (a.length >= 3 && ruleEvt.length < 24) {
            const body = rest(line).trim()
            ruleEvt.push(a[1])
            ruleCmd.push(rest(body))
        }
    } else if (cmd == "off") {
        if (a.length >= 2) {
            if (a[1] == "*") {
                ruleEvt = []
                ruleCmd = []
            } else {
                for (let i = ruleEvt.length - 1; i >= 0; i--) {
                    if (ruleEvt[i] == a[1]) {
                        ruleEvt.removeAt(i)
                        ruleCmd.removeAt(i)
                    }
                }
            }
        }
    } else if (cmd == "pw") {
        const p = num(a, 1, -1)
        if (pinOk(p)) pins.digitalWritePin(dpin(p), num(a, 2, 0) != 0 ? 1 : 0)
    } else if (cmd == "pr") {
        const p = num(a, 1, -1)
        if (pinOk(p)) say("P " + p + " " + pins.digitalReadPin(dpin(p)))
    } else if (cmd == "pa") {
        const p = num(a, 1, -1)
        if (p >= 0 && p <= 2) say("P " + p + " " + pins.analogReadPin(apin(p)))
    } else if (cmd == "pp") {
        const p = num(a, 1, -1)
        if (pinOk(p)) {
            pins.analogWritePin(apin(p), Math.min(Math.max(num(a, 2, 0), 0), 1023))
            const period = num(a, 3, 0)
            if (period > 0) pins.analogSetPeriod(apin(p), period)
        }
    } else {
        return false
    }
    return true
}

// ---------- commands that may take time (run one after another) ----------
function run(line: string) {
    const a = words(line)
    if (a.length == 0) return
    const cmd = a[0]
    if (cmd == "f") {
        showPattern(a.length > 1 ? a[1] : "")
    } else if (cmd == "c") {
        led.stopAnimation()
        basic.clearScreen()
    } else if (cmd == "t") {
        basic.showString(rest(line))
    } else if (cmd == "s") {
        const hz = Math.min(Math.max(num(a, 1, 440), 50), 5000)
        sounding = true
        music.playTone(hz, Math.min(Math.max(num(a, 2, 200), 10), 3000))
        sounding = false
        lastNoise = input.runningTime()
    } else if (cmd == "e") {
        if (a.length > 1) playExpr(a[1])
    } else if (cmd == "b") {
        if (a.length > 1) move(a[1], num(a, 2, 1))
    } else if (cmd == "w") {
        waitMs(num(a, 1, 0))
    } else if (cmd == "g") {
        const g = gen
        mode = 0
        motorDeadline = 0
        setWalk(num(a, 1, 0))
        setTurn(num(a, 2, 0))
        waitMs(num(a, 3, 500))
        if (gen == g) {
            setWalk(0)
            setTurn(0)
        }
    } else {
        immediate(line)
    }
}

// ---------- the Kosmos remote commands ----------
function drive(w: number, t: number, icon: string) {
    mode = 0
    motorDeadline = 0
    setWalk(w)
    setTurn(t)
    showPattern(icon)
}

function legacy(line: string) {
    if (line.charAt(0) == "C" && line.length == 11) {
        drawFace10(line)
    } else if (line.charAt(0) == "Z") {
        if (queue.length < 40) {
            queue.push("t " + line.substr(1))
            queue.push("f " + ICON_STOP)
        }
    } else if (line.length == 2) {
        if (line == "A1") drive(1, 0, ICON_FWD)
        else if (line == "A7") drive(-1, 0, ICON_BACK)
        else if (line == "A3") drive(0, -1, ICON_LEFT)
        else if (line == "A5") drive(0, 1, ICON_RIGHT)
        else if (line == "A0") drive(1, -1, ICON_FL)
        else if (line == "A2") drive(1, 1, ICON_FR)
        else if (line == "A8") drive(-1, -1, ICON_BL)
        else if (line == "A6") drive(-1, 1, ICON_BR)
        else drive(0, 0, ICON_STOP)
    } else if (line.length == 3) {
        if (line == "C01") showPattern(FACE_HAPPY)
        else if (line == "C02") showPattern(FACE_SAD)
        else if (line == "C03") showPattern(FACE_UNSURE)
        else if (line == "C04") showPattern(FACE_ANGRY)
        else if (line == "C05") showPattern(FACE_MEH)
        else if (line == "C06") showPattern(FACE_WOW)
        else if (line == "C07") showPattern(FACE_SILLY)
        else if (line == "C08") showPattern(FACE_LOVE)
        else showPattern(FACE_SKULL)
    }
}

function handle(raw: string) {
    const line = raw.trim()
    if (line.length == 0) return
    const c = line.charCodeAt(0)
    if (c >= 97 && c <= 122) {
        if (line.substr(0, 3) == "on ") {
            immediate(line)
        } else if (line.indexOf(";") >= 0) {
            enqueueList(line)
        } else if (line.charAt(0) == "f" || line.charAt(0) == "c") {
            run(line)
        } else if (!immediate(line)) {
            if (queue.length < 40) queue.push(line)
        }
    } else {
        legacy(line)
    }
}

// ---------- autopilot ----------
function autopilot(l: boolean, r: boolean) {
    if (mode == 1) {
        // explore: walk, turn away from whatever is in front
        if (l || r) {
            setWalk(0)
            setTurn(l ? 1 : -1)
        } else {
            setTurn(0)
            setWalk(1)
        }
    } else if (mode == 2) {
        // follow: walk towards a hand held in front of the sensors
        if (l && r) {
            setTurn(0)
            setWalk(1)
        } else if (l) {
            setWalk(0)
            setTurn(-1)
        } else if (r) {
            setWalk(0)
            setTurn(1)
        } else {
            setWalk(0)
            setTurn(0)
        }
    } else if (mode == 3) {
        // shy: back away while something is close
        setTurn(0)
        setWalk(l || r ? -1 : 0)
    }
}

// ---------- start ----------
pins.digitalWritePin(DigitalPin.P13, 0)
pins.digitalWritePin(DigitalPin.P14, 0)
pins.digitalWritePin(DigitalPin.P15, 0)
pins.digitalWritePin(DigitalPin.P16, 0)
bluetooth.startUartService()
showPattern(FACE_SLEEP)

// What Proxi does until the remote sends its own rules.
ruleEvt = ["con", "dis", "a", "b", "logo", "shake", "loud"]
ruleCmd = [
    "f " + FACE_HAPPY + ";b stomp 5",
    "f " + FACE_SLEEP + ";b shake 2",
    "f " + FACE_HAPPY + ";e giggle",
    "f " + FACE_SILLY + ";b dance 3;f " + FACE_HAPPY,
    "f " + FACE_LOVE + ";e happy",
    "f " + FACE_UNSURE + ";e slide;f " + FACE_HAPPY,
    "f " + FACE_WOW + ";w 700;f " + FACE_HAPPY
]

bluetooth.onBluetoothConnected(function () {
    connected = true
    talk = false
    outbox = []
    fire("con")
})

bluetooth.onBluetoothDisconnected(function () {
    connected = false
    talk = false
    outbox = []
    reportMs = 0
    // never keep driving on a command from a remote that is gone
    if (mode == 0) motorsOff()
    fire("dis")
})

bluetooth.onUartDataReceived(serial.delimiters(Delimiters.NewLine), function () {
    handle(bluetooth.uartReadUntil(serial.delimiters(Delimiters.NewLine)))
})

// the same commands also work over the USB cable, for testing from a computer
serial.setRxBufferSize(80)
serial.onDataReceived(serial.delimiters(Delimiters.NewLine), function () {
    handle(serial.readUntil(serial.delimiters(Delimiters.NewLine)))
})

input.onButtonPressed(Button.A, function () {
    fire("a")
})
input.onButtonPressed(Button.B, function () {
    fire("b")
})
input.onButtonPressed(Button.AB, function () {
    fire("ab")
})
input.onLogoEvent(TouchButtonEvent.Pressed, function () {
    fire("logo")
})
input.onGesture(Gesture.Shake, function () {
    // his own walking shakes him, so only count it while he stands still
    if (quiet()) fire("shake")
})
input.onSound(DetectedSound.Loud, function () {
    // ignore his own motors and beeps
    if (quiet()) fire("loud")
})

// runs queued commands one after another
control.inBackground(function () {
    while (true) {
        if (queue.length > 0) {
            run(queue.shift())
        } else {
            basic.pause(10)
        }
    }
})

// sends lines to the remote without ever holding up the motors
control.inBackground(function () {
    while (true) {
        if (outbox.length > 0) {
            const line = outbox.shift()
            serial.writeLine(line)
            if (connected && talk) bluetooth.uartWriteLine(line)
        } else {
            basic.pause(20)
        }
    }
})

basic.forever(function () {
    const now = input.runningTime()
    if (motorDeadline != 0 && now > motorDeadline) motorsOff()
    irLv = irRead(true)
    // The receivers still glow for a moment after a pulse: reading the other
    // eye straight away gives it a false baseline, so wait before the second.
    basic.pause(10)
    irRv = irRead(false)
    const l = irLv > irThreshold
    const r = irRv > irThreshold
    if (l && !irL) fire("irl")
    if (r && !irR) fire("irr")
    irL = l
    irR = r
    autopilot(l, r)
    if (reportMs > 0 && now - lastReport >= reportMs) {
        lastReport = now
        say(status())
    }
    // the same readings on the USB cable, for checking him from a computer
    if (now - lastSerial >= 1000) {
        lastSerial = now
        serial.writeLine(status())
    }
    basic.pause(60)
})
