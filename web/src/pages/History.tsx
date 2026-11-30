import * as React from "react"
import { Link, useNavigate } from "react-router-dom"
import { avatarById } from "../call/avatars"
import { deleteRecordingsEverywhere } from "../call/recordings"
import { deleteMyData, listInterviews, type Interview } from "../lib/api"
import { useStageEffect } from "../world/Stage"
import { ProgressLine } from "./ProgressLine"
import { errorMessage, isSignedOut, LEVEL_LABELS, Loading, Masthead, Notice, PageFoot, TYPE_LABELS, useRequireSignIn } from "../ui"

const STATUS_LABELS = { created: "Not started", in_progress: "In progress", completed: "Completed" }

function when(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}

export default function History() {
    const navigate = useNavigate()
    const { ready, problem } = useRequireSignIn()
    const [interviews, setInterviews] = React.useState<Interview[] | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [confirming, setConfirming] = React.useState(false)
    const [deleted, setDeleted] = React.useState<string | null>(null)
    useStageEffect((w) => w.overview({ shift: 0, tags: false }), [])

    React.useEffect(() => {
        if (!ready) return
        listInterviews()
            .then(setInterviews)
            .catch((reason) => {
                if (isSignedOut(reason)) navigate("/login")
                setError(errorMessage(reason))
            })
    }, [ready, navigate])

    if (!ready) return <Loading problem={problem} />

    return (
        <div className="floating">
            <Masthead signedIn />
            <div className="veil" aria-hidden="true" />
            <main className="wrap">
                <div className="page-title">
                    <div>
                        <h1>Your interviews</h1>
                    </div>
                    <div className="row-links">
                        <Link to="/practice" className="textlink">
                            Practice and readiness
                        </Link>
                        <Link to="/admin" className="textlink">
                            Model costs and speed
                        </Link>
                    </div>
                </div>
                {error && <Notice kind="error">{error}</Notice>}
                {!interviews && !error && <p className="eyebrow">Loading…</p>}
                {interviews?.length === 0 && (
                    <div className="empty">
                        <p className="serif">No interviews yet.</p>
                        <Link to="/setup" className="button solid">
                            Book your first one <span className="arrow">→</span>
                        </Link>
                    </div>
                )}
                {!!interviews?.length && <ProgressLine interviews={interviews} />}
                {!!interviews?.length && (
                    <table className="records">
                        <thead>
                            <tr>
                                <th>Role</th>
                                <th>With</th>
                                <th>Format</th>
                                <th>Booked</th>
                                <th>Status</th>
                                <th>Score</th>
                                <th>
                                    <span className="sr-only">Open</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {interviews.map((item) => (
                                <tr key={item.id}>
                                    <td className="role">{item.role}</td>
                                    <td className="meta">{avatarById(item.interviewer).name}</td>
                                    <td className="meta">
                                        {LEVEL_LABELS[item.level]} · {TYPE_LABELS[item.type]} · {item.duration} min
                                    </td>
                                    <td className="when">{when(item.created_at)}</td>
                                    <td>
                                        <span className={`status ${item.status}`}>
                                            {STATUS_LABELS[item.status]}
                                            {item.status !== "completed" &&
                                                item.question_number > 0 &&
                                                ` · Q${item.question_number}/${item.total_questions}`}
                                        </span>
                                    </td>
                                    <td className="score">{item.score ?? "—"}</td>
                                    <td>
                                        <Link
                                            className="button small"
                                            to={item.status === "completed" ? `/interview/${item.id}/report` : `/interview/${item.id}`}
                                        >
                                            {item.status === "completed" ? "Feedback" : "Rejoin"}
                                        </Link>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
                {deleted && <Notice>{deleted}</Notice>}
                {!!interviews?.length && (
                    <section className="your-data">
                        <h2 className="section-title">Your data</h2>
                        <p className="hint">
                            Delete every interview, answer, report and question you wrote, and the recordings kept in this browser. This cannot be
                            undone.
                        </p>
                        <button
                            type="button"
                            className={confirming ? "link-strong danger" : "textlink"}
                            onClick={async () => {
                                if (!confirming) {
                                    setConfirming(true)
                                    window.setTimeout(() => setConfirming(false), 5000)
                                    return
                                }
                                try {
                                    const result = await deleteMyData()
                                    await deleteRecordingsEverywhere().catch(() => {})
                                    setInterviews([])
                                    setDeleted(`Deleted ${result.deleted_interviews} interview${result.deleted_interviews === 1 ? "" : "s"} and everything in them.`)
                                } catch (reason) {
                                    setError(errorMessage(reason))
                                } finally {
                                    setConfirming(false)
                                }
                            }}
                        >
                            {confirming ? "Yes, delete everything permanently" : "Delete all my data"}
                        </button>
                    </section>
                )}
            </main>
            <PageFoot />
        </div>
    )
}
