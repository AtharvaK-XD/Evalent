// /practice: what to work on between interviews. How ready you are for a role, a question a
// day with a streak, a plan built from your weakest topics, the question library, and every
// answer you have given to one question side by side.

import * as React from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { avatarById } from "../call/avatars"
import {
    createInterview,
    dailyQuestion,
    practiceOverview,
    questionAttempts,
    questionLibrary,
    savedRole,
    type Attempts,
    type Daily,
    type InterviewType,
    type LibraryQuestion,
    type Overview,
} from "../lib/api"
import { useStageEffect } from "../world/Stage"
import { errorMessage, isSignedOut, Loading, Masthead, Notice, PageFoot, TYPE_LABELS, useRequireSignIn } from "../ui"

const ROLES = [
    "AI Engineer",
    "ML Engineer",
    "Frontend Developer",
    "Backend Developer",
    "Data Analyst",
    "Product Manager",
    "Product Designer",
    "Campus placement",
]

const KIND_LABELS: Record<string, string> = {
    technical: "Technical",
    behavioural: "Behavioural",
    system_design: "System design",
    coding: "Coding",
    debugging: "Debugging",
    sql: "SQL",
    hr: "HR",
}

/** The interview type a single library question runs as. */
function typeFor(qtype: string): InterviewType {
    return (["coding", "debugging", "sql", "system_design", "behavioural", "hr"] as const).find((t) => t === qtype) ?? "technical"
}

function Trend({ scores }: { scores: number[] }) {
    if (scores.length < 2) return null
    const width = 240
    const height = 56
    const x = (i: number) => 4 + (i / (scores.length - 1)) * (width - 8)
    const y = (s: number) => height - 4 - (s / 100) * (height - 8)
    const path = scores.map((s, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(s).toFixed(1)}`).join(" ")
    return (
        <svg className="trend" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Scores: ${scores.join(", ")}`}>
            <path d={path} />
            {scores.map((s, i) => (
                <circle key={i} cx={x(i)} cy={y(s)} r={i === scores.length - 1 ? 3.5 : 2} />
            ))}
        </svg>
    )
}

