// Every backend call and the types they return.

import { getAccessToken } from "./auth"
import { CONFIG } from "./config"

export type Level = "intern" | "junior" | "mid" | "senior"
export type InterviewType =
    | "technical"
    | "behavioural"
    | "mixed"
    | "system_design"
    | "coding"
    | "debugging"
    | "sql"
    | "project"
    | "hr"
    | "intro"
    | "loop"
    | "case"
    | "takehome"
    | "reverse"
    | "negotiation"
    | "group"
export type Style = "standard" | "friendly" | "strict" | "rapid" | "pressure"
/** The kind of company the candidate is preparing for. */
export type Company = "any" | "product" | "service" | "startup"
export type Status = "created" | "in_progress" | "completed"

export interface Progress {
    status: Status
    question_number: number
    total_questions: number
    remaining_seconds: number
}

export interface Interview extends Progress {
    id: string
    role: string
    level: Level
    type: InterviewType
    duration: 15 | 30 | 45
    /** Which of the five interviewers (call/avatars.ts) runs it. */
    interviewer: string
    /** Other interviewers on a panel. */
    panel: string[]
    style: Style
    company: Company
    has_resume: boolean
    /** This interviewer has met the candidate before. */
    remembers_you: boolean
    /** Overall score out of 100, once the report is written. */
    score: number | null
    created_at: string
    started_at: string | null
    ended_at: string | null
}

export interface Message {
    id: string
    sender: "interviewer" | "candidate"
    content: string
    question_index: number
    /** Who said it (in a panel). */
    speaker: string | null
    created_at: string
}

/** The question being asked now. */
export interface QuestionInfo {
    index: number
    qtype: string
    topic: string
    /** The editor opens for coding, debugging and SQL questions. */
    editor: boolean
    /** Broken code or the SQL tables, shown in the editor. */
    code: string | null
    hints_left: number
}

export interface InterviewDetail extends Interview {
    messages: Message[]
    pending_reply: boolean
    current_question: QuestionInfo | null
}

export interface NewInterview {
    role: string
    level: Level
    type: InterviewType
    duration: 15 | 30 | 45
    job_description?: string
    interviewer?: string
    resume?: string
    panel?: string[]
    style?: Style
    company?: Company
    project?: string
    custom_questions?: string[]
    question_slugs?: string[]
}

/** How an answer was spoken, measured in the browser. */
export interface Delivery {
    seconds: number
    words: number
    fillers: number
    filler_words: Record<string, number>
    longest_pause: number
    /** Seconds of thinking time asked for before answering. */
    thinking?: number
    /** The interviewer cut in because the answer ran long. */
    cut_in?: boolean
}

export interface Moment {
    /** Which answer (1 = the first thing the candidate said after the greeting). */
    answer: number
    question_number: number
    notes: string[]
    excerpt: string
}

export interface DeliveryReport {
    answers: number
    speaking_seconds: number
    words_per_minute: number | null
    fillers_per_minute: number
    top_fillers: [string, number][]
    long_answers: number
    short_answers: number
    longest_pause: number
    tips: string[]
    moments?: Moment[]
    /** Each spoken answer: its length, pace and filler words. */
    per_answer?: { question_number: number; seconds: number; words_per_minute: number | null; fillers: number }[]
}

export interface QuestionReport {
    number: number
    question: string
    score: number
    skipped: boolean
    covered: string[]
    missed: string[]
    comment: string
    better_answer: string
    slug: string | null
    topic: string | null
    qtype: string | null
    hints: number
    thinking_seconds: number
}

export interface Gap {
    requirement: string
    shown: boolean
    evidence: string
    missing_words: string[]
}

export interface Report {
    interview_id: string
    overall_score: number
    verdict: "ready" | "close" | "not_yet"
    summary: string
    questions: QuestionReport[]
    strengths: string[]
    improvements: string[]
    study_topics: string[]
    created_at: string
    delivery: DeliveryReport | null
    type: InterviewType | null
    /** A hiring loop ends in a decision. */
    decision: "hire" | "no_hire" | null
    gaps: Gap[] | null
    /** What the model calls cost; null in the demo, which calls no model. */
    cost_usd: number | null
    model_calls: number
    /** Questions you marked as unfairly scored. */
    flagged: number[]
}

export interface ReviewItem {
    slug: string
    last_score: number
    last_day: string
    due: string
    due_now: boolean
    /** 1, 2 or 3: how far up the 1, 3 and 7 day ladder it is. */
    step: number
    question: LibraryQuestion
}

export interface Review {
    due: ReviewItem[]
    upcoming: ReviewItem[]
}

export interface Weekly {
    this_week: { interviews: number; average: number | null }
    last_week: { interviews: number; average: number | null }
    days: { day: string; fillers_per_minute: number | null; words_per_minute: number | null }[]
    top_fillers: [string, number][]
    focus: string
    diary: { interview_id: string; date: string; role: string; type: InterviewType; interviewer: string; score: number; change: string; note: string }[]
}

export interface Story {
    id: string
    title: string
    text: string
    tags: string[]
    created_at: string
    /** The questions this story answers best. */
    fits: LibraryQuestion[]
}

