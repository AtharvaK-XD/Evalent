// /interview/:id/replay: watch an interview back from your chair at the table. The interviewer
// says their lines again, in their voice and with their lips moving; your answers play from the
// recordings kept in this browser, or show as captions when there are none. Moments flagged in the
// feedback can be jumped to.

import * as React from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { avatarById, type Avatar } from "../call/avatars"
import { BrowserPresenter, type Presenter } from "../call/presenters"
import { listRecordings, type Recording } from "../call/recordings"
import { getInterview, getReport, type InterviewDetail, type Message, type Moment } from "../lib/api"
import { SentenceSplitter } from "../lib/sentences"
import { errorMessage, isSignedOut, Loading, Notice, useRequireSignIn } from "../ui"
import { useStage } from "../world/Stage"

/** How long a typed or unrecorded answer stays on screen: about 2.6 words a second. */
const READ_WORDS_PER_SECOND = 2.6
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface Step {
    message: Message
    speaker: Avatar | null
    recording: Recording | null
}

/** Pairs each of your answers with its recording, in order, question by question. */
function stepsOf(interview: InterviewDetail, recordings: Recording[]): Step[] {
    const byQuestion = new Map<number, Recording[]>()
    for (const r of recordings) byQuestion.set(r.questionIndex, [...(byQuestion.get(r.questionIndex) ?? []), r])
    return interview.messages.map((message) => {
        if (message.sender === "interviewer") return { message, speaker: avatarById(message.speaker ?? interview.interviewer), recording: null }
        return { message, speaker: null, recording: byQuestion.get(message.question_index)?.shift() ?? null }
    })
}

