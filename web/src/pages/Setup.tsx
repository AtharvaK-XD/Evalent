import * as React from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { AVATARS, avatarById, saveAvatar, savedAvatar } from "../call/avatars"
import { ARRIVALS, saveArrival, savedArrival } from "../world/shots"
import { useStageEffect } from "../world/Stage"
import { createInterview, extractResume, type InterviewType, type Level } from "../lib/api"
import { errorMessage, isSignedOut, LEVEL_LABELS, Loading, Masthead, Notice, PageFoot, TYPE_LABELS, useRequireSignIn } from "../ui"

const ROLES = ["AI Engineer", "ML Engineer", "Frontend Developer", "Backend Developer", "Data Analyst", "Product Manager"]
const CUSTOM = "custom"
type Duration = 15 | 30 | 45

const TYPE_NOTES: Record<InterviewType, string> = {
    technical: "Knowledge and problem solving",
    behavioural: "Past situations and judgement",
    mixed: "A bit of both",
    system_design: "Designing a system out loud",
    coding: "Write code, explain it out loud",
}

const DURATION_NOTES: Record<Duration, string> = { 15: "5 questions", 30: "7 questions", 45: "10 questions" }

function Choices<T extends string | number>(props: {
    legend: string
    name: string
    options: readonly (readonly [T, string, string?])[]
    value: T
    onChange: (value: T) => void
}) {
    return (
        <fieldset className="field">
            <legend>{props.legend}</legend>
            <div className="choices" style={{ "--n": props.options.length } as React.CSSProperties}>
                {props.options.map(([value, label, note]) => (
                    <label key={value}>
                        <input type="radio" name={props.name} checked={props.value === value} onChange={() => props.onChange(value)} />
                        {label}
                        {note && <small>{note}</small>}
                    </label>
                ))}
            </div>
        </fieldset>
    )
}

