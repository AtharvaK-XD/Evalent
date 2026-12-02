import * as React from "react"
import { Link, useNavigate } from "react-router-dom"
import { AVATARS, type Avatar } from "../call/avatars"
import { Masthead, PageFoot } from "../ui"
import { useStage, useStageEffect } from "../world/Stage"

const RULES: [string, string][] = [
    ["You speak, they listen", "There is no box to type in. Your microphone is the only way to answer."],
    ["Silence means you're done", "Stop talking for about three seconds and your answer goes in."],
    ["The call takes the whole screen", "Leave full screen and you get a warning. The fourth time, the interview ends."],
    ["The clock keeps running", "Fifteen, thirty or forty-five minutes. When it runs out, the interviewer closes."],
    ["Then you get the report", "A score for every answer, what you covered and missed, and how a strong answer goes."],
    ["They remember you", "Come back to the same interviewer and they pick up from last time, with new questions."],
]

const ASKED = [
    "You changed a prompt and the outputs look better to you. How do you prove it is actually better?",
    "How do you prefer to receive feedback on your work, and why does that way work for you?",
    "A page takes eight seconds to become usable on a phone. How do you investigate and fix it?",
    "What do you prefer: a detailed plan before you start, or starting quickly and adjusting as you go?",
    "Explain something you understand well to me as if I were twelve years old.",
]

export default function Landing() {
    const navigate = useNavigate()
    const { world, ready, failed } = useStage()
    const [chosen, setChosen] = React.useState<Avatar | null>(null)
    const [arrived, setArrived] = React.useState(false)
    const [walking, setWalking] = React.useState(false)
    const [near, setNear] = React.useState<Avatar | null>(null)

    const visit = React.useCallback(
        (avatar: Avatar) => {
            setChosen(avatar)
            setArrived(false)
            window.scrollTo({ top: 0, behavior: "smooth" })
            world?.flyTo(avatar, { seat: false })
        },
        [world],
    )

    useStageEffect(
        (w) => {
            w.setHandlers({
                onPick: visit,
                onArrive: () => setArrived(true),
                onWalkChange: (isWalking, isNear) => {
                    setWalking(isWalking)
                    setNear(isNear)
                },
            })
            w.overview({ shift: 0.14, tags: true })
            return () => w.setHandlers({})
        },
        [visit],
    )

    // Scrolling turns the camera slowly around the floor.
    React.useEffect(() => {
        if (!world) return
        const onScroll = () => world.setOrbit(window.scrollY / Math.max(1, document.body.scrollHeight - innerHeight))
        onScroll()
        window.addEventListener("scroll", onScroll, { passive: true })
        return () => window.removeEventListener("scroll", onScroll)
    }, [world])

    const leave = () => {
        setChosen(null)
        setArrived(false)
        world?.overview({ shift: 0.14, tags: true })
    }

    return (
        <div className={`floating landing ${chosen ? "focused" : ""} ${walking ? "walking" : ""}`}>
            <Masthead />
            <div className="veil" aria-hidden="true" />
            <main id="main">
                <section className="hero-space">
                    {!chosen && !walking && (
                        <div className="hero-words" data-keep-clear>
                            <h1 className="float">
                                Say it out loud <em>before it counts.</em>
                            </h1>
                            <p className="lede float d1">
                                This is the interview floor. Five interviewers are waiting at their tables; the
                                others are candidates between rounds. Pick someone to sit down with, or walk in and
                                look around.
                            </p>
                            <div className="actions float d2">
                                <button type="button" className="link-strong" disabled={!ready} onClick={() => world?.walk()}>
                                    Walk in
                                </button>
                                <Link to="/setup" className="link-soft">
                                    Set up an interview
                                </Link>
                            </div>
                            {!ready && !failed && <p className="quiet-note">The people are arriving…</p>}
                        </div>
                    )}

                    {!chosen && !walking && (
                        <nav className="cast" aria-label="Interviewers" data-keep-clear>
                            {AVATARS.map((avatar, i) => (
                                <button key={avatar.id} type="button" className={`float d${i % 4}`} onClick={() => visit(avatar)}>
                                    <strong>{avatar.name}</strong>
                                    <span>{avatar.title}</span>
                                </button>
                            ))}
                        </nav>
                    )}

                    {walking && (
                        <p className="walk-hint" role="status">
                            {near ? (
                                <>
                                    Press <kbd>E</kbd> to sit down with {near.name}
                                </>
                            ) : (
                                <>
                                    <kbd>W</kbd>
                                    <kbd>A</kbd>
                                    <kbd>S</kbd>
                                    <kbd>D</kbd> to walk · mouse to look · <kbd>Shift</kbd> to hurry · <kbd>Esc</kbd> to stop
                                </>
                            )}
                        </p>
                    )}
                    {walking && <span className="crosshair" aria-hidden="true" />}

                    {chosen && (
                        <div className={`meet ${arrived ? "in" : ""}`} aria-live="polite" data-keep-clear>
                            <p className="who-title">{chosen.title}</p>
                            <h2>{chosen.name}</h2>
                            <p>{chosen.style}</p>
                            <div className="actions">
                                <button type="button" className="link-strong" onClick={() => navigate(`/setup?with=${chosen.id}`)}>
                                    Interview with {chosen.name}
                                </button>
                                <button type="button" className="link-soft" onClick={leave}>
                                    Back to the floor
                                </button>
                            </div>
                        </div>
                    )}
                </section>

                {!chosen && !walking && (
                    <>
                        <section className="words" id="how" data-keep-clear>
                            <h2 className="float">How the call works</h2>
                            <dl className="rules">
                                {RULES.map(([rule, detail], i) => (
                                    <div key={rule} className={`float d${i % 4}`}>
                                        <dt>{rule}</dt>
                                        <dd>{detail}</dd>
                                    </div>
                                ))}
                            </dl>
                        </section>

                        <section className="words" data-keep-clear>
                            <h2 className="float">Things you might be asked</h2>
                            <p className="note float d1">
                                Most questions come from a bank written for your role and level. A few are about you: how
                                you like to work, learn and decide.
                            </p>
                            <ul className="asked">
                                {ASKED.map((question, i) => (
                                    <li key={question} className={`float d${i % 4}`}>
                                        {question}
                                    </li>
                                ))}
                            </ul>
                        </section>

                        <section className="words" data-keep-clear>
                            <h2 className="float">Your camera and your voice</h2>
                            <p className="note float d2">
                                Your camera shows you to yourself, the way a video call does. It is not recorded and
                                nothing from it leaves your computer. Your spoken answers are turned into text and kept
                                with your interview. If you choose to keep recordings of your answers, they stay in this
                                browser only.
                            </p>
                        </section>

                        <section className="words last" data-keep-clear>
                            <p className="float">Fifteen minutes is enough for a first go.</p>
                            <Link to="/setup" className="link-strong float d1">
                                Set up an interview
                            </Link>
                        </section>
                        <PageFoot />
                    </>
                )}
            </main>
        </div>
    )
}
