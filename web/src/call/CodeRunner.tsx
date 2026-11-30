// Runs what the candidate wrote, so the interviewer can talk about real results.
//
// JavaScript runs in a throwaway Web Worker with the network and storage switched off and a
// two-second limit. SQL runs on the server against a fresh copy of a small sample database.
// Python cannot run in the browser without downloading an interpreter, so it is not run.

import * as React from "react"
import { errorMessage } from "../ui"
import { runSql, type SqlResult } from "../lib/api"

export type RunLanguage = "javascript" | "sql" | "python" | "other"

const TIME_LIMIT_MS = 2000
const MAX_OUTPUT = 4000

/** A guess at the language from the code itself. */
export function guessLanguage(code: string, qtype: string): RunLanguage {
    if (qtype === "sql") return "sql"
    if (/^\s*(def |import |from \w+ import|print\()/m.test(code) || /:\s*\n\s{4}/.test(code)) return "python"
    if (/\b(function|const|let|=>|console\.log)\b/.test(code)) return "javascript"
    return "other"
}

// The worker switches off everything that reaches outside before it runs any code.
const WORKER_SOURCE = `
const lines = [];
const show = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch { return String(v); } };
const log = (...args) => lines.push(args.map(show).join(" "));
self.console = { log, info: log, warn: log, error: log };
for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "BroadcastChannel"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false }); } catch {}
}
self.onmessage = async (event) => {
  try {
    const run = new Function(event.data);
    await run();
    await new Promise((r) => setTimeout(r, 300));
    self.postMessage({ ok: true, lines });
  } catch (error) {
    self.postMessage({ ok: false, lines, error: String(error && error.message || error) });
  }
};
`

export function runJavaScript(code: string): Promise<{ output: string; error: string | null }> {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }))
        const worker = new Worker(url)
        const finish = (output: string, error: string | null) => {
            window.clearTimeout(timer)
            worker.terminate()
            URL.revokeObjectURL(url)
            resolve({ output: output.slice(0, MAX_OUTPUT), error })
        }
        const timer = window.setTimeout(() => finish("", "Stopped after two seconds. Is there an endless loop?"), TIME_LIMIT_MS)
        worker.onmessage = (event: MessageEvent<{ ok: boolean; lines: string[]; error?: string }>) =>
            finish(event.data.lines.join("\n"), event.data.ok ? null : (event.data.error ?? "It failed."))
        worker.onerror = (event) => {
            event.preventDefault()
            finish("", event.message || "It failed to start.")
        }
        worker.postMessage(code)
    })
}

/** The Run button and its output, under the editor. */
export function CodeRunner({ code, qtype }: { code: string; qtype: string }) {
    const language = guessLanguage(code, qtype)
    const [running, setRunning] = React.useState(false)
    const [output, setOutput] = React.useState<{ text: string; error: string | null } | null>(null)
    const [table, setTable] = React.useState<SqlResult | null>(null)

    if (language === "python" || language === "other") {
        return (
            <p className="runner-note">
                {language === "python"
                    ? "Python runs in your head here: walk through it out loud with an example input."
                    : "Talk through what this code does with an example input."}
            </p>
        )
    }

    async function run() {
        setRunning(true)
        setOutput(null)
        setTable(null)
        try {
            if (language === "sql") {
                const query = code
                    .split("\n")
                    .filter((line) => !line.trim().startsWith("--"))
                    .join("\n")
                const result = await runSql(query)
                if (result.error) setOutput({ text: "", error: result.error })
                else setTable(result)
            } else {
                const result = await runJavaScript(code)
                setOutput({ text: result.output || "(nothing was printed)", error: result.error })
            }
        } catch (reason) {
            setOutput({ text: "", error: errorMessage(reason) })
        } finally {
            setRunning(false)
        }
    }

    return (
        <div className="runner">
            <button type="button" className="link-strong" disabled={running || !code.trim()} onClick={run}>
                {running ? "Running…" : language === "sql" ? "Run on the sample data" : "Run it"}
            </button>
            {output && (
                <pre className={output.error ? "runner-out error" : "runner-out"} aria-live="polite">
                    {output.text}
                    {output.error && `${output.text ? "\n" : ""}${output.error}`}
                </pre>
            )}
            {table && (
                <div className="runner-table" aria-live="polite">
                    <table>
                        <thead>
                            <tr>
                                {table.columns.map((c) => (
                                    <th key={c}>{c}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((row, i) => (
                                <tr key={i}>
                                    {row.map((cell, j) => (
                                        <td key={j}>{cell === null ? "null" : String(cell)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <small>
                        {table.rows.length} row{table.rows.length === 1 ? "" : "s"}
                        {table.truncated ? ", first 50 shown" : ""}
                    </small>
                </div>
            )}
        </div>
    )
}
