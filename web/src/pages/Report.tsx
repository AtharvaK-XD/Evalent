// /interview/:id/report: the feedback after an interview, with the transcript and, when
// you kept them, recordings of your answers to play back.

import * as React from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { avatarById, type Avatar } from "../call/avatars"
import { chooseVoice } from "../call/presenters"
import { deleteRecordings, listRecordings, type Recording } from "../call/recordings"
import {
    flagScore,
    getInterview,
    getReport,
    retryWeak,
    speechAudio,
    voiceConfig,
    type DeliveryReport,
    type Gap,
    type InterviewDetail,
    type QuestionReport,
    type Report,
} from "../lib/api"
import { errorMessage, isSignedOut, Loading, Masthead, Notice, PageFoot, TYPE_LABELS, useRequireSignIn } from "../ui"
import { useStageEffect } from "../world/Stage"
import { GapList } from "./Setup"

const VERDICT: Record<Report["verdict"], string> = {
    ready: "Ready for the real one",
    close: "Close. A few things to tighten",
    not_yet: "Not yet. Practise these first",
}

function ScoreRing({ score }: { score: number }) {
    const r = 54
    const length = 2 * Math.PI * r
    return (
        <svg className="ring" viewBox="0 0 128 128" role="img" aria-label={`Overall score ${score} out of 100`}>
            <circle cx="64" cy="64" r={r} className="track" />
            <circle
                cx="64"
                cy="64"
                r={r}
                className="value"
                style={{ strokeDasharray: length, strokeDashoffset: length * (1 - score / 100) }}
            />
            <text x="64" y="72" textAnchor="middle">
                {score}
            </text>
        </svg>
    )
}

/** 16-bit mono PCM as a playable WAV file. */
function wav(pcm: Uint8Array<ArrayBuffer>, rate: number): Blob {
    const header = new DataView(new ArrayBuffer(44))
    const text = (at: number, s: string) => [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)))
    text(0, "RIFF")
    header.setUint32(4, 36 + pcm.length, true)
    text(8, "WAVEfmt ")
    header.setUint32(16, 16, true)
    header.setUint16(20, 1, true)
    header.setUint16(22, 1, true)
    header.setUint32(24, rate, true)
    header.setUint32(28, rate * 2, true)
    header.setUint16(32, 2, true)
    header.setUint16(34, 16, true)
    text(36, "data")
    header.setUint32(40, pcm.length, true)
    return new Blob([header.buffer, pcm], { type: "audio/wav" })
}

/** Reads a stronger answer aloud in the interviewer's voice (ElevenLabs if set up, else the browser's). */
function HearIt({ text, avatar }: { text: string; avatar: Avatar }) {
    const [playing, setPlaying] = React.useState(false)
    const stop = React.useRef<() => void>(() => {})
    React.useEffect(() => () => stop.current(), [])
    async function play() {
        if (playing) return stop.current()
        setPlaying(true)
        const done = () => setPlaying(false)
        const config = await voiceConfig().catch(() => ({ speech: false }))
        if (config.speech) {
            try {
                const abort = new AbortController()
                const stream = await speechAudio(text, avatar.voice, abort.signal)
                const pcm = new Uint8Array(await new Response(stream).arrayBuffer()) as Uint8Array<ArrayBuffer>
                const audio = new Audio(URL.createObjectURL(wav(pcm, 16000)))
                stop.current = () => {
                    abort.abort()
                    audio.pause()
                    done()
                }
                audio.onended = done
                await audio.play()
                return
            } catch {
                // fall back to the browser's voice
            }
        }
        const utterance = new SpeechSynthesisUtterance(text)
        const voice = chooseVoice(avatar.voice)
        if (voice) utterance.voice = voice
        utterance.onend = done
        utterance.onerror = done
        stop.current = () => {
            speechSynthesis.cancel()
            done()
        }
        speechSynthesis.speak(utterance)
    }
    return (
        <button type="button" className="textlink hear" onClick={play}>
            {playing ? "Stop" : `Hear ${avatar.name} say it`}
        </button>
    )
}

