// Real-browser check: opens every page of the running demo in Chrome or Edge (the one already on
// this computer; nothing is downloaded) at desktop and phone sizes, runs a whole interview through
// the app's own API module, and reports anything that is cut off, overlapping, wider than the
// screen, or that logs an error.
//
//   1. Start the demo (scripts/run-demo.ps1, or the demo-backend and demo-web servers)
//   2. node tools/browser-check.mjs [http://localhost:5173]
//
// Set BROWSER to a browser's path to choose it. Exits with 1 if anything is wrong.

import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BASE = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "")
const SIZES = [
    { name: "desktop", width: 1366, height: 800, mobile: false, interview: true },
    { name: "phone", width: 390, height: 844, mobile: true, interview: true },
    { name: "small phone", width: 340, height: 640, mobile: true, interview: false },
]
const PAGES = ["/", "/setup", "/practice", "/history", "/admin"]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function findBrowser() {
    const candidates = [
        process.env.BROWSER,
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    const found = candidates.find((path) => path && existsSync(path))
    if (!found) throw new Error("No Chrome or Edge found. Set BROWSER to its path.")
    return found
}

async function launch() {
    const profile = mkdtempSync(join(tmpdir(), "evalent-check-"))
    const child = spawn(
        findBrowser(),
        [
            "--headless=new",
            "--remote-debugging-port=0",
            `--user-data-dir=${profile}`,
            "--no-first-run",
            "--no-default-browser-check",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--enable-unsafe-swiftshader",
            // Many page loads in a row reset the software renderer; do not let that block WebGL.
            "--disable-domain-blocking-for-3d-apis",
            "--autoplay-policy=no-user-gesture-required",
            "about:blank",
        ],
        { stdio: "ignore" },
    )
    const portFile = join(profile, "DevToolsActivePort")
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
    if (!existsSync(portFile)) throw new Error("The browser did not start.")
    await sleep(200)
    const port = readFileSync(portFile, "utf8").split("\n")[0].trim()
    return {
        port,
        async close() {
            const exited = new Promise((resolve) => child.once("exit", resolve))
            child.kill()
            await Promise.race([exited, sleep(5000)])
            for (let i = 0; i < 10; i++) {
                try {
                    rmSync(profile, { recursive: true, force: true })
                    return
                } catch {
                    await sleep(500) // the browser is still letting go of its files
                }
            }
        },
    }
}

/** A minimal Chrome DevTools Protocol client for one page. */
async function openPage(port) {
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json()
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = reject
    })
    let next = 1
    const waiting = new Map()
    const listeners = []
    socket.onmessage = (event) => {
        const message = JSON.parse(event.data)
        if (message.id && waiting.has(message.id)) {
            const { resolve, reject } = waiting.get(message.id)
            waiting.delete(message.id)
            if (message.error) reject(new Error(message.error.message))
            else resolve(message.result)
        } else if (message.method) {
            for (const listen of listeners) listen(message)
        }
    }
    const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const id = next++
            waiting.set(id, { resolve, reject })
            socket.send(JSON.stringify({ id, method, params }))
        })
    const errors = []
    listeners.push((message) => {
        if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
        if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")
            errors.push(message.params.args.map((a) => a.value ?? a.description ?? "").join(" "))
    })
    await send("Runtime.enable")
    await send("Page.enable")
    // A headless browser draws the 3D floor in software; the lowest quality keeps it moving.
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "localStorage.setItem('evalent-quality', 'low')" })
    const evaluate = async (expression, seconds = 30) => {
        const result = await Promise.race([
            send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
            sleep(seconds * 1000).then(() => {
                throw new Error(`The page took longer than ${seconds} s`)
            }),
        ])
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
        return result.result.value
    }
    const go = async (url) => {
        const loaded = new Promise((resolve) => listeners.push((m) => m.method === "Page.loadEventFired" && resolve()))
        await send("Page.navigate", { url })
        await Promise.race([loaded, sleep(15000)])
    }
    return { send, evaluate, go, errors, close: () => socket.close() }
}