export interface Spending {
    this_month_usd: number
    per_interview_usd: number | null
    model_calls: number
}

export interface FlaggedAnswer {
    id: string
    question_slug: string
    question: string
    answer: string
    score: number
    note: string
    added: boolean
}

/** A question as the library shows it: never the interviewer's notes. */
export interface LibraryQuestion {
    slug: string
    text: string
    qtype: string
    topic: string
    difficulty: string
    role: string
}

export interface Daily {
    question: LibraryQuestion | null
    done_today: boolean
    streak: number
}

export interface Overview {
    role: string
    readiness: number | null
    label: string
    interviews_counted: number
    trend: number[]
    plan: { topic: string; average: number; questions: LibraryQuestion[] }[]
    study_topics: string[]
    streak: number
}

export interface Attempts {
    slug: string
    question: string | null
    attempts: { interview_id: string; date: string; interviewer: string; answer: string; score: number | null; comment: string }[]
}

export interface SqlResult {
    columns: string[]
    rows: (string | number | null)[][]
    truncated: boolean
    error: string | null
}

export interface EvalItem {
    id: string
    question: string
    rubric_points: string[]
    answer: string
    human_score: number | null
    /** A real answer someone marked as unfairly scored. */
    flagged?: boolean
}

export interface EvalResult {
    model: string
    at: string
    metrics: { n: number; mae?: number; pearson?: number | null; spearman?: number | null; within_one?: number; mean_human?: number; mean_model?: number }
    rows: { id: string; human: number; model: number }[]
}

export interface CallSummary {
    calls: number
    ok: number
    latency_ms: number | null
    ttft_p50_ms: number | null
    ttft_p95_ms: number | null
    input_tokens: number
    output_tokens: number
    cached_tokens: number
    cost_usd: number
}

export interface Metrics {
    total: CallSummary
    by_purpose: Record<string, CallSummary>
    cost_per_interview_usd: number | null
    recent: { purpose: string; model: string; status: string; latency_ms: number; ttft_ms: number | null; cost_usd: number | null; at: string }[]
}

export class ApiError extends Error {
    status: number

    constructor(status: number, message: string) {
        super(message)
        this.status = status
    }
}