/** Each spoken answer's length and pace, against an easy-to-follow range. */
function PaceChart({ answers }: { answers: NonNullable<DeliveryReport["per_answer"]> }) {
    if (answers.length < 2) return null
    const width = 560
    const height = 150
    const bar = (width - 40) / answers.length
    const longest = Math.max(150, ...answers.map((a) => a.seconds))
    const y = (seconds: number) => height - 24 - (seconds / longest) * (height - 44)
    const paceY = (wpm: number) => height - 24 - (Math.min(220, wpm) / 220) * (height - 44)
    return (
        <figure className="pace-chart">
            <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Length and pace of each answer">
                <rect className="good-pace" x={30} y={paceY(160)} width={width - 40} height={paceY(130) - paceY(160)} />
                <line className="long-line" x1={30} x2={width - 10} y1={y(150)} y2={y(150)} />
                {answers.map((a, i) => (
                    <g key={i}>
                        <rect
                            className={`len ${a.seconds > 150 ? "long" : a.seconds < 15 ? "short" : ""}`}
                            x={34 + i * bar}
                            y={y(a.seconds)}
                            width={Math.max(4, bar - 8)}
                            height={height - 24 - y(a.seconds)}
                        >
                            <title>{`Answer ${i + 1}: ${a.seconds} s${a.words_per_minute ? `, ${a.words_per_minute} words a minute` : ""}, ${a.fillers} filler words`}</title>
                        </rect>
                        {a.words_per_minute && <circle className="pace-dot" cx={34 + i * bar + Math.max(4, bar - 8) / 2} cy={paceY(a.words_per_minute)} r={4} />}
                        <text x={34 + i * bar + Math.max(4, bar - 8) / 2} y={height - 8} textAnchor="middle">
                            {a.question_number > 0 ? `Q${a.question_number}` : "Intro"}
                        </text>
                    </g>
                ))}
            </svg>
            <figcaption>
                Bars show how long each answer ran (the line is two and a half minutes). Dots show your pace; the band is 130 to 160 words a
                minute, easy to follow.
            </figcaption>
        </figure>
    )
}

/** Lines worth adding to a resume for what the job asks and the resume does not show. Only true ones. */
function resumeLines(gaps: Gap[]): string[] {
    return gaps
        .filter((g) => !g.shown)
        .slice(0, 5)
        .map((g) => {
            const words = g.missing_words.length ? g.missing_words.slice(0, 3).join(", ") : g.requirement.toLowerCase()
            return `Used ${words} to [what you built or fixed], [the result, with a number].`
        })
}

/** The feedback as plain text, to print or keep beside you before a real interview. */
function summaryText(interview: InterviewDetail, report: Report, interviewer: string): string {
    const weakest = [...report.questions].filter((q) => !q.skipped).sort((a, b) => a.score - b.score).slice(0, 3)
    const lines = [
        `${interview.role} interview with ${interviewer}, ${new Date(interview.created_at).toLocaleDateString()}`,
        `${TYPE_LABELS[interview.type]} · ${interview.duration} minutes · score ${report.overall_score}/100 (${VERDICT[report.verdict]})`,
        "",
        report.summary,
        "",
        "What went well",
        ...report.strengths.map((s) => `- ${s}`),
        "",
        "Work on",
        ...report.improvements.map((s) => `- ${s}`),
        "",
        "Questions to practise",
        ...weakest.map((q) => `- ${q.question} (${q.score}/10). ${q.missed.length ? `Cover: ${q.missed.join("; ")}.` : ""}`),
    ]
    if (report.study_topics.length) lines.push("", `Revise: ${report.study_topics.join(", ")}`)
    if (report.delivery?.tips.length) lines.push("", "How you sounded", ...report.delivery.tips.map((t) => `- ${t}`))
    return lines.join("\n") + "\n"
}

function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
    const link = document.createElement("a")
    link.href = url
    link.download = name
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** "This score seems unfair": noted, and it can join the scoring accuracy test. */
function FlagScore({ interviewId, question, flagged, onFlagged }: { interviewId: string; question: QuestionReport; flagged: boolean; onFlagged: () => void }) {
    const [open, setOpen] = React.useState(false)
    const [note, setNote] = React.useState("")
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    if (flagged) return <p className="flagged print-hide">You marked this score as unfair. It helps check how well the scoring works.</p>
    if (!open)
        return (
            <button type="button" className="textlink flag-link print-hide" onClick={() => setOpen(true)}>
                This score seems unfair
            </button>
        )
    return (
        <form
            className="flag-form print-hide"
            onSubmit={async (event) => {
                event.preventDefault()
                setBusy(true)
                setError(null)
                try {
                    await flagScore(interviewId, question.number, note)
                    onFlagged()
                } catch (reason) {
                    setError(errorMessage(reason))
                    setBusy(false)
                }
            }}
        >
            <label htmlFor={`flag-${question.number}`}>What should the score have been, and why? (optional)</label>
            <input id={`flag-${question.number}`} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="row-links">
                <button type="submit" className="textlink" disabled={busy}>
                    {busy ? "Saving…" : "Mark as unfair"}
                </button>
                <button type="button" className="textlink" onClick={() => setOpen(false)}>
                    Cancel
                </button>
            </div>
            {error && <p className="flag-error">{error}</p>}
        </form>
    )
}

