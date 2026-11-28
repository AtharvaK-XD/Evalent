// Every backend call and the types they return.

import { getAccessToken } from "./auth"
import { CONFIG } from "./config"

export type Level = "intern" | "junior" | "mid" | "senior"
export type InterviewType = "technical" | "behavioural" | "mixed" | "system_design" | "coding"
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

export interface InterviewDetail extends Interview {
    messages: Message[]
    pending_reply: boolean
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
}

/** How an answer was spoken, measured in the browser. */
export interface Delivery {
    seconds: number
    words: number
    fillers: number
    filler_words: Record<string, number>
    longest_pause: number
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