export default function Practice() {
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const [params, setParams] = useSearchParams()
    const [role, setRole] = React.useState(() => savedRole() || ROLES[0])
    const [overview, setOverview] = React.useState<Overview | null>(null)
    const [daily, setDaily] = React.useState<Daily | null>(null)
    const [library, setLibrary] = React.useState<LibraryQuestion[] | null>(null)
    const [attempts, setAttempts] = React.useState<Attempts | null>(null)
    const [kind, setKind] = React.useState("all")
    const [search, setSearch] = React.useState("")
    const [starting, setStarting] = React.useState<string | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const compare = params.get("compare")
    useStageEffect((w) => w.overview({ shift: 0, tags: false }), [])

    React.useEffect(() => {
        if (!ready) return
        let cancelled = false
        setError(null)
        Promise.all([practiceOverview(role), dailyQuestion(role), questionLibrary(role)])
            .then(([o, d, l]) => {
                if (cancelled) return
                setOverview(o)
                setDaily(d)
                setLibrary(l)
            })
            .catch((reason) => {
                if (isSignedOut(reason)) navigate("/login")
                if (!cancelled) setError(errorMessage(reason))
            })
        return () => {
            cancelled = true
        }
    }, [ready, role, navigate])

    React.useEffect(() => {
        if (!ready || !compare) return setAttempts(null)
        questionAttempts(compare)
            .then(setAttempts)
            .catch((reason) => setError(errorMessage(reason)))
    }, [ready, compare])

    if (!ready) return <Loading problem={problem} />

    async function practise(question: LibraryQuestion) {
        setStarting(question.slug)
        setError(null)
        try {
            const interview = await createInterview({
                role,
                level: "junior",
                type: typeFor(question.qtype),
                duration: 15,
                question_slugs: [question.slug],
            })
            navigate(`/interview/${interview.id}`)
        } catch (reason) {
            setError(errorMessage(reason))
            setStarting(null)
        }
    }

    const shown = (library ?? []).filter(
        (q) => (kind === "all" || q.qtype === kind) && (!search.trim() || q.text.toLowerCase().includes(search.trim().toLowerCase())),
    )
    const kinds = [...new Set((library ?? []).map((q) => q.qtype))]

    return (
        <div className="floating practice-page">
            <Masthead signedIn />
            <div className="veil" aria-hidden="true" />
            <main className="wrap">
                <div className="page-title">
                    <div>
                        <h1>Practice</h1>
                    </div>
                    <label className="role-pick">
                        <span>For</span>
                        <select
                            value={role}
                            onChange={(e) => {
                                setRole(e.target.value)
                                localStorage.setItem("evalent.role", e.target.value)
                            }}
                        >
                            {[...new Set([role, ...ROLES])].map((name) => (
                                <option key={name}>{name}</option>
                            ))}
                        </select>
                    </label>
                </div>
                {error && <Notice kind="error">{error}</Notice>}

                {compare && attempts && (
                    <section className="compare" aria-label="Your answers to one question">
                        <p className="crumbs">
                            <button type="button" className="textlink" onClick={() => setParams({})}>
                                Back to practice
                            </button>
                        </p>
                        <h2 className="section-title">{attempts.question ?? "This question"}</h2>
                        {attempts.attempts.length === 0 ? (
                            <p className="hint">You haven't answered this one yet.</p>
                        ) : (
                            <div className="attempts">
                                {[...attempts.attempts].reverse().map((a, i) => (
                                    <article key={a.interview_id}>
                                        <header>
                                            <b>{i === 0 ? "First try" : i === attempts.attempts.length - 1 ? "Latest" : `Try ${i + 1}`}</b>
                                            <span>
                                                {new Date(a.date).toLocaleDateString(undefined, { day: "numeric", month: "short" })} with{" "}
                                                {avatarById(a.interviewer).name}
                                            </span>
                                            {a.score !== null && <span className="q-score">{a.score}/10</span>}
                                        </header>
                                        <p>{a.answer}</p>
                                        {a.comment && <small>{a.comment}</small>}
                                    </article>
                                ))}
                            </div>
                        )}
                        <button
                            type="button"
                            className="link-strong"
                            disabled={!!starting}
                            onClick={() =>
                                attempts.question &&
                                practise({ slug: attempts.slug, text: attempts.question, qtype: library?.find((q) => q.slug === attempts.slug)?.qtype ?? "technical", topic: "", difficulty: "", role: "" })
                            }
                        >
                            {starting === attempts.slug ? "Setting it up…" : "Answer it again"}
                        </button>
                    </section>
                )}

                {!compare && overview && (
                    <section className="readiness">
                        <div className="ready-score">
                            <span className="big">{overview.readiness ?? "–"}</span>
                            <div>
                                <p className={`verdict ${overview.label === "Ready" ? "ready" : overview.label === "Close" ? "close" : "not_yet"}`}>
                                    {overview.label}
                                </p>
                                <p className="hint">
                                    {overview.readiness === null
                                        ? `Finish an interview for ${role} to see how ready you are.`
                                        : `Readiness for ${role}, from your last ${overview.interviews_counted} scored interview${overview.interviews_counted === 1 ? "" : "s"}, newest counting most.`}
                                    {overview.readiness !== null && overview.interviews_counted < 3 && " Three or more give a steadier figure."}
                                </p>
                            </div>
                            <Trend scores={overview.trend} />
                        </div>
                        <p className="streak">
                            {overview.streak > 0
                                ? `${overview.streak}-day streak. Keep it going with today's question.`
                                : "Answer today's question to start a streak."}
                        </p>
                    </section>
                )}

                {!compare && daily?.question && (
                    <section className="daily">
                        <h2 className="section-title">Today's question</h2>
                        <p className="daily-text">{daily.question.text}</p>
                        <p className="hint">
                            {KIND_LABELS[daily.question.qtype] ?? daily.question.qtype} · {daily.question.topic.replace(/_/g, " ")}
                            {daily.done_today && " · Done today"}
                        </p>
                        <button type="button" className="link-strong" disabled={!!starting} onClick={() => practise(daily.question!)}>
                            {starting === daily.question.slug ? "Setting it up…" : daily.done_today ? "Answer it again" : "Answer it now, out loud"}
                        </button>
                    </section>
                )}

                {!compare && overview && overview.plan.length > 0 && (
                    <section className="plan">
                        <h2 className="section-title">Your practice plan</h2>
                        <p className="hint">Your weakest topics in recent interviews, with questions to drill each one.</p>
                        <ol>
                            {overview.plan.map((step) => (
                                <li key={step.topic}>
                                    <h3>
                                        {step.topic} <small>averaging {step.average}/10</small>
                                    </h3>
                                    <ul>
                                        {step.questions.map((q) => (
                                            <li key={q.slug}>
                                                <span>{q.text}</span>
                                                <button type="button" className="textlink" disabled={!!starting} onClick={() => practise(q)}>
                                                    {starting === q.slug ? "Setting it up…" : "Practise"}
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                </li>
                            ))}
                        </ol>
                        {overview.study_topics.length > 0 && <p className="hint">Also revise: {overview.study_topics.join(", ")}.</p>}
                    </section>
                )}

                {!compare && library && (
                    <section className="library">
                        <h2 className="section-title">Question library</h2>
                        <div className="library-filters">
                            <input
                                type="search"
                                placeholder="Search questions"
                                aria-label="Search questions"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                            />
                            <div className="kind-links" role="group" aria-label="Kind of question">
                                {["all", ...kinds].map((k) => (
                                    <button key={k} type="button" className={kind === k ? "on" : ""} aria-pressed={kind === k} onClick={() => setKind(k)}>
                                        {k === "all" ? "All" : (KIND_LABELS[k] ?? TYPE_LABELS[k as keyof typeof TYPE_LABELS] ?? k)}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <ul className="library-list">
                            {shown.map((q) => (
                                <li key={q.slug}>
                                    <span className="q-text">{q.text}</span>
                                    <small>
                                        {KIND_LABELS[q.qtype] ?? q.qtype} · {q.topic.replace(/_/g, " ")} · {q.difficulty}
                                    </small>
                                    <span className="q-actions">
                                        <button type="button" className="textlink" disabled={!!starting} onClick={() => practise(q)}>
                                            {starting === q.slug ? "Setting it up…" : "Practise"}
                                        </button>
                                        <button type="button" className="textlink" onClick={() => setParams({ compare: q.slug })}>
                                            Your answers
                                        </button>
                                    </span>
                                </li>
                            ))}
                        </ul>
                        {shown.length === 0 && <p className="hint">No questions match.</p>}
                    </section>
                )}
            </main>
            <PageFoot />
        </div>
    )
}
