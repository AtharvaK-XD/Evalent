// Turns the candidate's spoken answer into text with the browser's speech recognition.
// In Chrome and Edge the audio is processed by the browser vendor's speech service.

interface RecognitionResult {
    isFinal: boolean
    0: { transcript: string }
}

interface Recognition {
    lang: string
    continuous: boolean
    interimResults: boolean
    onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null
    onerror: ((event: { error: string }) => void) | null
    onend: (() => void) | null
    start(): void
    stop(): void
    abort(): void
}

type RecognitionConstructor = new () => Recognition

function recognitionClass(): RecognitionConstructor | null {
    const w = window as unknown as Record<string, RecognitionConstructor | undefined>
    return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Accents speech recognition can be tuned for. "" follows the browser's language. */
export const ACCENTS: readonly (readonly [string, string])[] = [
    ["", "Same as my browser"],
    ["en-IN", "Indian English"],
    ["en-GB", "British English"],
    ["en-US", "American English"],
    ["en-AU", "Australian English"],
    ["en-ZA", "South African English"],
    ["en-NG", "Nigerian English"],
]

const ACCENT_KEY = "evalent.accent"

export function savedAccent(): string {
    const value = localStorage.getItem(ACCENT_KEY) ?? ""
    return ACCENTS.some(([code]) => code === value) ? value : ""
}

export function saveAccent(code: string) {
    localStorage.setItem(ACCENT_KEY, code)
}

export function canListen(): boolean {
    return recognitionClass() !== null
}

export interface ListenerEvents {
    /** Everything heard so far in this answer: settled text plus the part still being recognised. */
    heard: (settled: string, tentative: string) => void
    problem: (message: string) => void
}

const PROBLEMS: Record<string, string> = {
    "not-allowed": "Microphone access is blocked. Allow it in the address bar, or type your answer.",
    "service-not-allowed": "Speech recognition is not allowed in this browser. Type your answer instead.",
    "audio-capture": "No microphone was found. Type your answer instead.",
    network: "Speech recognition needs an internet connection. Type your answer instead.",
}

export class Listener {
    private recognition: Recognition | null = null
    private active = false
    private settled = ""
    private tentative = ""
    /** When words were first and last heard in this answer, and the longest silence between them. */
    private firstHeard: number | null = null
    private lastHeard: number | null = null
    private longestPause = 0

    constructor(private events: ListenerEvents) {}

    get listening() {
        return this.active
    }

    /** Starts a new answer, or continues the current one. */
    start(fresh = true) {
        const Recognition = recognitionClass()
        if (!Recognition) {
            this.events.problem("Speech recognition is not available in this browser. Type your answer instead.")
            return
        }
        if (fresh) {
            this.settled = ""
            this.tentative = ""
            this.firstHeard = this.lastHeard = null
            this.longestPause = 0
        }
        if (this.active) return
        this.active = true
        const recognition = new Recognition()
        recognition.lang = savedAccent() || navigator.language || "en-US"
        recognition.continuous = true
        recognition.interimResults = true
        recognition.onresult = (event) => {
            let tentative = ""
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i]
                const text = result[0].transcript
                if (result.isFinal) this.settled = join(this.settled, text)
                else tentative += text
            }
            this.tentative = tentative.trim()
            const now = performance.now()
            if (this.settled || this.tentative) {
                if (this.firstHeard === null) this.firstHeard = now
                if (this.lastHeard !== null) this.longestPause = Math.max(this.longestPause, (now - this.lastHeard) / 1000)
                this.lastHeard = now
            }
            this.events.heard(this.settled, this.tentative)
        }
        recognition.onerror = (event) => {
            if (event.error === "no-speech" || event.error === "aborted") return
            this.active = false
            this.events.problem(PROBLEMS[event.error] ?? "Speech recognition stopped. Type your answer instead.")
        }
        // Browsers end recognition after a pause; keep going until told to stop.
        recognition.onend = () => {
            if (this.active && this.recognition === recognition) {
                try {
                    recognition.start()
                } catch {
                    this.active = false
                }
            }
        }
        this.recognition = recognition
        try {
            recognition.start()
        } catch {
            this.active = false
        }
    }

    /** Seconds from the first word heard to the last, and the longest silence in between. */
    timing(): { seconds: number; longestPause: number } {
        const seconds = this.firstHeard !== null && this.lastHeard !== null ? (this.lastHeard - this.firstHeard) / 1000 + 0.6 : 0
        return { seconds, longestPause: this.longestPause }
    }

    /** Stops listening and returns the whole answer. */
    stop(): string {
        this.active = false
        const recognition = this.recognition
        this.recognition = null
        recognition?.abort()
        const answer = join(this.settled, this.tentative)
        this.settled = ""
        this.tentative = ""
        return answer
    }
}

function join(a: string, b: string): string {
    return [a.trim(), b.trim()].filter(Boolean).join(" ")
}