// Runs in the page: what is cut off, overlapping or too wide.
const LAYOUT_CHECK = `(() => {
    const problems = []
    const W = innerWidth, H = innerHeight
    if (document.documentElement.scrollWidth > W + 1) problems.push("The page is wider than the screen (" + document.documentElement.scrollWidth + "px)")
    const scrolls = (el) => {
        for (let e = el.parentElement; e; e = e.parentElement) {
            const s = getComputedStyle(e)
            if (/(auto|scroll|hidden)/.test(s.overflowX) && e.scrollWidth > e.clientWidth) return true
        }
        return false
    }
    const shown = (el) => {
        const s = getComputedStyle(el)
        if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.05) return false
        const r = el.getBoundingClientRect()
        return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W
    }
    const name = (el) => (el.innerText || el.getAttribute("aria-label") || el.placeholder || el.tagName).trim().replace(/\\s+/g, " ").slice(0, 40)
    const items = [...document.querySelectorAll("main a, main button, main h1, main h2, main h3, main label, main input, main select, main textarea, main p, .masthead a, .masthead button")]
        .filter((el) => !el.closest(".world-labels") && !el.classList.contains("skip-link") && shown(el))
    for (const el of items) {
        const r = el.getBoundingClientRect()
        if ((r.right > W + 1 || r.left < -1) && !scrolls(el)) problems.push("Cut off at the edge: " + name(el))
    }
    // Overlaps between separate pieces of text or controls (not one inside the other).
    const boxes = items.filter((el) => /^(A|BUTTON|H1|H2|H3|LABEL|INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i], b = boxes[j]
            if (a.contains(b) || b.contains(a)) continue
            const p = a.getBoundingClientRect(), q = b.getBoundingClientRect()
            const x = Math.min(p.right, q.right) - Math.max(p.left, q.left)
            const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
            if (x > 3 && y > 3) problems.push("Overlapping: " + name(a) + " / " + name(b))
        }
    }
    return [...new Set(problems)].slice(0, 12)
})()`

async function checkPage(page, path, size) {
    console.log(`  ${size.name} ${path}`)
    page.errors.length = 0
    await page.go(BASE + path)
    await sleep(3500)
    const problems = await page.evaluate(LAYOUT_CHECK)
    const errors = page.errors.filter((e) => !/favicon|ERR_CONNECTION_REFUSED.*voice|getUserMedia/.test(e))
    const unique = [...new Set(errors.map((e) => "Error: " + e.split("\n")[0]))]
    return [...problems, ...unique].map((p) => `${size.name} ${path}: ${p}`)
}

/** A whole interview through the app's own API module, then its report and replay pages. */
async function runInterview(page, size) {
    await page.go(BASE + "/setup")
    await sleep(2000)
    const id = await page.evaluate(`(async () => {
        const api = await import("/src/lib/api.ts")
        const interview = await api.createInterview({ role: "AI Engineer", level: "junior", type: "technical", duration: 15 })
        const quiet = { onProgress() {}, onToken() {}, onReset() {}, onDone() {} }
        let status = "created"
        await api.runTurn(interview.id, { kind: "start" }, { ...quiet, onProgress: (p) => (status = p.status) })
        for (let i = 0; i < 20 && status !== "completed"; i++) {
            const content = "I would cache the embeddings, measure latency and retrieval quality, and test it on real questions."
            await api.runTurn(interview.id, { kind: "answer", content, client_message_id: api.newMessageId(),
                delivery: { seconds: 40, words: 90, fillers: 3, filler_words: { um: 3 }, longest_pause: 2 } },
                { ...quiet, onProgress: (p) => (status = p.status) })
        }
        if (status !== "completed") throw new Error("The interview did not finish")
        return interview.id
    })()`, 240)
    const out = []
    for (const path of [`/interview/${id}`, `/interview/${id}/report`, `/interview/${id}/replay`]) out.push(...(await checkPage(page, path, size)))
    return out
}

// Never hang: give up after ten minutes.
const watchdog = setTimeout(() => {
    console.log("The check took longer than ten minutes and was stopped.")
    process.exit(1)
}, 600_000)
watchdog.unref()

const browser = await launch()
const problems = []
try {
    for (const size of SIZES) {
        const page = await openPage(browser.port)
        await page.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile })
        for (const path of PAGES) problems.push(...(await checkPage(page, path, size)))
        if (size.interview) problems.push(...(await runInterview(page, size)))
        page.close()
        console.log(`${size.name}: checked ${PAGES.length + (size.interview ? 3 : 0)} pages`)
    }
} catch (error) {
    problems.push(`The check could not finish: ${error.message}`)
} finally {
    await browser.close()
}
clearTimeout(watchdog)

if (problems.length) {
    console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}:`)
    for (const p of problems) console.log(" - " + p)
    process.exit(1)
}
console.log("\nEvery page fits and logs no errors, at desktop and phone sizes.")
process.exit(0)
