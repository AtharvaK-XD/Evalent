// /admin: what the model calls cost, how fast they answer and how often they fail. Open in the
// local demo; otherwise only for the emails in ADMIN_EMAILS.

import * as React from "react"
import { adminMetrics, type CallSummary, type Metrics } from "../lib/api"
import { errorMessage, Loading, Masthead, Notice, PageFoot, useRequireSignIn } from "../ui"
import { useStageEffect } from "../world/Stage"

const PURPOSES: Record<string, string> = {
    interviewer: "Interviewer replies",
    assess: "Answer checks (follow-ups)",
    report: "Feedback reports",
    resume: "Resume reading",
}

const ms = (value: number | null) => (value === null ? "—" : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`)
const usd = (value: number | null) => (value === null ? "—" : `$${value.toFixed(value < 0.1 ? 4 : 2)}`)

function Row({ name, summary }: { name: string; summary: CallSummary }) {
    return (
        <div className="metric-row">
            <h3>{name}</h3>
            <p>
                <span>{summary.calls} calls</span>
                <span>{summary.calls ? Math.round((summary.ok / summary.calls) * 100) : 0}% succeeded</span>
                <span>first word {ms(summary.ttft_p50_ms)} typical, {ms(summary.ttft_p95_ms)} slowest 5%</span>
                <span>whole reply {ms(summary.latency_ms)} on average</span>
                <span>
                    {summary.input_tokens.toLocaleString()} in · {summary.output_tokens.toLocaleString()} out ·{" "}
                    {summary.cached_tokens.toLocaleString()} from cache
                </span>
                <span>{usd(summary.cost_usd)}</span>
            </p>
        </div>
    )
}

export default function Admin() {
    const { ready, problem } = useRequireSignIn()
    const [metrics, setMetrics] = React.useState<Metrics | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    useStageEffect((w) => w.overview({ shift: 0, tags: false }), [])

    React.useEffect(() => {
        if (!ready) return
        adminMetrics().then(setMetrics, (reason) => setError(errorMessage(reason)))
    }, [ready])

    if (!ready) return <Loading problem={problem} />
    return (
        <div className="floating">
            <Masthead signedIn />
            <div className="veil" aria-hidden="true" />
            <main className="wrap admin">
                <div className="page-title">
                    <div>
                        <h1>Under the hood</h1>
                        <p className="hint">The last 500 calls to Claude: cost, speed and reliability.</p>
                    </div>
                </div>
                {error && <Notice kind="error">{error}</Notice>}
                {metrics && metrics.total.calls === 0 && (
                    <p className="serif">No model calls yet. In the demo the interviewer is scripted, so nothing is billed.</p>
                )}
                {metrics && metrics.total.calls > 0 && (
                    <>
                        <p className="admin-headline">
                            <strong>{usd(metrics.total.cost_usd)}</strong> in total
                            {metrics.cost_per_interview_usd !== null && (
                                <>
                                    {" "}
                                    · <strong>{usd(metrics.cost_per_interview_usd)}</strong> per interview
                                </>
                            )}
                        </p>
                        <Row name="Everything" summary={metrics.total} />
                        {Object.entries(metrics.by_purpose).map(([purpose, summary]) => (
                            <Row key={purpose} name={PURPOSES[purpose] ?? purpose} summary={summary} />
                        ))}
                        <h2 className="section-title">Latest calls</h2>
                        <ol className="admin-recent">
                            {metrics.recent.map((call) => (
                                <li key={call.at + call.purpose}>
                                    {new Date(call.at).toLocaleTimeString()} · {PURPOSES[call.purpose] ?? call.purpose} · {call.model} ·{" "}
                                    {call.status} · {ms(call.latency_ms)} · {usd(call.cost_usd)}
                                </li>
                            ))}
                        </ol>
                    </>
                )}
            </main>
            <PageFoot />
        </div>
    )
}