export default function Setup() {
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const [params] = useSearchParams()
    const [interviewer, setInterviewer] = React.useState(() =>
        params.get("with") ? avatarById(params.get("with")) : savedAvatar(),
    )
    const [role, setRole] = React.useState(ROLES[0])
    // The camera crosses the floor to whoever you pick.
    useStageEffect((w) => w.frame(interviewer, window.innerWidth > 1100 ? 0.31 : 0.18), [interviewer.id])
    const [customRole, setCustomRole] = React.useState("")
    const [level, setLevel] = React.useState<Level>("junior")
    const [type, setType] = React.useState<InterviewType>("mixed")
    const [duration, setDuration] = React.useState<Duration>(30)
    const [jobDescription, setJobDescription] = React.useState("")
    const [arrival, setArrival] = React.useState(savedArrival)
    const [panel, setPanel] = React.useState<string[]>([])
    const [resume, setResume] = React.useState("")
    const [reading, setReading] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)

    if (!ready) return <Loading problem={problem} />

    const roleName = role === CUSTOM ? customRole.trim() : role

    async function submit(event: React.FormEvent) {
        event.preventDefault()
        setBusy(true)
        setError(null)
        try {
            const interview = await createInterview({
                role: roleName,
                level,
                type,
                duration,
                job_description: jobDescription.trim() || undefined,
                interviewer: interviewer.id,
                resume: resume.trim() || undefined,
                panel: panel.filter((p) => p !== interviewer.id),
            })
            saveAvatar(interviewer)
            navigate(`/interview/${interview.id}`)
        } catch (reason) {
            if (isSignedOut(reason)) navigate("/login")
            setError(errorMessage(reason))
            setBusy(false)
        }
    }

    return (
        <div className="floating setup-page">
            <Masthead signedIn />
            <div className="veil" aria-hidden="true" />
            <main className="wrap">
                <div className="page-title">
                    <div>
                        <h1>Set up an interview</h1>
                    </div>
                </div>
                <div className="booking">
                    <form id="booking" onSubmit={submit}>
                        <div className="field">
                            <label htmlFor="role">Role</label>
                            <select id="role" value={role} onChange={(e) => setRole(e.target.value)}>
                                {ROLES.map((name) => (
                                    <option key={name}>{name}</option>
                                ))}
                                <option value={CUSTOM}>Another role…</option>
                            </select>
                        </div>
                        {role === CUSTOM && (
                            <div className="field">
                                <label htmlFor="custom-role">Your role</label>
                                <input
                                    id="custom-role"
                                    type="text"
                                    required
                                    minLength={2}
                                    maxLength={80}
                                    placeholder="For example, Site Reliability Engineer"
                                    value={customRole}
                                    onChange={(e) => setCustomRole(e.target.value)}
                                />
                            </div>
                        )}
                        <Choices<string>
                            legend="Interviewer"
                            name="interviewer"
                            options={AVATARS.map((a) => [a.id, a.name, a.title] as const)}
                            value={interviewer.id}
                            onChange={(value) => setInterviewer(avatarById(value))}
                        />
                        <p className="hint style-note">{interviewer.style}</p>
                        <fieldset className="field">
                            <legend>Make it a panel (optional)</legend>
                            <div className="choices panel-choices">
                                {AVATARS.filter((a) => a.id !== interviewer.id).map((a) => (
                                    <label key={a.id}>
                                        <input
                                            type="checkbox"
                                            checked={panel.includes(a.id)}
                                            disabled={!panel.includes(a.id) && panel.filter((p) => p !== interviewer.id).length >= 2}
                                            onChange={(e) =>
                                                setPanel((now) => (e.target.checked ? [...now, a.id] : now.filter((p) => p !== a.id)))
                                            }
                                        />
                                        {a.name}
                                        <small>{a.title}</small>
                                    </label>
                                ))}
                            </div>
                            <p className="hint">Up to two more interviewers join {interviewer.name} at the table and take turns asking.</p>
                        </fieldset>
                        <Choices<Level>
                            legend="Level"
                            name="level"
                            options={Object.entries(LEVEL_LABELS) as [Level, string][]}
                            value={level}
                            onChange={setLevel}
                        />
                        <Choices<InterviewType>
                            legend="Interview type"
                            name="type"
                            options={(Object.keys(TYPE_LABELS) as InterviewType[]).map((key) => [key, TYPE_LABELS[key], TYPE_NOTES[key]] as const)}
                            value={type}
                            onChange={setType}
                        />
                        <Choices<Duration>
                            legend="Length"
                            name="duration"
                            options={([15, 30, 45] as const).map((m) => [m, `${m} minutes`, DURATION_NOTES[m]] as const)}
                            value={duration}
                            onChange={setDuration}
                        />
                        <Choices<(typeof ARRIVALS)[number]["kind"]>
                            legend="How you arrive"
                            name="arrival"
                            options={ARRIVALS.map((a) => [a.kind, a.label] as const)}
                            value={arrival}
                            onChange={(value) => {
                                setArrival(value)
                                saveArrival(value)
                            }}
                        />
                        <div className="field">
                            <label htmlFor="resume">Your resume (optional)</label>
                            <textarea
                                id="resume"
                                maxLength={12000}
                                placeholder="Paste it here, or load a file. Your interviewer will ask about your own projects."
                                value={resume}
                                onChange={(e) => setResume(e.target.value)}
                            />
                            <label className="textlink file-link">
                                {reading ? "Reading your file…" : "Load a PDF, .txt or .md file"}
                                <input
                                    type="file"
                                    accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                                    disabled={reading}
                                    onChange={async (e) => {
                                        const file = e.target.files?.[0]
                                        e.target.value = ""
                                        if (!file) return
                                        setReading(true)
                                        setError(null)
                                        try {
                                            setResume(await extractResume(file))
                                        } catch (reason) {
                                            setError(errorMessage(reason))
                                        } finally {
                                            setReading(false)
                                        }
                                    }}
                                />
                            </label>
                        </div>
                        <div className="field">
                            <label htmlFor="jd">Job description (optional)</label>
                            <textarea
                                id="jd"
                                maxLength={8000}
                                placeholder="Paste the advert. The interviewer reads it before you join."
                                value={jobDescription}
                                onChange={(e) => setJobDescription(e.target.value)}
                            />
                        </div>
                        {error && <Notice kind="error">{error}</Notice>}
                    </form>

                    <aside className="summary">
                        <div className="sheet">
                            <header>
                                <h2>Your interview</h2>
                            </header>
                            <dl>
                                <dt>With</dt>
                                <dd>
                                    {interviewer.name}, {interviewer.title.toLowerCase()}
                                </dd>
                                <dt>Role</dt>
                                <dd>{roleName || "—"}</dd>
                                <dt>Level</dt>
                                <dd>{LEVEL_LABELS[level]}</dd>
                                <dt>Type</dt>
                                <dd>{TYPE_LABELS[type]}</dd>
                                <dt>Length</dt>
                                <dd>
                                    {duration} minutes · {DURATION_NOTES[duration]}
                                </dd>
                                <dt>Panel</dt>
                                <dd>
                                    {panel.filter((p) => p !== interviewer.id).length
                                        ? panel
                                              .filter((p) => p !== interviewer.id)
                                              .map((p) => avatarById(p).name)
                                              .join(" and ")
                                        : "Just " + interviewer.name}
                                </dd>
                                <dt>Resume</dt>
                                <dd>{resume.trim() ? "Attached" : "None"}</dd>
                                <dt>Arrival</dt>
                                <dd>{ARRIVALS.find((a) => a.kind === arrival)?.label}</dd>
                                <dt>Brief</dt>
                                <dd>{jobDescription.trim() ? "Job description attached" : "None"}</dd>
                            </dl>
                        </div>
                        <button className="button solid" type="submit" form="booking" disabled={busy || !roleName}>
                            {busy ? "Preparing the room…" : "Go to the waiting room"} <span className="arrow">→</span>
                        </button>
                        <p className="hint">The clock starts when you join the call, not before.</p>
                    </aside>
                </div>
            </main>
            <PageFoot />
        </div>
    )
}
