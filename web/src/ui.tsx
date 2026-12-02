import * as React from "react"
import { Link, useNavigate } from "react-router-dom"
import { ApiError } from "./lib/api"
import { getAccessToken, signOut } from "./lib/auth"

export const TYPE_LABELS = {
    technical: "Technical",
    behavioural: "Behavioural",
    mixed: "Mixed",
    system_design: "System design",
    coding: "Coding",
    debugging: "Debugging",
    sql: "SQL",
    project: "Project deep dive",
    hr: "HR and salary",
    intro: "Tell me about yourself",
    loop: "Full hiring loop",
    case: "Case study",
    takehome: "Take-home review",
    reverse: "Reverse interview",
    negotiation: "Salary negotiation",
    group: "Group discussion",
} as const

export const STYLE_LABELS = {
    standard: "Standard",
    friendly: "Friendly",
    strict: "Strict",
    rapid: "Rapid-fire",
    pressure: "Pressure",
} as const

export const COMPANY_LABELS = {
    any: "Any company",
    product: "Product company",
    service: "IT services company",
    startup: "Startup",
} as const

export const LEVEL_LABELS = { intern: "Intern", junior: "Junior", mid: "Mid-level", senior: "Senior" } as const

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "Something went wrong. Please try again."
}

export function isSignedOut(error: unknown): boolean {
    return error instanceof ApiError && error.status === 401
}

/** Sends visitors who are not signed in to the sign-in page. */
export function useRequireSignIn(): { ready: boolean; problem: string | null } {
    const navigate = useNavigate()
    const [ready, setReady] = React.useState(false)
    const [problem, setProblem] = React.useState<string | null>(null)
    React.useEffect(() => {
        getAccessToken()
            .then((token) => (token ? setReady(true) : navigate("/login", { replace: true })))
            .catch((error) => setProblem(errorMessage(error)))
    }, [navigate])
    return { ready, problem }
}

export function Masthead({ signedIn = false }: { signedIn?: boolean }) {
    const navigate = useNavigate()
    return (
        <header className="masthead">
            <a className="skip-link" href="#main">
                Skip to content
            </a>
            <div className="wrap">
                <Link to="/" className="wordmark">
                    Evalent
                </Link>
                <nav aria-label="Main">
                    {signedIn ? (
                        <>
                            <Link to="/practice" className="hide-small">
                                Practice
                            </Link>
                            <Link to="/history" className="hide-small">
                                My interviews
                            </Link>
                            <button
                                type="button"
                                className="textlink"
                                onClick={() => signOut().then(() => navigate("/"))}
                            >
                                Sign out
                            </button>
                            <Link to="/setup" className="button small solid">
                                New interview
                            </Link>
                        </>
                    ) : (
                        <>
                            <a href="/#how" className="hide-small">
                                How it works
                            </a>
                            <Link to="/login">Sign in</Link>
                            <Link to="/setup" className="button small solid">
                                Start practising
                            </Link>
                        </>
                    )}
                </nav>
            </div>
        </header>
    )
}

export function PageFoot() {
    return (
        <footer className="page-foot">
            <div className="wrap">
                <span>Evalent · practice interviews</span>
                <span>
                    The interviewer is an AI. Treat its judgement as practice, not a verdict.{" "}
                    <button type="button" className="textlink" onClick={() => window.dispatchEvent(new Event("evalent:photo"))}>
                        Photo mode (P)
                    </button>
                </span>
            </div>
        </footer>
    )
}

export function Notice({ kind, children }: { kind?: "error"; children: React.ReactNode }) {
    return (
        <div className={`notice ${kind ?? ""}`} role={kind === "error" ? "alert" : "status"}>
            {children}
        </div>
    )
}

export function Loading({ problem }: { problem?: string | null }) {
    return (
        <>
            <Masthead />
            <main id="main" className="wrap" style={{ padding: "64px 0" }}>
                {problem ? <Notice kind="error">{problem}</Notice> : <p className="eyebrow">Loading…</p>}
            </main>
        </>
    )
}

// Icons for the call controls (24px, stroke-based).
const icon = (paths: React.ReactNode) =>
    function Icon() {
        return (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {paths}
            </svg>
        )
    }

export const MicIcon = icon(
    <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>,
)
export const MicOffIcon = icon(
    <>
        <path d="M9 9V6a3 3 0 0 1 5.7-1.3M15 10v1a3 3 0 0 1-4.6 2.5M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18" />
    </>,
)
export const CameraIcon = icon(
    <>
        <rect x="3" y="6" width="13" height="12" rx="2" />
        <path d="m16 10 5-3v10l-5-3" />
    </>,
)
export const CameraOffIcon = icon(
    <>
        <path d="M16 16v1a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1M10 6h5a1 1 0 0 1 1 1v3l5-3v10M3 3l18 18" />
    </>,
)
export const CaptionsIcon = icon(
    <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M10 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3" />
    </>,
)
export const KeyboardIcon = icon(
    <>
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </>,
)
export const TranscriptIcon = icon(
    <>
        <path d="M4 5h16M4 10h16M4 15h10M4 20h7" />
    </>,
)
