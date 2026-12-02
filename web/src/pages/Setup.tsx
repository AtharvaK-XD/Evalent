import * as React from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { AVATARS, avatarById, saveAvatar, savedAvatar } from "../call/avatars"
import { ARRIVALS, saveArrival, savedArrival } from "../world/shots"
import { useStageEffect } from "../world/Stage"
import { ACCENTS, saveAccent, savedAccent } from "../call/listener"
import {
    createInterview,
    extractResume,
    fetchProject,
    resumeGaps,
    savedRole,
    type Company,
    type Gap,
    type InterviewType,
    type Level,
    type Style,
} from "../lib/api"
import {
    COMPANY_LABELS,
    errorMessage,
    isSignedOut,
    LEVEL_LABELS,
    Loading,
    Masthead,
    Notice,
    PageFoot,
    STYLE_LABELS,
    TYPE_LABELS,
    useRequireSignIn,
} from "../ui"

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
const CUSTOM = "custom"
type Duration = 15 | 30 | 45

const TYPE_NOTES: Record<InterviewType, string> = {
    technical: "Knowledge and problem solving",
    behavioural: "Past situations and judgement",
    mixed: "A bit of both",
    system_design: "Designing a system out loud",
    coding: "Write code, explain it out loud",
    debugging: "Find and fix bugs in real code",
    sql: "Queries on a sample database",
    project: "Questions about your own project",
    hr: "Motivation, fit and salary",
    intro: "Practise your opening, three times",
    loop: "Screening, technical, design and HR",
    case: "Reason through a business problem",
    takehome: "Questions about work you submitted",
    reverse: "You ask, they answer",
    negotiation: "Rounds with a recruiter on an offer",
    group: "Discuss a topic with the panel",
}

const STYLE_NOTES: Record<Style, string> = {
    standard: "As the interviewer usually is",
    friendly: "Warm and encouraging",
    strict: "Cool, exact, presses on gaps",
    rapid: "Short questions, quick answers",
    pressure: "Sceptical, interrupts, more push-back",
}

const COMPANY_NOTES: Record<Company, string> = {
    any: "No particular kind",
    product: "Depth, ownership, user impact",
    service: "Fundamentals, clients, learning fast",
    startup: "Speed, range, ambiguity",
}

const DURATION_NOTES: Record<Duration, string> = { 15: "5 questions", 30: "7 questions", 45: "10 questions" }