function Player({ recording }: { recording: Recording }) {
    const url = React.useMemo(() => URL.createObjectURL(recording.blob), [recording])
    React.useEffect(() => () => URL.revokeObjectURL(url), [url])
    return <audio className="replay" controls preload="metadata" src={url} />
}

export default function ReportPage() {
    const { id = "" } = useParams()
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const [interview, setInterview] = React.useState<InterviewDetail | null>(null)
    const [report, setReport] = React.useState<Report | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [writing, setWriting] = React.useState(false)
    const [recordings, setRecordings] = React.useState<Recording[]>([])
    const [attempt, setAttempt] = React.useState(0)
    const [again, setAgain] = React.useState(false)
    useStageEffect((w) => w.overview({ shift: 0, tags: false }), [])

    React.useEffect(() => {
        if (!ready) return
        let cancelled = false
        setError(null)
        getInterview(id)
            .then(async (fresh) => {
                if (cancelled) return
                setInterview(fresh)
                if (fresh.status !== "completed") return
                setWriting(true)
                const written = await getReport(id)
                if (!cancelled) setReport(written)
            })
            .catch((reason) => {
                if (isSignedOut(reason)) navigate("/login")
                if (!cancelled) setError(errorMessage(reason))
            })
            .finally(() => !cancelled && setWriting(false))
        listRecordings(id)
            .then((found) => !cancelled && setRecordings(found))
            .catch(() => {})
        return () => {
            cancelled = true
        }
    }, [ready, id, navigate, attempt])

    if (!ready || (!interview && !error)) return <Loading problem={problem} />

    const interviewer = avatarById(interview?.interviewer)
    const byQuestion = (index: number) => recordings.filter((r) => r.questionIndex === index)
    const answers = (index: number) =>
        (interview?.messages ?? []).filter((m) => m.sender === "candidate" && m.question_index === index)
    // The weakest answer that has a stronger version to set beside it.
    const weakest = report
        ? [...report.questions]
              .filter((q) => !q.skipped && q.better_answer && q.score < 8 && answers(q.number - 1).length > 0)
              .sort((a, b) => a.score - b.score)[0]
        : undefined

    return (
        <div className="floating">
            <Masthead signedIn />
            <div className="veil" aria-hidden="true" />
            <main id="main" className="wrap report">
                <p className="crumbs">
                    <Link to="/history">Your interviews</Link> / {interview?.role ?? "Interview"}
                </p>
                {error && (
                    <Notice kind="error">
                        {error}{" "}
                        <button type="button" className="textlink" onClick={() => setAttempt(attempt + 1)}>
                            Try again
                        </button>
                    </Notice>
                )}
                {interview && interview.status !== "completed" && (
                    <div className="report-panel">
                        <h1>This interview isn't finished yet</h1>
                        <p>The feedback is written once the interview ends.</p>
                        <Link to={`/interview/${id}`} className="button solid">
                            Go back to it
                        </Link>
                    </div>
                )}
                {writing && !report && (
                    <div className="report-panel writing" role="status">
                        <span className="orbit" aria-hidden="true" />
                        <div>
                            <h1>{interviewer.name} is writing your feedback</h1>
                            <p>Going through every answer against what a strong one covers. This takes up to a minute.</p>
                        </div>
                    </div>
                )}

                {report && interview && (
                    <>
                        <section className="report-panel report-top">
                            <ScoreRing score={report.overall_score} />
                            <div>
                                <p className={`verdict ${report.verdict}`}>{VERDICT[report.verdict]}</p>
                                <h1>
                                    {interview.role}, with {interviewer.name}
                                </h1>
                                <p className="summary-text">{report.summary}</p>
                                {report.decision && (
                                    <p className={`decision ${report.decision}`}>
                                        The hiring team's decision: {report.decision === "hire" ? "Hire" : "No hire, this time"}
                                    </p>
                                )}
                                <div className="row-links print-hide">
                                    <button type="button" className="textlink" onClick={() => window.print()}>
                                        Save this feedback as a PDF
                                    </button>
                                    <button
                                        type="button"
                                        className="textlink"
                                        onClick={() =>
                                            download(
                                                `evalent-summary-${interview.created_at.slice(0, 10)}.txt`,
                                                summaryText(interview, report, interviewer.name),
                                            )
                                        }
                                    >
                                        Download a one-page summary
                                    </button>
                                    <Link to={`/interview/${id}/replay`} className="textlink">
                                        Watch it back
                                    </Link>
                                </div>
                                <p className="cost-line">
                                    {report.cost_usd === null
                                        ? "Demo mode: no model calls were made, so this interview cost nothing."
                                        : `This interview cost about $${report.cost_usd.toFixed(report.cost_usd < 0.1 ? 3 : 2)} in ${report.model_calls} model calls.`}
                                </p>
                            </div>
                        </section>

                        <section className="report-grid">
                            <div className="report-panel">
                                <h2>What went well</h2>
                                <ul>
                                    {report.strengths.map((item) => (
                                        <li key={item}>{item}</li>
                                    ))}
                                </ul>
                            </div>
                            <div className="report-panel">
                                <h2>Work on</h2>
                                <ul>
                                    {report.improvements.map((item) => (
                                        <li key={item}>{item}</li>
                                    ))}
                                </ul>
                            </div>
                            {report.study_topics.length > 0 && (
                                <div className="report-panel">
                                    <h2>Revise</h2>
                                    <ul className="topics">
                                        {report.study_topics.map((item) => (
                                            <li key={item}>{item}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </section>

                        {report.delivery && (
                            <section className="delivery">
                                <h2 className="section-title">How you sounded</h2>
                                <dl className="delivery-stats">
                                    <div>
                                        <dt>Pace</dt>
                                        <dd>{report.delivery.words_per_minute ? `${report.delivery.words_per_minute} words a minute` : "Too little to tell"}</dd>
                                    </div>
                                    <div>
                                        <dt>Filler words</dt>
                                        <dd>
                                            {report.delivery.fillers_per_minute} a minute
                                            {report.delivery.top_fillers.length > 0 &&
                                                ` (mostly ${report.delivery.top_fillers
                                                    .slice(0, 2)
                                                    .map(([w]) => `"${w}"`)
                                                    .join(", ")})`}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>Speaking time</dt>
                                        <dd>
                                            {Math.round(report.delivery.speaking_seconds / 60)} min over {report.delivery.answers} answers
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>Longest pause</dt>
                                        <dd>{report.delivery.longest_pause} s</dd>
                                    </div>
                                </dl>
                                {report.delivery.tips.length > 0 ? (
                                    <ul className="delivery-tips">
                                        {report.delivery.tips.map((tip) => (
                                            <li key={tip}>{tip}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="delivery-tips">Clear pace, few fillers, answers of a good length. Keep it like that.</p>
                                )}
                                {report.delivery.per_answer && <PaceChart answers={report.delivery.per_answer} />}
                                {(report.delivery.moments?.length ?? 0) > 0 && (
                                    <div className="moments">
                                        <h3>Moments to hear again</h3>
                                        <ol>
                                            {report.delivery.moments!.map((m) => (
                                                <li key={m.answer}>
                                                    <a href={m.question_number > 0 ? `#q-${m.question_number}` : "#q-intro"}>
                                                        {m.question_number > 0 ? `Question ${m.question_number}` : "Your introduction"}
                                                    </a>
                                                    <span>{m.notes.join(". ")}.</span>
                                                    <small>"{m.excerpt}…"</small>
                                                </li>
                                            ))}
                                        </ol>
                                    </div>
                                )}
                            </section>
                        )}

                        {weakest && (
                            <section className="rewrite">
                                <h2 className="section-title">Your weakest answer, made stronger</h2>
                                <p className="hint">
                                    Question {weakest.number}: {weakest.question} ({weakest.score}/10)
                                </p>
                                <div className="rewrite-pair">
                                    <div>
                                        <h3>What you said</h3>
                                        <p>{answers(weakest.number - 1).map((m) => m.content).join(" ")}</p>
                                    </div>
                                    <div>
                                        <h3>A stronger version</h3>
                                        <p>{weakest.better_answer}</p>
                                        {weakest.missed.length > 0 && !weakest.better_answer.toLowerCase().includes(weakest.missed[0].toLowerCase()) && (
                                            <small>It covers what yours left out: {weakest.missed.join("; ").toLowerCase()}.</small>
                                        )}
                                    </div>
                                </div>
                            </section>
                        )}

                        {report.gaps && report.gaps.length > 0 && (
                            <section className="report-gaps">
                                <h2 className="section-title">Your resume against the job</h2>
                                <GapList gaps={report.gaps} />
                                {resumeLines(report.gaps).length > 0 && (
                                    <div className="resume-lines">
                                        <h3>Lines you could add, if they are true</h3>
                                        <ul>
                                            {resumeLines(report.gaps).map((line) => (
                                                <li key={line}>{line}</li>
                                            ))}
                                        </ul>
                                        <p className="hint">Fill in the brackets with what you really did. Leave out anything you have not done.</p>
                                    </div>
                                )}
                            </section>
                        )}

                        <h2 className="section-title">Question by question</h2>
                        {byQuestion(-1).length > 0 && (
                            <div className="q-report intro" id="q-intro">
                                <h3>Your introduction</h3>
                                {byQuestion(-1).map((r) => (
                                    <Player key={r.key} recording={r} />
                                ))}
                            </div>
                        )}
                        {report.questions.map((q) => (
                            <article key={q.number} className="q-report" id={`q-${q.number}`}>
                                <header>
                                    <span className="q-number">{q.number}</span>
                                    <h3>{q.question}</h3>
                                    <span className={`q-score ${q.skipped ? "skipped" : ""}`}>
                                        {q.skipped ? "Skipped" : `${q.score}/10`}
                                    </span>
                                </header>
                                <div className="q-bar" aria-hidden="true">
                                    <i style={{ transform: `scaleX(${q.score / 10})` }} />
                                </div>
                                {answers(q.number - 1)
                                    .filter((m) => !m.content.startsWith("(skipped"))
                                    .map((m) => (
                                        <blockquote key={m.id}>{m.content}</blockquote>
                                    ))}
                                {byQuestion(q.number - 1).map((r) => (
                                    <Player key={r.key} recording={r} />
                                ))}
                                {(q.hints > 0 || q.thinking_seconds > 0) && (
                                    <p className="q-aids">
                                        {q.hints > 0 && `You used ${q.hints === 1 ? "a hint" : `${q.hints} hints`}. `}
                                        {q.thinking_seconds > 0 && `You took ${q.thinking_seconds} seconds to think first.`}
                                    </p>
                                )}
                                {q.comment && <p className="q-comment">{q.comment}</p>}
                                <div className="q-points">
                                    {q.covered.length > 0 && (
                                        <div>
                                            <h4>Covered</h4>
                                            <ul>
                                                {q.covered.map((point) => (
                                                    <li key={point}>{point}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                    {q.missed.length > 0 && (
                                        <div>
                                            <h4>Missed</h4>
                                            <ul className="missed">
                                                {q.missed.map((point) => (
                                                    <li key={point}>{point}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </div>
                                {q.better_answer && (
                                    <details>
                                        <summary>How a strong answer could go</summary>
                                        <p>{q.better_answer}</p>
                                        <HearIt text={q.better_answer} avatar={interviewer} />
                                    </details>
                                )}
                                {!q.skipped && (
                                    <FlagScore
                                        interviewId={id}
                                        question={q}
                                        flagged={report.flagged.includes(q.number)}
                                        onFlagged={() => setReport({ ...report, flagged: [...report.flagged, q.number] })}
                                    />
                                )}
                                {q.slug && !q.slug.startsWith("custom-") && (
                                    <Link className="textlink print-hide" to={`/practice?compare=${encodeURIComponent(q.slug)}`}>
                                        Compare all your answers to this question
                                    </Link>
                                )}
                            </article>
                        ))}

                        <div className="last-call print-hide">
                            <p>Again, with {interviewer.name}? They'll remember this one.</p>
                            <div className="row-links">
                                <Link to={`/setup?with=${interviewer.id}`} className="button solid">
                                    Another interview
                                </Link>
                                <button
                                    type="button"
                                    className="textlink"
                                    disabled={again}
                                    onClick={async () => {
                                        setAgain(true)
                                        try {
                                            const next = await retryWeak(id)
                                            navigate(`/interview/${next.id}`)
                                        } catch (reason) {
                                            setError(errorMessage(reason))
                                            setAgain(false)
                                        }
                                    }}
                                >
                                    {again ? "Setting it up…" : "Practise the weak ones again"}
                                </button>
                                {recordings.length > 0 && (
                                    <button
                                        type="button"
                                        className="textlink"
                                        onClick={() => deleteRecordings(id).then(() => setRecordings([]))}
                                    >
                                        Delete my recordings
                                    </button>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </main>
            <PageFoot />
        </div>
    )
}
