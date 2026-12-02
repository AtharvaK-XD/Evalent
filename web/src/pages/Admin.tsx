// /admin: what the model calls cost, how fast they answer and how often they fail, how fast this
// browser draws the floor, the scoring accuracy test, and scores people marked as unfair. Open in
// the local demo; otherwise only for the emails in ADMIN_EMAILS.

import * as React from "react"
import {
    addFlagToEval,
    adminFlags,
    adminMetrics,
    evalSet,
    runEval,
    saveEvalLabels,
    type CallSummary,
    type EvalItem,
    type EvalResult,
    type FlaggedAnswer,
    type Metrics,
} from "../lib/api"
import { errorMessage, Loading, Masthead, Notice, PageFoot, useRequireSignIn } from "../ui"
import { useStage, useStageEffect } from "../world/Stage"

const PURPOSES: Record<string, string> = {
    interviewer: "Interviewer replies",
    assess: "Answer checks (follow-ups)",
    report: "Feedback reports",
    resume: "Resume reading",
    eval: "Scoring test",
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

/** How fast this browser draws the floor: the first picture, the people, and frames a second. */
function SpeedReport() {
    const { world } = useStage()
    const [, tick] = React.useState(0)
    React.useEffect(() => {
        const timer = window.setInterval(() => tick((n) => n + 1), 1000)
        return () => window.clearInterval(timer)
    }, [])
    if (!world) return null
    const { stats, quality } = world
    const fps = Math.round(stats.fps)
    return (
        <section className="speed">
            <h2 className="section-title">How fast this browser draws the floor</h2>
            <dl className="delivery-stats">
                <div>
                    <dt>First picture</dt>
                    <dd>{ms(stats.firstFrameMs)} after opening</dd>
                </div>
                <div>
                    <dt>Interviewers seated</dt>
                    <dd>{ms(stats.readyMs)} after opening</dd>
                </div>
                <div>
                    <dt>Frames a second</dt>
                    <dd className={fps && fps < 30 ? "slow" : ""}>{fps || "—"}</dd>
                </div>
                <div>
                    <dt>Picture</dt>
                    <dd>
                        {quality.tier} quality at {Math.round(quality.scale * 100)}% resolution, {stats.people} people
                    </dd>
                </div>
            </dl>
            <p className="hint">
                Measured live in this tab. Below 30 frames a second the floor lowers its resolution, then its costliest effects, to stay
                smooth (unless the waiting room is set to Sharpest).
            </p>
        </section>
    )
}

/** Scores people marked as unfair; any can join the scoring test, unscored, for you to score. */
function FlaggedAnswers({ onAdded }: { onAdded: () => void }) {
    const [flags, setFlags] = React.useState<FlaggedAnswer[] | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    React.useEffect(() => {
        adminFlags().then(setFlags, (reason) => setError(errorMessage(reason)))
    }, [])
    if (error) return <Notice kind="error">{error}</Notice>
    if (!flags?.length) return null
    return (
        <section className="flags">
            <h2 className="section-title">Scores marked as unfair</h2>
            <p className="hint">
                Add an answer to the scoring test to check it against your own score. These are real answers, so they stay on this
                computer and out of the repository.
            </p>
            <ol className="eval-items">
                {flags.map((flag) => (
                    <li key={flag.id}>
                        <p className="eval-q">
                            {flag.question} <small>Scored {flag.score}/10</small>
                        </p>
                        <blockquote>{flag.answer}</blockquote>
                        {flag.note && <p className="hint">Their note: {flag.note}</p>}
                        {flag.added ? (
                            <p className="hint">In the scoring test.</p>
                        ) : (
                            <button
                                type="button"
                                className="textlink"
                                onClick={() =>
                                    addFlagToEval(flag.id)
                                        .then(() => {
                                            setFlags((now) => (now ?? []).map((f) => (f.id === flag.id ? { ...f, added: true } : f)))
                                            onAdded()
                                        })
                                        .catch((reason) => setError(errorMessage(reason)))
                                }
                            >
                                Add to the scoring test
                            </button>
                        )}
                    </li>
                ))}
            </ol>
        </section>
    )
}

/** The scoring accuracy test: you score sample answers, the model scores them, and we compare. */
function ScoringTest() {
    const [items, setItems] = React.useState<EvalItem[] | null>(null)
    const [result, setResult] = React.useState<EvalResult | null>(null)
    const [scores, setScores] = React.useState<Record<string, number | null>>({})
    const [state, setState] = React.useState<"idle" | "saving" | "running">("idle")
    const [error, setError] = React.useState<string | null>(null)
    const [open, setOpen] = React.useState(false)

    React.useEffect(() => {
        evalSet().then(
            (data) => {
                setItems(data.items)
                setResult(data.last)
                setScores(Object.fromEntries(data.items.map((i) => [i.id, i.human_score])))
            },
            (reason) => setError(errorMessage(reason)),
        )
    }, [])

    if (error) return <Notice kind="error">{error}</Notice>
    if (!items) return null
    const labelled = Object.values(scores).filter((s) => s !== null).length
    const dirty = items.some((i) => i.human_score !== scores[i.id])

    async function save() {
        setState("saving")
        try {
            await saveEvalLabels(scores)
            setItems((now) => now && now.map((i) => ({ ...i, human_score: scores[i.id] ?? null })))
        } catch (reason) {
            setError(errorMessage(reason))
        } finally {
            setState("idle")
        }
    }

    async function run() {
        setState("running")
        try {
            if (dirty) await saveEvalLabels(scores)
            setResult(await runEval())
        } catch (reason) {
            setError(errorMessage(reason))
        } finally {
            setState("idle")
        }
    }

    const m = result?.metrics
    return (
        <section className="scoring-test">
            <h2 className="section-title">How far to trust the scores</h2>
            <p className="hint">
                Score each sample answer yourself, from 0 to 10, then let the model score the same answers. The closer the two, the more
                the feedback can be trusted. You have scored {labelled} of {items.length}. With a Claude key, a run makes one call per
                scored answer.
            </p>
            {m && m.n > 0 && (
                <dl className="delivery-stats">
                    <div>
                        <dt>Average gap</dt>
                        <dd>{m.mae} points</dd>
                    </div>
                    <div>
                        <dt>Within one point</dt>
                        <dd>{Math.round((m.within_one ?? 0) * 100)}% of answers</dd>
                    </div>
                    <div>
                        <dt>Agreement (Pearson)</dt>
                        <dd>{m.pearson ?? "—"}</dd>
                    </div>
                    <div>
                        <dt>Same order (Spearman)</dt>
                        <dd>{m.spearman ?? "—"}</dd>
                    </div>
                    <div>
                        <dt>Scorer</dt>
                        <dd>
                            {result!.model}, {m.n} answers, {new Date(result!.at).toLocaleDateString()}
                        </dd>
                    </div>
                </dl>
            )}
            <div className="row-links">
                <button type="button" className="textlink" onClick={() => setOpen(!open)}>
                    {open ? "Hide the answers" : "Score the answers"}
                </button>
                {dirty && (
                    <button type="button" className="textlink" disabled={state !== "idle"} onClick={save}>
                        {state === "saving" ? "Saving…" : "Save my scores"}
                    </button>
                )}
                <button type="button" className="link-strong" disabled={state !== "idle" || labelled === 0} onClick={run}>
                    {state === "running" ? "The model is scoring…" : "Run the test"}
                </button>
            </div>
            {open && (
                <ol className="eval-items">
                    {items.map((item) => (
                        <li key={item.id}>
                            <p className="eval-q">
                                {item.question} {item.flagged && <small>Marked as unfair</small>}
                            </p>
                            <blockquote>{item.answer}</blockquote>
                            <details>
                                <summary>What a good answer covers</summary>
                                <ul>
                                    {item.rubric_points.map((point) => (
                                        <li key={point}>{point}</li>
                                    ))}
                                </ul>
                            </details>
                            <label className="eval-score">
                                Your score
                                <input
                                    type="range"
                                    min={0}
                                    max={10}
                                    value={scores[item.id] ?? 5}
                                    onChange={(e) => setScores({ ...scores, [item.id]: Number(e.target.value) })}
                                />
                                <output>{scores[item.id] ?? "not scored"}</output>
                                {scores[item.id] !== null && (
                                    <button type="button" className="textlink" onClick={() => setScores({ ...scores, [item.id]: null })}>
                                        Clear
                                    </button>
                                )}
                            </label>
                        </li>
                    ))}
                </ol>
            )}
        </section>
    )
}

export default function Admin() {
    const { ready, problem } = useRequireSignIn()
    const [metrics, setMetrics] = React.useState<Metrics | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [testVersion, setTestVersion] = React.useState(0)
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
            <main id="main" className="wrap admin">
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
                <SpeedReport />
                {metrics && <ScoringTest key={testVersion} />}
                {metrics && <FlaggedAnswers onAdded={() => setTestVersion((n) => n + 1)} />}
            </main>
            <PageFoot />
        </div>
    )
}