function Choices<T extends string | number>(props: {
    legend: string
    name: string
    options: readonly (readonly [T, string, string?])[]
    value: T
    onChange: (value: T) => void
    columns?: number
}) {
    return (
        <fieldset className="field">
            <legend>{props.legend}</legend>
            <div className="choices" style={{ "--n": props.columns ?? props.options.length } as React.CSSProperties}>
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
    const [role, setRole] = React.useState(() => {
        const last = savedRole()
        return params.get("role") ?? (last && ROLES.includes(last) ? last : ROLES[0])
    })
    // The camera crosses the floor to whoever you pick.
    useStageEffect((w) => w.frame(interviewer, window.innerWidth > 1100 ? 0.31 : 0.18), [interviewer.id])
    const [customRole, setCustomRole] = React.useState("")
    const [level, setLevel] = React.useState<Level>("junior")
    const [type, setType] = React.useState<InterviewType>(() => {
        const asked = params.get("type")
        return asked && asked in TYPE_LABELS ? (asked as InterviewType) : "mixed"
    })
    const [style, setStyle] = React.useState<Style>("standard")
    const [company, setCompany] = React.useState<Company>("any")
    const [accent, setAccent] = React.useState(savedAccent)
    const [project, setProject] = React.useState("")
    const [projectLink, setProjectLink] = React.useState("")
    const [fetching, setFetching] = React.useState(false)
    const [ownQuestions, setOwnQuestions] = React.useState("")
    const [gaps, setGaps] = React.useState<Gap[] | null>(null)
    const [checking, setChecking] = React.useState(false)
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
    const custom = ownQuestions
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length >= 8)
        .slice(0, 10)
    const usesProject = type === "project" || type === "takehome"
    const needsProject = usesProject && !project.trim()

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
                style,
                company,
                project: usesProject ? project.trim() || undefined : undefined,
                custom_questions: custom.length ? custom : undefined,
            })
            saveAvatar(interviewer)
            localStorage.setItem("evalent.role", roleName)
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
            <main id="main" className="wrap">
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
                            columns={3}
                            options={(Object.keys(TYPE_LABELS) as InterviewType[]).map((key) => [key, TYPE_LABELS[key], TYPE_NOTES[key]] as const)}
                            value={type}
                            onChange={setType}
                        />
                        {type === "group" && (
                            <p className="hint">
                                Two more interviewers join {interviewer.name} at the table and argue the topics with you. Speak up, build on
                                what they say, and help the group reach a view.
                            </p>
                        )}
                        {type === "negotiation" && (
                            <p className="hint">
                                The interviewer plays a recruiter making you an offer. The figures are made up for practice, not advice on what
                                you should earn.
                            </p>
                        )}
                        {type === "reverse" && (
                            <p className="hint">You ask the questions; {interviewer.name} answers as the hiring manager. The feedback says how good your questions were.</p>
                        )}
                        {usesProject && (
                            <div className="field">
                                <label htmlFor="project">{type === "takehome" ? "Your take-home submission" : "Your project"}</label>
                                <div className="inline-fetch">
                                    <input
                                        type="url"
                                        placeholder="https://github.com/you/your-project"
                                        aria-label="Public GitHub link"
                                        value={projectLink}
                                        onChange={(e) => setProjectLink(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="textlink"
                                        disabled={fetching || !projectLink.trim()}
                                        onClick={async () => {
                                            setFetching(true)
                                            setError(null)
                                            try {
                                                setProject((await fetchProject(projectLink.trim())).text)
                                            } catch (reason) {
                                                setError(errorMessage(reason))
                                            } finally {
                                                setFetching(false)
                                            }
                                        }}
                                    >
                                        {fetching ? "Reading it…" : "Read it from GitHub"}
                                    </button>
                                </div>
                                <textarea
                                    id="project"
                                    maxLength={20000}
                                    placeholder={
                                        type === "takehome"
                                            ? "Or paste the brief, your README and the key code you submitted."
                                            : "Or paste the README, your notes or key code. The interviewer asks about this project only."
                                    }
                                    value={project}
                                    onChange={(e) => setProject(e.target.value)}
                                />
                            </div>
                        )}
                        <Choices<Style>
                            legend="Interviewer style"
                            name="style"
                            columns={4}
                            options={(Object.keys(STYLE_LABELS) as Style[]).map((key) => [key, STYLE_LABELS[key], STYLE_NOTES[key]] as const)}
                            value={style}
                            onChange={setStyle}
                        />
                        <Choices<Company>
                            legend="Preparing for"
                            name="company"
                            columns={4}
                            options={(Object.keys(COMPANY_LABELS) as Company[]).map((key) => [key, COMPANY_LABELS[key], COMPANY_NOTES[key]] as const)}
                            value={company}
                            onChange={setCompany}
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
                                onChange={(e) => {
                                    setJobDescription(e.target.value)
                                    setGaps(null)
                                }}
                            />
                            {resume.trim() && jobDescription.trim() && (
                                <button
                                    type="button"
                                    className="textlink"
                                    disabled={checking}
                                    onClick={async () => {
                                        setChecking(true)
                                        setError(null)
                                        try {
                                            setGaps(await resumeGaps(resume, jobDescription))
                                        } catch (reason) {
                                            setError(errorMessage(reason))
                                        } finally {
                                            setChecking(false)
                                        }
                                    }}
                                >
                                    {checking ? "Comparing…" : "What does the job ask for that my resume doesn't show?"}
                                </button>
                            )}
                            {gaps && <GapList gaps={gaps} />}
                        </div>
                        <div className="field">
                            <label htmlFor="own">Your own questions (optional)</label>
                            <textarea
                                id="own"
                                maxLength={3000}
                                placeholder="One per line, up to ten. If you add any, the interviewer asks these instead."
                                value={ownQuestions}
                                onChange={(e) => setOwnQuestions(e.target.value)}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="accent">Your accent, for speech recognition</label>
                            <select
                                id="accent"
                                value={accent}
                                onChange={(e) => {
                                    setAccent(e.target.value)
                                    saveAccent(e.target.value)
                                }}
                            >
                                {ACCENTS.map(([code, name]) => (
                                    <option key={code} value={code}>
                                        {name}
                                    </option>
                                ))}
                            </select>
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
                                <dt>Style</dt>
                                <dd>{STYLE_LABELS[style]}</dd>
                                {company !== "any" && (
                                    <>
                                        <dt>For</dt>
                                        <dd>{COMPANY_LABELS[company]}</dd>
                                    </>
                                )}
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
                                {custom.length > 0 && (
                                    <>
                                        <dt>Questions</dt>
                                        <dd>
                                            Your own {custom.length === 1 ? "question" : `${custom.length} questions`}
                                        </dd>
                                    </>
                                )}
                            </dl>
                        </div>
                        <button className="button solid" type="submit" form="booking" disabled={busy || !roleName || needsProject}>
                            {busy ? "Preparing the room…" : "Go to the waiting room"} <span className="arrow">→</span>
                        </button>
                        <p className="hint">
                            {needsProject
                        ? type === "takehome"
                            ? "Add your submission first."
                            : "Add your project first."
                        : "The clock starts when you join the call, not before."}
                        </p>
                    </aside>
                </div>
            </main>
            <PageFoot />
        </div>
    )
}

/** Requirements from the job description, and whether the resume shows each. */
export function GapList({ gaps }: { gaps: Gap[] }) {
    if (!gaps.length) return <p className="hint">No clear requirements were found in that job description.</p>
    const missing = gaps.filter((g) => !g.shown)
    return (
        <div className="gaps">
            <p className="hint">
                {missing.length
                    ? `Your resume doesn't clearly show ${missing.length} of ${gaps.length} things the job asks for. Expect questions on these.`
                    : "Your resume touches on everything the job asks for."}
            </p>
            <ul>
                {gaps.map((g) => (
                    <li key={g.requirement} className={g.shown ? "shown" : "missing"}>
                        <span>{g.requirement}</span>
                        {g.shown ? (
                            <small>Shown: {g.evidence}</small>
                        ) : (
                            g.missing_words.length > 0 && <small>Not mentioned: {g.missing_words.join(", ")}</small>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    )
}
