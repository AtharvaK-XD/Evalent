// /interview/:id: waiting room, the live call, and the closing transcript.
//
// Rules of the room: answers are spoken, each answer is sent once you stop talking, and the call
// runs full screen. Leaving full screen gives a warning; the fourth time ends the interview. If
// speech recognition is missing or fails, a box appears so the answer can be typed instead.
//
// Keys during the call (not while typing): M microphone, T type instead, H hint, K time to think,
// C captions, R transcript.

import * as React from "react"
import { measureDelivery } from "../call/delivery"
import { SketchPad } from "../call/SketchPad"
import { CodeRunner } from "../call/CodeRunner"
import { Link, useNavigate, useParams } from "react-router-dom"
import { AVATARS, avatarById, saveAvatar, savedAvatar, type Avatar } from "../call/avatars"
import { canListen, Listener } from "../call/listener"
import { AnswerRecorder, keepRecordings, saveRecording, setKeepRecordings } from "../call/recordings"
import { ACOUSTICS, RoomSound, saveSound, savedSound, type Acoustics, type SoundSettings } from "../call/roomSound"
import { AudioPresenter, BrowserPresenter, chooseVoice, type Presenter, type PresenterEvents, type PresenterKind } from "../call/presenters"
import {
    askHint,
    endInterview,
    getInterview,
    newMessageId,
    runTurn,
    setInterviewer,
    voiceConfig,
    type InterviewDetail,
    type Message,
    type Progress,
    type QuestionInfo,
    type TurnAction,
} from "../lib/api"
import { SentenceSplitter } from "../lib/sentences"
import { LIGHTING, saveLighting, savedLighting, useStage } from "../world/Stage"
import { OUTFITS, outfitColor, saveOutfit, savedOutfit, type OutfitKey } from "../world/outfits"
import { saveQuality, savedQuality, type QualityChoice } from "../world/quality"
import { savedArrival } from "../world/shots"
import {
    CameraIcon,
    CameraOffIcon,
    CaptionsIcon,
    errorMessage,
    isSignedOut,
    KeyboardIcon,
    Loading,
    MicIcon,
    Notice,
    TranscriptIcon,
    useRequireSignIn,
} from "../ui"

type Phase = "lobby" | "arriving" | "connecting" | "live" | "ended"
const MAX_ANSWER = 4000
/** How long a pause ends an answer. */
const SILENCE_MS = 2800
/** Leaving full screen this many times is allowed with a warning; once more ends the interview. */
const WARNINGS = 3
/** Thinking time a candidate can ask for before answering. */
const THINK_SECONDS = 30
/** After this long, the interviewer politely cuts in (rapid-fire interviews sooner). */
const CUT_IN_SECONDS: Record<string, number> = { pressure: 45, rapid: 60, strict: 120, friendly: 180, standard: 150 }
/** How much of the office you hear: crossing the floor, and at the interview table. */
const BUSY_FLOOR = 1
const BUSY_TABLE = 0.35
/** What the interviewer calls across the room in the lounge arrival. */
const CALL_OVER = "Hi there! I'm ready for you. Come on over whenever you like."

/** Keys that work during the call, unless you are typing somewhere. */
function typingInto(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null
    return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName))
}

function clock(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** Counts down locally from the last value the server sent. */
function useCountdown(seconds: number, running: boolean): number {
    const [left, setLeft] = React.useState(seconds)
    React.useEffect(() => {
        const endsAt = Date.now() + seconds * 1000
        const tick = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)))
        tick()
        if (!running) return
        const timer = window.setInterval(tick, 500)
        return () => window.clearInterval(timer)
    }, [seconds, running])
    return left
}

/** The candidate's own camera, shown only on this device. */
function useCamera() {
    const [stream, setStream] = React.useState<MediaStream | null>(null)
    const streamRef = React.useRef<MediaStream | null>(null)

    const turnOn = React.useCallback(async () => {
        if (streamRef.current) return
        try {
            const media = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false })
            streamRef.current = media
            setStream(media)
        } catch {
            // The camera is optional; the tile simply stays off.
        }
    }, [])

    const turnOff = React.useCallback(() => {
        streamRef.current?.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        setStream(null)
    }, [])

    React.useEffect(() => turnOff, [turnOff])
    return { stream, turnOn, turnOff }
}

/** Checks the microphone in the waiting room and shows a live level. */
function useMicCheck(active: boolean) {
    const [level, setLevel] = React.useState(0)
    const [state, setState] = React.useState<"checking" | "ok" | "blocked">("checking")
    React.useEffect(() => {
        if (!active) return
        let stream: MediaStream | null = null
        let context: AudioContext | null = null
        let timer = 0
        let stopped = false
        navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
            .then((media) => {
                if (stopped) return media.getTracks().forEach((t) => t.stop())
                stream = media
                context = new AudioContext()
                const analyser = context.createAnalyser()
                analyser.fftSize = 512
                context.createMediaStreamSource(media).connect(analyser)
                const samples = new Float32Array(analyser.fftSize)
                setState("ok")
                timer = window.setInterval(() => {
                    analyser.getFloatTimeDomainData(samples)
                    let sum = 0
                    for (const s of samples) sum += s * s
                    setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 6))
                }, 90)
            })
            .catch(() => setState("blocked"))
        return () => {
            stopped = true
            window.clearInterval(timer)
            stream?.getTracks().forEach((t) => t.stop())
            void context?.close()
        }
    }, [active])
    return { level, state }
}

function SelfVideo({ stream, className }: { stream: MediaStream | null; className: string }) {
    const ref = React.useRef<HTMLVideoElement>(null)
    React.useEffect(() => {
        if (ref.current) ref.current.srcObject = stream
    }, [stream])
    return (
        <div className={className}>
            {stream ? <video ref={ref} autoPlay playsInline muted aria-label="Your camera" /> : <div className="off">Camera off</div>}
            <span className="label">You</span>
        </div>
    )
}

/** The interviewers at the table: the lead first, then any panelists. */
function panelOf(interview: InterviewDetail | null): Avatar[] {
    if (!interview) return []
    return [interview.interviewer, ...(interview.panel ?? [])].map((id) => avatarById(id))
}