async function send(path: string, body?: unknown, method = body ? "POST" : "GET"): Promise<Response> {
    const token = await getAccessToken()
    if (!token) throw new ApiError(401, "Please sign in")
    let response: Response
    try {
        response = await fetch(CONFIG.apiUrl + path, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body ? { "Content-Type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        })
    } catch {
        throw new ApiError(0, "Cannot reach the Evalent server. Check that it is running.")
    }
    if (!response.ok) {
        const payload = await response.json().catch(() => null)
        const detail = typeof payload?.detail === "string" ? payload.detail : null
        throw new ApiError(response.status, detail ?? "Something went wrong. Please try again.")
    }
    return response
}

async function json<T>(path: string, body?: unknown, method?: string): Promise<T> {
    return (await send(path, body, method)).json() as Promise<T>
}

export const createInterview = (setup: NewInterview) => json<Interview>("/interviews", setup)
export const listInterviews = () => json<Interview[]>("/interviews")
export const getInterview = (id: string) => json<InterviewDetail>(`/interviews/${encodeURIComponent(id)}`)
export const setInterviewer = (id: string, interviewer: string) =>
    json<Interview>(`/interviews/${encodeURIComponent(id)}/interviewer`, { interviewer })
export const getReport = (id: string) => json<Report>(`/interviews/${encodeURIComponent(id)}/report`)
export const endInterview = (id: string) =>
    json<Interview>(`/interviews/${encodeURIComponent(id)}/end`, undefined, "POST")
export const retryWeak = (id: string) =>
    json<Interview>(`/interviews/${encodeURIComponent(id)}/retry-weak`, undefined, "POST")
export const adminMetrics = () => json<Metrics>("/admin/metrics")
export const askHint = (id: string) =>
    json<{ hint: string; hints_left: number }>(`/interviews/${encodeURIComponent(id)}/hint`, undefined, "POST")

const roleQuery = (role: string) => `?role=${encodeURIComponent(role || "general")}`
export const questionLibrary = (role: string) => json<LibraryQuestion[]>(`/questions/library${roleQuery(role)}`)
export const dailyQuestion = (role: string) => json<Daily>(`/practice/daily${roleQuery(role)}`)
export const practiceOverview = (role: string) => json<Overview>(`/practice/overview${roleQuery(role)}`)
export const questionAttempts = (slug: string) => json<Attempts>(`/practice/attempts/${encodeURIComponent(slug)}`)
export const resumeGaps = (resume: string, job_description: string) =>
    json<Gap[]>("/resumes/gaps", { resume, job_description })
export const runSql = (query: string) => json<SqlResult>("/sql/run", { query })
export const fetchProject = (url: string) => json<{ text: string }>("/projects/fetch", { url })
export const deleteMyData = () => json<{ deleted_interviews: number }>("/me/data", undefined, "DELETE")
export const evalSet = () => json<{ items: EvalItem[]; last: EvalResult | null }>("/admin/eval")
export const saveEvalLabels = (labels: Record<string, number | null>) =>
    json<{ labelled: number; total: number }>("/admin/eval/labels", { labels })
export const runEval = () => json<EvalResult>("/admin/eval/run", undefined, "POST")
export const adminFlags = () => json<FlaggedAnswer[]>("/admin/flags")
export const addFlagToEval = (id: string) => json<{ added: boolean }>("/admin/eval/add", { id })
export const flagScore = (interviewId: string, question_number: number, note = "") =>
    json<{ question_number: number }>(`/interviews/${encodeURIComponent(interviewId)}/flags`, { question_number, note })
export const practiceReview = () => json<Review>("/practice/review")
export const weeklySummary = () => json<Weekly>(`/practice/weekly?tz=${-new Date().getTimezoneOffset()}`)
export const listStories = (role: string) => json<Story[]>(`/stories${roleQuery(role)}`)
export const addStory = (title: string, text: string) => json<{ id: string; tags: string[] }>("/stories", { title, text })
export const deleteStory = (id: string) => json<{ deleted: boolean }>(`/stories/${encodeURIComponent(id)}`, undefined, "DELETE")
export const exportMyData = () => json<unknown>("/me/export")
export const mySpending = () => json<Spending>("/me/spending")

/** The role the candidate last practised for, remembered in this browser. */
export function savedRole(): string {
    return localStorage.getItem("evalent.role") || ""
}

/** Reads a resume file (PDF, .txt or .md) as text for the candidate to check. Nothing is stored. */
export async function extractResume(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ""
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const result = await json<{ text: string }>("/resumes/extract", { filename: file.name, data: btoa(binary) })
    return result.text
}

export type TurnAction =
    | { kind: "start" }
    | { kind: "retry" }
    | { kind: "answer"; content: string; client_message_id: string; delivery?: Delivery; code?: string }
    | { kind: "skip"; client_message_id: string }

export interface TurnHandlers {
    onProgress: (progress: Progress) => void
    onToken: (text: string) => void
    onReset: () => void
    onDone: (message: { message_id: string; content: string }) => void
    /** Who is about to speak (the lead, or a panelist). */
    onSpeaker?: (id: string) => void
    /** A new question: its kind, and code for the editor. */
    onQuestion?: (info: QuestionInfo) => void
}

/** Runs one interviewer turn, reading the reply as it streams in. Throws ApiError on failure. */
export async function runTurn(id: string, action: TurnAction, handlers: TurnHandlers): Promise<void> {
    const { kind, ...body } = action
    const response = await send(
        `/interviews/${encodeURIComponent(id)}/${kind}`,
        Object.keys(body).length ? body : undefined,
        "POST"
    )
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let finished = false
    try {
        while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const blocks = buffer.split("\n\n")
            buffer = blocks.pop() ?? ""
            for (const block of blocks) {
                const name = /^event: (.*)$/m.exec(block)?.[1]
                const raw = /^data: (.*)$/m.exec(block)?.[1]
                if (!name || !raw) continue
                const data = JSON.parse(raw)
                if (name === "meta") handlers.onProgress(data)
                else if (name === "token") handlers.onToken(data.text)
                else if (name === "reset") handlers.onReset()
                else if (name === "speaker") handlers.onSpeaker?.(data.id)
                else if (name === "question") handlers.onQuestion?.(data)
                else if (name === "done") {
                    finished = true
                    handlers.onDone(data)
                } else if (name === "error") throw new ApiError(502, data.message)
            }
        }
    } catch (error) {
        if (error instanceof ApiError) throw error
        throw new ApiError(0, "The connection dropped while the interviewer was replying.")
    } finally {
        reader.cancel().catch(() => {})
    }
    if (!finished) throw new ApiError(0, "The connection dropped while the interviewer was replying.")
}

export function newMessageId(): string {
    return crypto.randomUUID()
}

// The interviewer's face and voice

export interface VoiceConfig {
    /** A photoreal talking avatar is available. */
    avatar: boolean
    /** Natural speech audio is available. */
    speech: boolean
    sample_rate: number
}

const NO_VOICE: VoiceConfig = { avatar: false, speech: false, sample_rate: 16000 }

/** What the server can do. Older or demo servers without voice report nothing on. */
export async function voiceConfig(): Promise<VoiceConfig> {
    try {
        return await json<VoiceConfig>("/voice/config")
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return NO_VOICE
        throw error
    }
}

export const avatarSession = (interviewId: string, voice: "male" | "female") =>
    json<{ session_token: string }>("/voice/avatar-session", { interview_id: interviewId, voice })

/** Streams 16 kHz, 16-bit mono PCM for one sentence. */
export async function speechAudio(
    text: string,
    voice: "male" | "female",
    signal?: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
    const token = await getAccessToken()
    if (!token) throw new ApiError(401, "Please sign in")
    const response = await fetch(CONFIG.apiUrl + "/voice/speech", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice }),
        signal,
    })
    if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => null)
        throw new ApiError(response.status, payload?.detail ?? "The interviewer's voice is unavailable.")
    }
    return response.body
}