export default function Replay() {
    const { id = "" } = useParams()
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const { world } = useStage()
    const [interview, setInterview] = React.useState<InterviewDetail | null>(null)
    const [steps, setSteps] = React.useState<Step[]>([])
    const [moments, setMoments] = React.useState<Moment[]>([])
    const [error, setError] = React.useState<string | null>(null)
    const [at, setAt] = React.useState(0)
    const [playing, setPlaying] = React.useState(false)
    const [caption, setCaption] = React.useState("")
    const presenter = React.useRef<Presenter | null>(null)
    const audio = React.useRef<HTMLAudioElement | null>(null)
    const run = React.useRef(0)
    const speakerRef = React.useRef<Avatar | null>(null)

    React.useEffect(() => {
        if (!ready) return
        let cancelled = false
        Promise.all([getInterview(id), listRecordings(id).catch(() => [] as Recording[])])
            .then(([fresh, recordings]) => {
                if (cancelled) return
                setInterview(fresh)
                setSteps(stepsOf(fresh, recordings))
                if (fresh.status === "completed") getReport(id).then((r) => !cancelled && setMoments(r.delivery?.moments ?? []), () => {})
            })
            .catch((reason) => {
                if (isSignedOut(reason)) navigate("/login")
                if (!cancelled) setError(errorMessage(reason))
            })
        return () => {
            cancelled = true
        }
    }, [ready, id, navigate])

    const lead = interview ? avatarById(interview.interviewer) : null

    // Back in the chair, with the panel if there was one.
    React.useEffect(() => {
        if (!world || !lead || !interview) return
        world.sit(lead)
        world.seatPanel(lead, (interview.panel ?? []).map((p) => avatarById(p)))
        return () => {
            world.seatPanel(lead, [])
            world.overview({ shift: 0, tags: false })
        }
    }, [world, lead?.id, interview?.id])

    function stopAll() {
        run.current++
        presenter.current?.interrupt()
        audio.current?.pause()
        if (speakerRef.current) world?.setSpeaking(speakerRef.current, false)
        if (lead) world?.setListening(lead, false)
    }

    React.useEffect(() => () => {
        stopAll()
        void presenter.current?.stop()
    }, [])

    async function voice(): Promise<Presenter> {
        if (!presenter.current) {
            const browser = new BrowserPresenter({
                speaking: (now) => speakerRef.current && world?.setSpeaking(speakerRef.current, now),
                caption: (text) => setCaption(text),
                sentence: (text, ms) => world?.face.speak(text, ms),
                boundary: (index) => world?.face.sync(index),
                problem: (message) => setError(message),
                ended: () => {},
            })
            await browser.start()
            presenter.current = browser
        }
        return presenter.current
    }

    /** Plays from step `from` to the end, or until stopped. */
    async function play(from: number) {
        stopAll()
        const mine = run.current
        setPlaying(true)
        try {
            const speaker = await voice()
            for (let i = from; i < steps.length && run.current === mine; i++) {
                setAt(i)
                const step = steps[i]
                if (step.speaker) {
                    speakerRef.current = step.speaker
                    speaker.setVoice(step.speaker.voice, 0)
                    const splitter = new SentenceSplitter()
                    splitter.push(step.message.content + " ").concat(splitter.flush()).forEach((s) => speaker.say(s))
                    await speaker.idle()
                } else {
                    setCaption(step.message.content)
                    if (lead) world?.setListening(lead, true)
                    if (step.recording) {
                        const url = URL.createObjectURL(step.recording.blob)
                        const player = new Audio(url)
                        audio.current = player
                        await new Promise<void>((resolve) => {
                            player.onended = player.onerror = player.onpause = () => resolve()
                            player.play().catch(() => resolve())
                        })
                        URL.revokeObjectURL(url)
                    } else {
                        const words = step.message.content.split(/\s+/).length
                        const until = performance.now() + Math.min(20000, (words / READ_WORDS_PER_SECOND) * 1000)
                        while (performance.now() < until && run.current === mine) await sleep(100)
                    }
                    if (lead) world?.setListening(lead, false)
                    if (lead && run.current === mine) world?.acknowledge(lead)
                }
                if (run.current === mine) await sleep(500)
            }
        } catch (reason) {
            setError(errorMessage(reason))
        } finally {
            if (run.current === mine) setPlaying(false)
        }
    }

    if (!ready || (!interview && !error)) return <Loading problem={problem} />
    if (!interview || !lead) return <Loading problem={error} />

    // A moment counts your answers from the first; find that answer among the steps.
    const answerStep = (answer: number) => {
        let count = 0
        return steps.findIndex((s) => !s.speaker && !s.message.content.startsWith("(skipped") && ++count === answer)
    }
    const current = steps[at]

    return (
        <main id="main" className="floating room-page replay-page" aria-label="Replay">
            <header className="call-top">
                <div className="who">
                    <strong>
                        {interview.role}, with {lead.name}
                    </strong>
                    <span>
                        Replay · {at + 1} of {steps.length}
                    </span>
                </div>
                <Link to={`/interview/${id}/report`} className="link-soft">
                    Back to the feedback
                </Link>
            </header>

            {error && <Notice kind="error">{error}</Notice>}

            <div className="captions" aria-live="polite">
                {current && (
                    <p className={current.speaker ? "" : "mine"}>
                        <b>{current.speaker ? current.speaker.name : "You"}</b> {playing ? caption || current.message.content : current.message.content}
                    </p>
                )}
            </div>

            <aside className="replay-steps" aria-label="Jump to">
                {moments.length > 0 && (
                    <>
                        <h2>Moments to hear again</h2>
                        <ol>
                            {moments.map((m) => {
                                const step = answerStep(m.answer)
                                return step < 0 ? null : (
                                    <li key={m.answer}>
                                        <button type="button" className="textlink" onClick={() => void play(Math.max(0, step - 1))}>
                                            {m.question_number > 0 ? `Question ${m.question_number}` : "Your introduction"}
                                        </button>
                                        <small>{m.notes.join(". ")}.</small>
                                    </li>
                                )
                            })}
                        </ol>
                    </>
                )}
                <h2>Every turn</h2>
                <ol className="all-steps">
                    {steps.map((s, i) => (
                        <li key={s.message.id} className={i === at ? "now" : ""}>
                            <button type="button" className="textlink" onClick={() => void play(i)}>
                                {s.speaker ? s.speaker.name : "You"}
                                {!s.speaker && s.recording ? " (recording)" : ""}: {s.message.content.split(/\s+/).slice(0, 9).join(" ")}…
                            </button>
                        </li>
                    ))}
                </ol>
            </aside>

            <footer className="dock">
                <div className="left">{playing ? (current?.speaker ? `${current.speaker.name} is speaking` : "Your answer") : "Paused"}</div>
                <div className="center">
                    <button type="button" className="link-soft" disabled={at === 0} onClick={() => void play(Math.max(0, at - 1))}>
                        Back
                    </button>
                    {playing ? (
                        <button
                            type="button"
                            className="link-strong"
                            onClick={() => {
                                stopAll()
                                setPlaying(false)
                            }}
                        >
                            Pause
                        </button>
                    ) : (
                        <button type="button" className="link-strong" disabled={!steps.length} onClick={() => void play(at)}>
                            {at === 0 ? "Play" : "Play from here"}
                        </button>
                    )}
                    <button type="button" className="link-soft" disabled={at >= steps.length - 1} onClick={() => void play(at + 1)}>
                        Next
                    </button>
                </div>
                <div className="right">{steps.some((s) => s.recording) ? "" : "No recordings in this browser: your answers show as text."}</div>
            </footer>
        </main>
    )
}