const fullscreenSupported = () => typeof document !== "undefined" && !!document.documentElement.requestFullscreen

export default function Interview() {
    const { id = "" } = useParams()
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const camera = useCamera()

    const [phase, setPhase] = React.useState<Phase>("lobby")
    const [interview, setInterview] = React.useState<InterviewDetail | null>(null)
    const [messages, setMessages] = React.useState<Message[]>([])
    const [loadError, setLoadError] = React.useState<string | null>(null)
    const [notice, setNotice] = React.useState<string | null>(null)
    const [serverSeconds, setServerSeconds] = React.useState(0)
    const [endReason, setEndReason] = React.useState<string | null>(null)

    const [avatar, setAvatar] = React.useState<Avatar>(savedAvatar)
    const [sound, setSound] = React.useState<SoundSettings>(savedSound)
    const [keep, setKeep] = React.useState(keepRecordings)
    const [kind, setKind] = React.useState<PresenterKind | null>(null)
    const [speaking, setSpeaking] = React.useState(false)
    const [caption, setCaption] = React.useState("")
    const [captionsOn, setCaptionsOn] = React.useState(true)
    const [lighting, setLighting] = React.useState(savedLighting)
    const [outfit, setOutfit] = React.useState<OutfitKey>(() => savedOutfit(savedAvatar().id))
    const [quality, setQuality] = React.useState<QualityChoice>(savedQuality)
    // Typing instead of speaking: chosen, or because speech recognition is missing or failed.
    const [typing, setTyping] = React.useState(false)
    const typingRef = React.useRef(false)
    typingRef.current = typing
    const [typed, setTyped] = React.useState("")
    const typedBox = React.useRef<HTMLTextAreaElement>(null)
    // A picture from the table, taken as the interview ends.
    const [keepsake, setKeepsake] = React.useState<string | null>(null)
    const [panelOpen, setPanelOpen] = React.useState(false)
    const { world, ready: floorReady } = useStage()
    // Who is talking now: the lead, or a panelist.
    const speakerRef = React.useRef<Avatar>(avatar)
    const timingRef = React.useRef({ seconds: 0, longestPause: 0 })
    // The code (coding round) or sketch (system design) the candidate is working on.
    const [work, setWork] = React.useState("")
    const workRef = React.useRef("")
    workRef.current = work
    // The question being asked now, hints, thinking time and cutting in on long answers.
    const [question, setQuestion] = React.useState<QuestionInfo | null>(null)
    const questionInfoRef = React.useRef<QuestionInfo | null>(null)
    questionInfoRef.current = question
    const [hint, setHint] = React.useState<string | null>(null)
    const [thinkingLeft, setThinkingLeft] = React.useState(0)
    const thinkingUntil = React.useRef(0)
    const thoughtFor = React.useRef(0)
    const cutIn = React.useRef(false)

    const [listening, setListening] = React.useState(false)
    const [heard, setHeard] = React.useState("")
    const [quietFor, setQuietFor] = React.useState(0)
    const [busy, setBusy] = React.useState(false)
    const [owed, setOwed] = React.useState(false)
    const [confirmEnd, setConfirmEnd] = React.useState(false)
    const [micBlocked, setMicBlocked] = React.useState(false)

    const warningsKey = `evalent-warnings-${id}`
    const [warnings, setWarnings] = React.useState(() => Number(sessionStorage.getItem(warningsKey) ?? 0))
    const [away, setAway] = React.useState(false)

    const presenter = React.useRef<Presenter | null>(null)
    const roomSound = React.useRef<RoomSound | null>(null)
    const recorder = React.useRef<AnswerRecorder | null>(null)
    const questionRef = React.useRef(-1)
    const listener = React.useRef<Listener | null>(null)
    const statusRef = React.useRef(interview?.status)
    const interviewRef = React.useRef(interview)
    interviewRef.current = interview
    const phaseRef = React.useRef(phase)
    const heardAt = React.useRef(0)
    const heardRef = React.useRef("")
    const sending = React.useRef(false)
    const enforcing = React.useRef(false)
    const captionTimer = React.useRef(0)
    statusRef.current = interview?.status
    questionRef.current = (interview?.question_number ?? 0) - 1
    phaseRef.current = phase

    const secondsLeft = useCountdown(serverSeconds, interview?.status === "in_progress" && phase === "live")
    const mic = useMicCheck(phase === "lobby" && !!interview && interview.status !== "completed")
    const speechOk = canListen()

    // Load the interview once signed in.
    React.useEffect(() => {
        if (!ready) return
        getInterview(id)
            .then((fresh) => {
                setInterview(fresh)
                setAvatar(avatarById(fresh.interviewer))
                setOutfit(savedOutfit(fresh.interviewer))
                setMessages(fresh.messages)
                setServerSeconds(fresh.remaining_seconds)
                setOwed(fresh.pending_reply)
                setQuestion(fresh.current_question)
                if (fresh.current_question?.editor && fresh.current_question.code) setWork(fresh.current_question.code)
                if (fresh.status === "completed") setPhase("ended")
            })
            .catch((reason) => {
                if (isSignedOut(reason)) navigate("/login")
                setLoadError(errorMessage(reason))
            })
    }, [ready, id, navigate])

    // The waiting room looks across the floor at your interviewer's table.
    React.useEffect(() => {
        if (phase === "lobby") world?.frame(avatar, 0.2)
    }, [phase, world, avatar])

    // What your interviewer is wearing.
    React.useEffect(() => {
        world?.setOutfit(avatar, outfitColor(outfit))
    }, [world, avatar, outfit])

    // The office is louder crossing the floor than at the table.
    React.useEffect(() => {
        roomSound.current?.setBusy(phase === "arriving" ? BUSY_FLOOR : BUSY_TABLE)
    }, [phase])

    // The interviewer reacts to the conversation: thinking (a look at their notes, then away) while
    // the reply is being written, and listening with small nods while you answer.
    React.useEffect(() => {
        if (phase === "live") world?.setThinking(avatar, busy && !speaking)
    }, [phase, world, avatar, busy, speaking])
    React.useEffect(() => {
        if (phase === "live") world?.setListening(avatar, listening && heard.trim().length > 0)
    }, [phase, world, avatar, listening, heard])

    // The camera preview starts in the waiting room.
    React.useEffect(() => {
        if (phase === "lobby" && interview && interview.status !== "completed") void camera.turnOn()
    }, [phase, interview, camera.turnOn])

    // Tear everything down when leaving the page.
    React.useEffect(
        () => () => {
            enforcing.current = false
            listener.current?.stop()
            void presenter.current?.stop()
            recorder.current?.close()
            void roomSound.current?.close()
            window.clearTimeout(captionTimer.current)
            if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
        },
        [],
    )

    const events: PresenterEvents = React.useMemo(
        () => ({
            speaking: (now) => {
                setSpeaking(now)
                world?.setSpeaking(speakerRef.current, now)
                window.clearTimeout(captionTimer.current)
                if (!now) captionTimer.current = window.setTimeout(() => setCaption(""), 2500)
            },
            caption: (text) => setCaption(text),
            sentence: (text, durationMs) => world?.face.speak(text, durationMs),
            boundary: (charIndex) => world?.face.sync(charIndex),
            problem: (message) => setNotice(message),
            ended: () => setNotice("The video connection closed. Your interview is saved; rejoin to continue."),
        }),
        [world, avatar],
    )

    function applyProgress(progress: Progress) {
        setServerSeconds(progress.remaining_seconds)
        setInterview((current) => current && { ...current, ...progress })
    }

    // Listening. Answers are spoken only; a pause of a few seconds sends them.

    function startListening() {
        if (statusRef.current !== "in_progress" || phaseRef.current !== "live") return
        if (!listener.current) {
            listener.current = new Listener({
                heard: (settled, tentative) => {
                    const text = [settled, tentative].filter(Boolean).join(" ")
                    heardRef.current = text
                    heardAt.current = performance.now()
                    setHeard(text)
                },
                problem: (message) => {
                    // Safe mode: the interview carries on with typed answers.
                    setNotice(`${message} You can type your answer below instead.`)
                    setListening(false)
                    setMicBlocked(true)
                    setTyping(true)
                },
            })
        }
        heardRef.current = ""
        heardAt.current = 0
        setHeard("")
        setMicBlocked(false)
        listener.current.start(true)
        setListening(listener.current.listening)
        if (listener.current.listening) recorder.current?.start()
    }

    function stopListening(): string {
        void recorder.current?.stop() // an answer that is not sent is not kept
        if (listener.current) timingRef.current = listener.current.timing()
        const text = listener.current?.stop() ?? ""
        setListening(false)
        setQuietFor(0)
        return text || heardRef.current
    }

    // The pause detector: once something was said, silence for SILENCE_MS sends it. During thinking
    // time it waits; and an answer that runs far too long gets a polite interruption.
    React.useEffect(() => {
        if (!listening) return
        const timer = window.setInterval(() => {
            const now = performance.now()
            if (thinkingUntil.current > now) {
                setThinkingLeft(Math.ceil((thinkingUntil.current - now) / 1000))
                if (!heardRef.current) return setQuietFor(0)
            } else if (thinkingUntil.current) {
                thinkingUntil.current = 0
                setThinkingLeft(0)
            }
            const info = questionInfoRef.current
            const limit = CUT_IN_SECONDS[interviewRef.current?.style ?? "standard"] ?? 150
            const spoken = listener.current?.timing().seconds ?? 0
            if (heardRef.current && !info?.editor && interviewRef.current?.type !== "system_design" && spoken > limit) {
                cutIn.current = true
                return finishAnswer()
            }
            if (!heardRef.current || !heardAt.current) return setQuietFor(0)
            const quiet = now - heardAt.current
            setQuietFor(Math.min(1, quiet / SILENCE_MS))
            if (quiet >= SILENCE_MS && thinkingUntil.current <= now) finishAnswer()
        }, 120)
        return () => window.clearInterval(timer)
        // finishAnswer reads refs; restarting the timer on every render is not needed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listening])

    function finishAnswer() {
        if (sending.current) return
        const question = questionRef.current
        const recording = recorder.current?.stop()
        void recording?.then((blob) => blob && saveRecording(id, question, blob)).catch(() => {})
        const spoken = stopListening()
        void sendAnswer(spoken)
    }

    // One interviewer turn: stream the reply, speak it sentence by sentence, then listen.

    async function turn(action: TurnAction): Promise<boolean> {
        const voice = presenter.current
        if (!voice) return false
        setBusy(true)
        setOwed(false)
        setNotice(null)
        let splitter = new SentenceSplitter()
        let ok = false
        try {
            await runTurn(id, action, {
                onProgress: applyProgress,
                onSpeaker: (speakerId) => {
                    const next = avatarById(speakerId)
                    if (next.id !== speakerRef.current.id) world?.setSpeaking(speakerRef.current, false)
                    speakerRef.current = next
                    const lineup = panelOf(interview)
                    const variant = lineup.filter((a) => a.voice === next.voice).findIndex((a) => a.id === next.id)
                    voice.setVoice(next.voice, Math.max(0, variant))
                },
                onQuestion: (info) => {
                    setQuestion(info)
                    setHint(null)
                    if (info.editor) setWork(info.code ?? "")
                },
                onToken: (text) => splitter.push(text).forEach((sentence) => voice.say(sentence)),
                onReset: () => {
                    voice.interrupt()
                    splitter = new SentenceSplitter()
                },
                onDone: ({ message_id, content }) => {
                    splitter.flush().forEach((sentence) => voice.say(sentence))
                    setMessages((current) => [
                        ...current.filter((m) => m.id !== message_id),
                        {
                            id: message_id,
                            sender: "interviewer",
                            content,
                            question_index: 0,
                            speaker: speakerRef.current.id,
                            created_at: new Date().toISOString(),
                        },
                    ])
                },
            })
            ok = true
        } catch (reason) {
            if (isSignedOut(reason)) navigate("/login")
            setNotice(errorMessage(reason))
        } finally {
            setBusy(false)
        }
        if (ok) void afterSpeaking()
        return ok
    }

    async function afterSpeaking() {
        await presenter.current?.idle()
        if (statusRef.current === "completed") {
            await closeCall(null)
        } else if (typingRef.current) {
            typedBox.current?.focus()
        } else if (!document.hidden) {
            startListening()
        }
    }

    /** Sends what was typed in the answer box. */
    function sendTyped() {
        const text = typed.trim()
        if (!text || sending.current) return
        setTyped("")
        void sendAnswer(text, true)
    }

    function switchToTyping(on: boolean) {
        setTyping(on)
        if (on) {
            const said = stopListening()
            if (said.trim()) setTyped((now) => (now ? `${now} ${said}` : said))
            window.setTimeout(() => typedBox.current?.focus(), 50)
        } else if (canAct) {
            startListening()
        }
    }

    /** After a failure, check what the server saved so nothing is lost or sent twice. */
    async function recover(unsent?: string) {
        try {
            const fresh = await getInterview(id)
            setInterview(fresh)
            setMessages(fresh.messages)
            setServerSeconds(fresh.remaining_seconds)
            setOwed(fresh.pending_reply)
            setQuestion(fresh.current_question)
            const last = fresh.messages[fresh.messages.length - 1]
            const saved = fresh.pending_reply && last?.content === unsent
            if (unsent && !saved) {
                setMessages(fresh.messages)
                setNotice("Your answer did not reach the interviewer. Please say it again.")
                startListening()
            }
        } catch {
            setOwed(true)
        }
    }

    async function sendAnswer(content: string, wasTyped = false) {
        const text = content.trim().slice(0, MAX_ANSWER)
        if (!text) {
            setNotice("Nothing was heard. Answer out loud when you are ready.")
            startListening()
            return
        }
        sending.current = true
        const clientId = newMessageId()
        setHeard("")
        setMessages((current) => [
            ...current,
            { id: clientId, sender: "candidate", content: text, question_index: 0, speaker: null, created_at: new Date().toISOString() },
        ])
        world?.acknowledge(speakerRef.current)
        // A typed answer has no pace or filler words to measure.
        const spoken = wasTyped
            ? { seconds: 0, words: 0, fillers: 0, filler_words: {}, longest_pause: 0 }
            : measureDelivery(text, timingRef.current.seconds, timingRef.current.longestPause)
        const delivery = { ...spoken, thinking: Math.round(thoughtFor.current), cut_in: cutIn.current }
        thoughtFor.current = 0
        cutIn.current = false
        thinkingUntil.current = 0
        setThinkingLeft(0)
        setHint(null)
        const code = workRef.current.trim() ? workRef.current : undefined
        const ok = await turn({ kind: "answer", content: text, client_message_id: clientId, delivery, code })
        sending.current = false
        if (!ok) await recover(text)
    }

    // Full screen. Leaving it pauses the call with a warning; one time too many ends it.

    async function enterFullscreen(): Promise<boolean> {
        if (!fullscreenSupported()) return false
        try {
            if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: "hide" })
            return true
        } catch {
            return false
        }
    }

    React.useEffect(() => {
        const onChange = () => {
            if (document.fullscreenElement || !enforcing.current) return
            if (phaseRef.current !== "live" || statusRef.current !== "in_progress") return
            const count = Number(sessionStorage.getItem(warningsKey) ?? 0) + 1
            sessionStorage.setItem(warningsKey, String(count))
            setWarnings(count)
            stopListening()
            presenter.current?.interrupt()
            if (count > WARNINGS) {
                enforcing.current = false
                void endNow(`The interview ended because you left full screen ${count} times.`)
            } else {
                setAway(true)
            }
        }
        document.addEventListener("fullscreenchange", onChange)
        return () => document.removeEventListener("fullscreenchange", onChange)
        // The handler reads refs and stable values only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [warningsKey])

    async function returnToFullscreen() {
        if (!(await enterFullscreen())) return
        setAway(false)
        // Repeat the question that was cut off, then listen again.
        const last = [...messages].reverse().find((m) => m.sender === "interviewer")
        if (last && presenter.current) {
            const splitter = new SentenceSplitter()
            splitter.push(last.content + " ").concat(splitter.flush()).forEach((s) => presenter.current!.say(s))
        }
        void afterSpeaking()
    }

    async function closeCall(reason: string | null) {
        enforcing.current = false
        stopListening()
        await presenter.current?.stop()
        recorder.current?.close()
        await roomSound.current?.close()
        roomSound.current = null
        camera.turnOff()
        if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
        setEndReason(reason)
        setAway(false)
        // A keepsake: the table as you leave it, before the camera pulls away.
        try {
            setKeepsake(world?.capture() ?? null)
        } catch {
            setKeepsake(null)
        }
        // A goodbye, and the camera pulls back from the table out into space.
        world?.farewell(speakerRef.current.id === avatar.id ? avatar : speakerRef.current)
        setPhase("ended")
    }

    async function endNow(reason: string | null) {
        presenter.current?.interrupt()
        try {
            applyProgress(await endInterview(id))
        } catch (error) {
            setNotice(errorMessage(error))
            return
        }
        await closeCall(reason)
    }

    // Joining the call. The stage (with its video element) renders first, then this connects.

    async function join() {
        saveAvatar(avatar)
        saveSound(sound)
        setKeepRecordings(keep)
        enforcing.current = await enterFullscreen()
        // Without speech recognition (or a microphone) the answers are typed, and there is nothing to record.
        const typeOnly = !speechOk || mic.state === "blocked"
        setTyping(typeOnly)
        // Sound has to start from the click.
        roomSound.current = new RoomSound(sound)
        roomSound.current.setBusy(BUSY_FLOOR)
        void roomSound.current.resume()
        if (keep && !typeOnly) {
            recorder.current = new AnswerRecorder()
            // A microphone that never answers must not keep you out of the room.
            const opened = await Promise.race([
                recorder.current.open().then(() => true, () => false),
                new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 5000)),
            ])
            if (!opened) recorder.current = null
        }
        setPhase("arriving")
    }

    function arrived() {
        setPhase((now) => (now === "arriving" ? "connecting" : now))
    }

    // The drone shot: from the floor's entrance, across the room, into the chair at the table.
    React.useEffect(() => {
        if (phase !== "arriving") return
        if (!world || !floorReady) return arrived()
        world.setHandlers({ onArrive: arrived })
        world.flyTo(avatar, { seat: true, fromEntrance: true })
        // Waiting in the lounge: the interviewer calls you over from their table.
        let timer = 0
        if (savedArrival() === "lounge" && "speechSynthesis" in window) {
            timer = window.setTimeout(() => {
                const line = new SpeechSynthesisUtterance(CALL_OVER)
                const voice = chooseVoice(avatar.voice)
                if (voice) line.voice = voice
                line.onstart = () => {
                    world.face.speak(CALL_OVER)
                    world.setSpeaking(avatar, true)
                }
                line.onend = line.onerror = () => world.setSpeaking(avatar, false)
                speechSynthesis.speak(line)
            }, 1600)
        }
        return () => {
            window.clearTimeout(timer)
            world.setHandlers({})
        }
    }, [phase, world, floorReady, avatar])

    // If the floor cannot load, do not keep the candidate waiting.
    // A panel joins your interviewer at the table before you arrive.
    React.useEffect(() => {
        if (!interview || phase === "lobby" || phase === "ended") return
        world?.seatPanel(avatar, panelOf(interview).slice(1))
        return () => world?.seatPanel(avatar, [])
    }, [phase === "lobby" || phase === "ended", world, avatar, interview?.id])

    // The glass screen behind the interviewer: where you are in the interview and the time left.
    React.useEffect(() => {
        if (phase !== "live" || !interview || interview.status !== "in_progress") return
        const number = interview.question_number
        const title =
            number === 0
                ? "Introductions"
                : question?.qtype === "curveball"
                  ? "A curveball"
                  : `${(question?.topic ?? "").replace(/^\w/, (c) => c.toUpperCase()) || "Question"}`
        world?.setScreen(avatar, {
            title,
            detail: number === 0 ? interview.role : `Question ${number} of ${interview.total_questions}`,
            time: clock(secondsLeft),
            low: secondsLeft <= 60,
        })
    }, [phase, world, avatar, interview?.status, interview?.question_number, question?.topic, question?.qtype, secondsLeft])
    React.useEffect(() => () => world?.setScreen(null, null), [world])

    // What you type or sketch shows on the interviewer's laptop, as if shared on screen.
    const editorMode: "code" | "sketch" | null =
        interview?.type === "system_design" ? "sketch" : interview?.type === "coding" || question?.editor ? "code" : null
    React.useEffect(() => {
        if (!editorMode) return
        const timer = window.setTimeout(() => world?.showWork(avatar, work, editorMode), 250)
        return () => window.clearTimeout(timer)
    }, [work, world, avatar, editorMode])

    React.useEffect(() => {
        if (phase !== "arriving") return
        const timer = window.setTimeout(arrived, 26000)
        return () => window.clearTimeout(timer)
    }, [phase])

    function chooseInterviewer(option: Avatar) {
        setAvatar(option)
        setOutfit(savedOutfit(option.id))
        if (interview?.status !== "created") return
        setInterviewer(id, option.id)
            .then((updated) => setInterview((current) => current && { ...current, ...updated }))
            .catch((reason) => setNotice(errorMessage(reason)))
    }

    React.useEffect(() => {
        if (phase !== "connecting" || !interview) return
        let cancelled = false
        ;(async () => {
            const config = await voiceConfig().catch(() => ({ avatar: false, speech: false, sample_rate: 16000 }))
            let chosen: Presenter | null = null
            if (!chosen && config.speech) {
                const audio = new AudioPresenter(events, avatar.voice, roomSound.current)
                try {
                    await audio.start()
                    chosen = audio
                } catch {
                    await audio.stop()
                }
            }
            if (!chosen) {
                chosen = new BrowserPresenter(events, avatar.voice)
                await chosen.start().catch(() => setNotice("This browser cannot speak. Captions show what the interviewer says."))
            }
            if (cancelled) {
                await chosen.stop()
                return
            }
            presenter.current = chosen
            world?.sit(avatar)
            if (interview.status === "created") world?.greet(avatar)
            world?.seatPanel(avatar, panelOf(interview).slice(1))
            setKind(chosen.kind)
            setPhase("live")
            phaseRef.current = "live"

            if (interview.status === "created") {
                if (!(await turn({ kind: "start" }))) await recover()
            } else if (interview.pending_reply) {
                if (!(await turn({ kind: "retry" }))) await recover()
            } else {
                // Rejoining: repeat the last thing the interviewer said.
                const last = [...messages].reverse().find((m) => m.sender === "interviewer")
                if (last) {
                    const splitter = new SentenceSplitter()
                    splitter.push(last.content + " ").concat(splitter.flush()).forEach((s) => chosen!.say(s))
                }
                void afterSpeaking()
            }
        })()
        return () => {
            cancelled = true
        }
        // Runs once per join; the values it reads are current at that moment.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase])

    // Controls

    function toggleMic() {
        if (listening) {
            // Muting mid-answer keeps what was said; unmuting carries on from there.
            listener.current?.stop()
            recorder.current?.pause()
            setListening(false)
            return
        }
        if (speaking) presenter.current?.interrupt()
        if (!busy) {
            heardAt.current = performance.now() // a fresh pause count after unmuting
            listener.current?.start(false)
            recorder.current?.resume()
            setListening(listener.current?.listening ?? false)
            if (!listener.current) startListening()
        }
    }

    // Keyboard shortcuts during the call.
    React.useEffect(() => {
        if (phase !== "live") return
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey || typingInto(event.target)) return
            const key = event.key.toLowerCase()
            const actions: Record<string, () => void> = {
                m: () => (micBlocked ? startListening() : toggleMic()),
                t: () => switchToTyping(!typingRef.current),
                h: () => question && question.index >= 0 && question.hints_left > 0 && canAct && void getHint(),
                k: () => listening && !heard && thinkingLeft === 0 && canAct && takeThinkingTime(),
                c: () => setCaptionsOn((on) => !on),
                r: () => setPanelOpen((open) => !open),
            }
            const action = actions[key]
            if (!action) return
            event.preventDefault()
            action()
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    })

    async function getHint() {
        try {
            const result = await askHint(id)
            setHint(result.hint)
            setQuestion((current) => current && { ...current, hints_left: result.hints_left })
        } catch (reason) {
            setNotice(errorMessage(reason))
        }
    }

    function takeThinkingTime() {
        // The answer waits: no pause sends it until the time is up or you start talking and stop.
        if (!listening) startListening()
        thinkingUntil.current = performance.now() + THINK_SECONDS * 1000
        thoughtFor.current += THINK_SECONDS
        setThinkingLeft(THINK_SECONDS)
    }

    async function skip() {
        stopListening()
        presenter.current?.interrupt()
        if (!(await turn({ kind: "skip", client_message_id: newMessageId() }))) await recover()
    }

    async function retry() {
        if (!(await turn({ kind: interview?.status === "created" ? "start" : "retry" }))) await recover()
    }

    async function leave() {
        if (!confirmEnd) {
            setConfirmEnd(true)
            window.setTimeout(() => setConfirmEnd(false), 4000)
            return
        }
        await endNow(null)
    }

    // Rendering. Everything floats over the room: the interviewer is the person at the table.

    if (!ready || (!interview && !loadError)) return <Loading problem={problem} />
    if (!interview) return <Loading problem={loadError} />

    if (phase === "ended") {
        return (
            <main className="floating room-page ended-page">
                <div className="veil" aria-hidden="true" />
                <div className="ended">
                    <p className="who-title">Interview complete</p>
                    <h1>
                        {interview.role}, with {avatar.name}
                    </h1>
                    <p>{endReason ?? `${avatar.name} has finished. Your feedback is being written now.`}</p>
                    {keepsake && (
                        <figure className="keepsake">
                            <img src={keepsake} alt={`You and ${avatar.name} at the table`} />
                            <figcaption>
                                <a className="textlink" href={keepsake} download={`evalent-${avatar.id}-${new Date().toISOString().slice(0, 10)}.png`}>
                                    Save this picture from the table
                                </a>
                            </figcaption>
                        </figure>
                    )}
                    <div className="row-actions">
                        <Link to={`/interview/${id}/report`} className="link-strong">
                            Read your feedback
                        </Link>
                        <Link to={`/interview/${id}/replay`} className="link-soft">
                            Watch it back
                        </Link>
                        <Link to="/history" className="link-soft">
                            Back to my interviews
                        </Link>
                        <Link to={`/setup?with=${avatar.id}`} className="link-soft">
                            Another interview
                        </Link>
                    </div>
                    <ol className="transcript" aria-label="Transcript">
                        {messages.map((m) => (
                            <li key={m.id} className={m.sender}>
                                <b>{m.sender === "candidate" ? "You" : avatarById(m.speaker ?? avatar.id).name}</b>
                                <p>{m.content}</p>
                            </li>
                        ))}
                    </ol>
                </div>
            </main>
        )
    }

    if (phase === "lobby") {
        const resuming = interview.status === "in_progress"
        const typeOnly = !speechOk || mic.state === "blocked"
        const canJoin = typeOnly || mic.state === "ok"
        return (
            <main className="floating room-page lobby-page">
                <div className="veil" aria-hidden="true" />
                <div className="lobby-words">
                    <p className="who-title">Waiting room</p>
                    <h1 className="float">{resuming ? `Back to ${avatar.name}` : `${avatar.name} is ready for you`}</h1>
                    <p className="sub float d1">
                        {interview.role} · {interview.duration} minutes · {interview.total_questions} questions
                    </p>
                    {interview.panel?.length > 0 && (
                        <p className="remembers">
                            {interview.panel.map((p) => avatarById(p).name).join(" and ")} will join {avatar.name} at the table as a panel.
                        </p>
                    )}
                    {interview.remembers_you && (
                        <p className="remembers">{avatar.name} has interviewed you before and will pick up from last time.</p>
                    )}

                    <fieldset className="pick" disabled={resuming}>
                        <legend>Your interviewer</legend>
                        {AVATARS.map((option) => (
                            <label key={option.id}>
                                <input
                                    type="radio"
                                    name="interviewer"
                                    checked={option.id === avatar.id}
                                    onChange={() => chooseInterviewer(option)}
                                />
                                <span>{option.name}</span>
                            </label>
                        ))}
                    </fieldset>
                    <p className="style-line">{avatar.style}</p>

                    <fieldset className="pick outfits">
                        <legend>{avatar.name}'s clothes</legend>
                        {OUTFITS.map(([key, label, color]) => (
                            <label key={key}>
                                <input
                                    type="radio"
                                    name="outfit"
                                    checked={outfit === key}
                                    onChange={() => {
                                        setOutfit(key)
                                        saveOutfit(avatar.id, key)
                                    }}
                                />
                                <span>
                                    {color && <i className="swatch" style={{ background: color }} aria-hidden="true" />}
                                    {label}
                                </span>
                            </label>
                        ))}
                    </fieldset>

                    <ul className="checks">
                        <li className={speechOk ? "ok" : "bad"}>
                            {speechOk
                                ? "This browser can hear your answers."
                                : "This browser cannot turn speech into text, so you will type your answers. Chrome or Edge can listen."}
                        </li>
                        <li className={mic.state === "ok" ? "ok" : mic.state === "blocked" ? "bad" : ""}>
                            {mic.state === "ok"
                                ? "Microphone working. Say something to test it."
                                : mic.state === "blocked"
                                  ? "Microphone blocked, so you will type your answers. To speak, allow it in the address bar and reload."
                                  : "Checking your microphone…"}
                            {mic.state === "ok" && (
                                <span className="meter" aria-hidden="true">
                                    <i style={{ transform: `scaleX(${mic.level})` }} />
                                </span>
                            )}
                        </li>
                        <li className={camera.stream ? "ok" : ""}>
                            {camera.stream ? "Camera on. It stays on this device." : "Camera off. It is optional."}{" "}
                            <button type="button" className="textlink" onClick={() => (camera.stream ? camera.turnOff() : camera.turnOn())}>
                                {camera.stream ? "Turn off" : "Turn on"}
                            </button>
                        </li>
                    </ul>

                    <fieldset className="sound">
                        <legend>Room sound</legend>
                        <div className="sound-row">
                            {(Object.keys(ACOUSTICS) as Acoustics[]).map((key) => (
                                <label key={key}>
                                    <input
                                        type="radio"
                                        name="acoustics"
                                        checked={sound.acoustics === key}
                                        onChange={() => setSound({ ...sound, acoustics: key })}
                                    />
                                    {ACOUSTICS[key].label}
                                </label>
                            ))}
                        </div>
                        <div className="sound-row" role="radiogroup" aria-label="Light in the room">
                            {LIGHTING.map(([key, label]) => (
                                <label key={key}>
                                    <input
                                        type="radio"
                                        name="lighting"
                                        checked={lighting === key}
                                        onChange={() => {
                                            setLighting(key)
                                            saveLighting(key)
                                            world?.setLighting(key)
                                        }}
                                    />
                                    {label}
                                </label>
                            ))}
                        </div>
                        <div className="sound-row" role="radiogroup" aria-label="Picture">
                            {(
                                [
                                    ["auto", "Smooth: adjusts to this computer"],
                                    ["sharpest", "Sharpest: full resolution, may be slower"],
                                ] as const
                            ).map(([key, label]) => (
                                <label key={key}>
                                    <input
                                        type="radio"
                                        name="quality"
                                        checked={quality === key || (key === "auto" && quality !== "sharpest")}
                                        onChange={() => {
                                            setQuality(key)
                                            saveQuality(key)
                                            world?.setQuality(key)
                                        }}
                                    />
                                    {label}
                                </label>
                            ))}
                        </div>
                        <label className="check">
                            <input type="checkbox" checked={sound.ambience} onChange={(e) => setSound({ ...sound, ambience: e.target.checked })} />
                            Quiet office sounds in the background
                        </label>
                        <label className="check">
                            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                            Keep recordings of my answers in this browser, to play back with the feedback
                        </label>
                    </fieldset>

                    <p className="rules-line">
                        {typeOnly
                            ? "You will type each answer and press Send. "
                            : "You answer out loud. Stop talking for about three seconds and your answer is sent. If listening fails, a box appears so you can type instead. "}
                        The call runs full screen: leaving it gives a warning, and after {WARNINGS} warnings the next exit ends the interview.
                        During the call, M mutes, T switches to typing, H asks for a hint and K takes time to think.
                        {warnings > 0 && ` You have used ${warnings} of ${WARNINGS}.`}
                    </p>

                    <div className="row-actions">
                        <button type="button" className="link-strong" disabled={!canJoin} onClick={join}>
                            {resuming ? `Sit back down with ${avatar.name}` : `Sit down with ${avatar.name}`}
                        </button>
                        <Link to="/history" className="link-soft">
                            Not now
                        </Link>
                    </div>
                </div>
                <SelfVideo stream={camera.stream} className="self-orb" />
            </main>
        )
    }

    if (phase === "arriving") {
        return (
            <main className="floating room-page">
                <p className="arrival-caption float">
                    {avatar.name} is waiting for you.{" "}
                    <button type="button" className="link-soft" onClick={arrived}>
                        Skip
                    </button>
                </p>
            </main>
        )
    }

    // The call: you are sitting across the table from your interviewer.
    const counter =
        interview.question_number === 0 ? "Introductions" : `Question ${interview.question_number} of ${interview.total_questions}`
    const canAct = !busy && !owed && interview.status === "in_progress" && phase === "live"
    const status = busy
        ? `${avatar.name} is thinking…`
        : speaking
          ? `${speakerRef.current.name} is speaking`
          : listening
            ? "Listening to you"
            : micBlocked
              ? "Microphone unavailable"
              : ""

    return (
        <main className="floating room-page call-room" aria-label="Interview" aria-keyshortcuts="M T H K C R">
            <header className="call-top">
                <div className="who">
                    <strong>
                        {interview.role}, with {avatar.name}
                    </strong>
                    <span>{counter}</span>
                </div>
                <div className="meta">
                    {warnings > 0 && (
                        <span className="warn-count">
                            Warnings {warnings}/{WARNINGS}
                        </span>
                    )}
                    <span className={`rec ${secondsLeft <= 60 ? "low" : ""}`} role="timer" aria-label="Time left">
                        {clock(secondsLeft)}
                    </span>
                </div>
            </header>

            {phase === "connecting" && <p className="connecting-line">{avatar.name} is settling in…</p>}

            {editorMode && phase === "live" && (
                <SketchPad
                    mode={editorMode}
                    value={work}
                    onChange={setWork}
                    title={question?.qtype === "debugging" ? "The code" : question?.qtype === "sql" ? "Your query" : undefined}
                    note={
                        question?.qtype === "debugging"
                            ? "Find what's wrong and talk it through. You can edit and run it."
                            : question?.qtype === "sql"
                              ? "Write one query under the table list and run it on the sample data."
                              : undefined
                    }
                >
                    {editorMode === "code" && <CodeRunner code={work} qtype={question?.qtype ?? "coding"} />}
                </SketchPad>
            )}

            {hint && (
                <p className="hint-line" role="status">
                    <b>Hint</b> {hint}
                </p>
            )}

            {thinkingLeft > 0 && (
                <p className="thinking-line" role="status">
                    Thinking time: {thinkingLeft}s. Start talking whenever you are ready.
                </p>
            )}

            <SelfVideo stream={camera.stream} className="self-orb in-call" />

            {captionsOn && (
                <div className="captions" aria-live="polite">
                    {listening && heard ? (
                        <p className="mine">{heard}</p>
                    ) : caption ? (
                        <p>{caption}</p>
                    ) : listening ? (
                        <p className="mine hint">
                            {interview.type === "reverse"
                                ? "Ask your question out loud when you are ready."
                                : interview.type === "group"
                                  ? "Give your view out loud when you are ready."
                                  : "Answer out loud when you are ready."}
                        </p>
                    ) : null}
                </div>
            )}

            {typing && phase === "live" && interview.status === "in_progress" && (
                <form
                    className="typed-answer"
                    onSubmit={(event) => {
                        event.preventDefault()
                        sendTyped()
                    }}
                >
                    <label htmlFor="typed">{interview.type === "reverse" ? "Your question" : "Your answer"}</label>
                    <textarea
                        id="typed"
                        ref={typedBox}
                        value={typed}
                        maxLength={MAX_ANSWER}
                        disabled={!canAct}
                        placeholder={canAct ? "Type here. Ctrl+Enter sends it." : `${avatar.name} is speaking…`}
                        onChange={(e) => setTyped(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault()
                                sendTyped()
                            }
                        }}
                    />
                    <div className="typed-actions">
                        {speechOk && (
                            <button type="button" className="link-soft" onClick={() => switchToTyping(false)}>
                                Speak instead
                            </button>
                        )}
                        <button type="submit" className="link-strong" disabled={!canAct || !typed.trim()}>
                            Send
                        </button>
                    </div>
                </form>
            )}

            {listening && heard && quietFor > 0.25 && (
                <div className="sending" aria-live="polite">
                    <span style={{ transform: `scaleX(${quietFor})` }} />
                    Sending your answer…
                </div>
            )}

            {notice && (
                <p className="call-notice" role="status">
                    {notice}{" "}
                    <button type="button" className="link-soft" onClick={() => setNotice(null)}>
                        Dismiss
                    </button>
                </p>
            )}

            {away && (
                <div className="away" role="alertdialog" aria-labelledby="away-title">
                    <p className="who-title warn">
                        Warning {warnings} of {WARNINGS}
                    </p>
                    <h2 id="away-title">You left full screen</h2>
                    <p>
                        The interview is paused. Return to full screen to carry on.{" "}
                        {warnings < WARNINGS
                            ? `After ${WARNINGS - warnings} more warning${WARNINGS - warnings === 1 ? "" : "s"}, leaving again ends the interview.`
                            : "Leaving again ends the interview."}
                    </p>
                    <button type="button" className="link-strong" onClick={returnToFullscreen}>
                        Return to full screen
                    </button>
                </div>
            )}

            {panelOpen && (
                <aside className="transcript-float" aria-label="Transcript">
                    <ol>
                        {messages.map((m) => (
                            <li key={m.id} className={m.sender}>
                                <b>{m.sender === "candidate" ? "You" : avatarById(m.speaker ?? avatar.id).name}</b>
                                {m.content}
                            </li>
                        ))}
                    </ol>
                </aside>
            )}

            <footer className="dock">
                <div className="left">{status}</div>
                <div className="center">
                    <button
                        type="button"
                        className={`glyph ${listening ? "on" : "off"}`}
                        aria-label={listening ? "Mute microphone" : "Unmute and answer"}
                        aria-keyshortcuts="M"
                        aria-pressed={listening}
                        disabled={interview.status !== "in_progress" || busy}
                        onClick={micBlocked ? startListening : toggleMic}
                    >
                        <MicIcon />
                    </button>
                    <button
                        type="button"
                        className={`glyph ${camera.stream ? "" : "off"}`}
                        aria-label={camera.stream ? "Turn camera off" : "Turn camera on"}
                        onClick={() => (camera.stream ? camera.turnOff() : camera.turnOn())}
                    >
                        {camera.stream ? <CameraIcon /> : <CameraOffIcon />}
                    </button>
                    <button
                        type="button"
                        className={`glyph ${captionsOn ? "on" : ""}`}
                        aria-label="Captions"
                        aria-keyshortcuts="C"
                        aria-pressed={captionsOn}
                        onClick={() => setCaptionsOn(!captionsOn)}
                    >
                        <CaptionsIcon />
                    </button>
                    <button
                        type="button"
                        className={`glyph ${panelOpen ? "on" : ""}`}
                        aria-label="Transcript"
                        aria-keyshortcuts="R"
                        aria-pressed={panelOpen}
                        onClick={() => setPanelOpen(!panelOpen)}
                    >
                        <TranscriptIcon />
                    </button>
                    <button
                        type="button"
                        className={`glyph ${typing ? "on" : ""}`}
                        aria-label={typing ? "Speak instead of typing" : "Type instead of speaking"}
                        aria-keyshortcuts="T"
                        aria-pressed={typing}
                        title="Type instead (T)"
                        onClick={() => switchToTyping(!typing)}
                    >
                        <KeyboardIcon />
                    </button>
                    <button type="button" className="link-soft leave" onClick={leave}>
                        {confirmEnd ? "End the interview?" : "End"}
                    </button>
                </div>
                <div className="right">
                    {owed || (interview.status === "created" && !busy && phase === "live") ? (
                        <button type="button" className="link-strong" disabled={busy} onClick={retry}>
                            Try again
                        </button>
                    ) : (
                        <>
                            {question && question.index >= 0 && (
                                <button
                                    type="button"
                                    className="link-soft"
                                    disabled={!canAct || question.hints_left <= 0}
                                    onClick={getHint}
                                    aria-keyshortcuts="H"
                                    title="Hints are noted in your feedback (H)"
                                >
                                    {question.hints_left > 0 ? `Hint (${question.hints_left})` : "No hints left"}
                                </button>
                            )}
                            {listening && !heard && thinkingLeft === 0 && (
                                <button type="button" className="link-soft" disabled={!canAct} onClick={takeThinkingTime} aria-keyshortcuts="K">
                                    Time to think
                                </button>
                            )}
                            <button type="button" className="link-soft" disabled={!canAct} onClick={skip}>
                                Skip question
                            </button>
                            {listening && heard && (
                                <button type="button" className="link-strong" disabled={!canAct} onClick={finishAnswer}>
                                    Done
                                </button>
                            )}
                        </>
                    )}
                </div>
            </footer>
        </main>
    )
}
