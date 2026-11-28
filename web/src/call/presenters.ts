// The interviewer's voice. The face is the person at the table on the interview floor, whose
// lips follow each sentence. Two ways to speak the same sentences:
//   AudioPresenter    ElevenLabs speech, through the room's sound (position and echo)
//   BrowserPresenter  the browser's own text-to-speech (no keys needed)

import { speechAudio } from "../lib/api"
import { limitLength } from "../lib/sentences"
import type { RoomSound } from "./roomSound"

export type PresenterKind = "audio" | "browser"
export type VoiceGender = "male" | "female"

export interface PresenterEvents {
    /** The interviewer started or stopped talking. */
    speaking: (speaking: boolean) => void
    /** The sentence being spoken now, for captions. */
    caption: (text: string) => void
    /** Something went wrong that the user should know about. */
    problem: (message: string) => void
    /** The avatar session ended on the service's side. */
    ended: () => void
    /** A sentence starts playing now; durationMs is its real audio length when known. Drives lip-sync. */
    sentence?: (text: string, durationMs: number | null) => void
    /** The voice reached this character of the current sentence. */
    boundary?: (charIndex: number) => void
}

export interface Presenter {
    readonly kind: PresenterKind
    /** Call from a click, so the browser allows sound. */
    start(): Promise<void>
    say(sentence: string): void
    /** Who speaks from the next sentence on (panels): their voice, and which of several similar voices. */
    setVoice(gender: VoiceGender, variant: number): void
    /** Resolves once everything queued has been spoken. */
    idle(): Promise<void>
    /** Stops talking at once and drops anything queued. */
    interrupt(): void
    stop(): Promise<void>
}

const BYTES_PER_SECOND = 16000 * 2
const SEND_CHUNK = 6000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface Queued {
    text: string
    /** Fetched only for the sentence playing and the next one, to respect vendor concurrency limits. */
    audio?: Promise<ReadableStream<Uint8Array>>
}

/** Fetches speech for each sentence (the next one while the current one plays) and keeps a play clock. */
abstract class StreamedPresenter implements Presenter {
    abstract readonly kind: PresenterKind
    protected events: PresenterEvents
    private queue: Queued[] = []
    private pumping = false
    private abort = new AbortController()
    private timers: number[] = []
    /** performance.now() time at which queued audio finishes playing. */
    private playUntil = 0
    private wasSpeaking = false
    private ticker = 0
    private generation = 0

    constructor(
        events: PresenterEvents,
        protected voice: VoiceGender = "male",
    ) {
        this.events = events
    }

    abstract start(): Promise<void>
    /** Sends a piece of 16 kHz PCM16 (even length) to whatever plays it. */
    protected abstract play(pcm: Uint8Array, startsAt: number): void
    protected abstract flushAudio(): void
    abstract stop(): Promise<void>

    protected beginTicker() {
        this.ticker = window.setInterval(() => {
            const speaking = performance.now() < this.playUntil
            if (speaking !== this.wasSpeaking) {
                this.wasSpeaking = speaking
                this.events.speaking(speaking)
            }
        }, 80)
    }

    protected endTicker() {
        window.clearInterval(this.ticker)
    }

    say(sentence: string) {
        for (const part of limitLength(sentence)) this.queue.push({ text: part })
        void this.pump()
    }

    setVoice(gender: VoiceGender) {
        this.voice = gender
    }

    async idle() {
        while (this.pumping || this.queue.length || performance.now() < this.playUntil + 150) {
            await sleep(100)
        }
    }

    interrupt() {
        this.generation++
        this.abort.abort()
        this.abort = new AbortController()
        this.queue = []
        this.timers.forEach((t) => window.clearTimeout(t))
        this.timers = []
        this.flushAudio()
        this.playUntil = performance.now()
    }

    private async pump() {
        if (this.pumping) return
        this.pumping = true
        const generation = this.generation
        try {
            while (this.queue.length && generation === this.generation) {
                const item = this.queue.shift()!
                this.fetch(item)
                if (this.queue[0]) this.fetch(this.queue[0])
                await this.speakOne(item, generation)
            }
        } finally {
            this.pumping = false
        }
        if (generation !== this.generation && this.queue.length) void this.pump()
    }

    private fetch(item: Queued) {
        if (item.audio) return
        item.audio = speechAudio(item.text, this.voice, this.abort.signal)
        item.audio.catch(() => {}) // reported when it is played
    }

    private async speakOne(item: Queued, generation: number) {
        let reader: ReadableStreamDefaultReader<Uint8Array>
        try {
            reader = (await item.audio!).getReader()
        } catch (error) {
            if (generation === this.generation) {
                this.events.problem(error instanceof Error ? error.message : "The interviewer's voice failed.")
                this.events.caption(item.text)
            }
            return
        }
        const startsAt = Math.max(performance.now(), this.playUntil)
        const received = { bytes: 0, done: false }
        this.timers.push(
            window.setTimeout(() => {
                this.events.caption(item.text)
                const duration = received.done ? (received.bytes / BYTES_PER_SECOND) * 1000 : null
                this.events.sentence?.(item.text, duration)
            }, startsAt - performance.now()),
        )
        let carry = new Uint8Array(0)
        let batch: Uint8Array[] = []
        let batched = 0
        const send = () => {
            if (!batched) return
            const pcm = new Uint8Array(batched)
            let at = 0
            for (const part of batch) {
                pcm.set(part, at)
                at += part.length
            }
            batch = []
            batched = 0
            const begins = Math.max(performance.now(), this.playUntil)
            this.playUntil = begins + (pcm.length / BYTES_PER_SECOND) * 1000
            this.play(pcm, begins)
        }
        try {
            while (true) {
                const { value, done } = await reader.read()
                if (done || generation !== this.generation) break
                // PCM16 samples are two bytes; never split one between sends.
                const joined = new Uint8Array(carry.length + value.length)
                joined.set(carry)
                joined.set(value, carry.length)
                const even = joined.length - (joined.length % 2)
                carry = joined.slice(even)
                batch.push(joined.subarray(0, even))
                batched += even
                received.bytes += even
                if (batched >= SEND_CHUNK) send()
            }
            if (generation === this.generation) send()
            received.done = true
        } catch {
            // Aborted by interrupt(), or the connection dropped mid-sentence.
        } finally {
            reader.cancel().catch(() => {})
        }
    }
}

export class AudioPresenter extends StreamedPresenter {
    readonly kind = "audio"
    private context: AudioContext | null = null
    private output: AudioNode | null = null
    private ownsContext = false
    private sources = new Set<AudioBufferSourceNode>()

    constructor(
        events: PresenterEvents,
        voice: VoiceGender,
        private sound: RoomSound | null = null,
    ) {
        super(events, voice)
    }

    async start() {
        if (this.sound) {
            this.context = this.sound.context
            this.output = this.sound.voice
        } else {
            this.context = new AudioContext()
            this.output = this.context.destination
            this.ownsContext = true
        }
        await this.context.resume()
        this.beginTicker()
    }

    protected play(pcm: Uint8Array, startsAt: number) {
        const context = this.context
        if (!context) return
        const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2)
        const buffer = context.createBuffer(1, samples.length, 16000)
        const channel = buffer.getChannelData(0)
        for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(this.output ?? context.destination)
        source.onended = () => this.sources.delete(source)
        this.sources.add(source)
        const delay = Math.max(0, (startsAt - performance.now()) / 1000)
        source.start(context.currentTime + delay)
    }

    protected flushAudio() {
        for (const source of this.sources) source.stop()
        this.sources.clear()
    }

    async stop() {
        this.interrupt()
        this.endTicker()
        if (this.ownsContext) await this.context?.close().catch(() => {})
        this.context = null
        this.output = null
    }
}

// Browsers expose a voice's gender only through its name.
const MALE_VOICES = /\b(male|guy|andrew|brian|christopher|eric|roger|steffan|ryan|thomas|william|david|mark|george|daniel|james|alex|fred)\b/i
const FEMALE_VOICES = /\b(female|aria|jenny|ava|emma|michelle|sonia|libby|natasha|zira|hazel|susan|samantha|karen|moira|tessa|victoria|serena|kate)\b/i

/**
 * Picks the most natural-sounding English voice of the right gender the browser offers;
 * `variant` picks the next-best ones, so panelists of the same gender sound different.
 */
export function chooseVoice(gender: VoiceGender = "male", variant = 0): SpeechSynthesisVoice | null {
    const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"))
    const wanted = gender === "male" ? MALE_VOICES : FEMALE_VOICES
    const other = gender === "male" ? FEMALE_VOICES : MALE_VOICES
    const score = (v: SpeechSynthesisVoice) =>
        (wanted.test(v.name) ? 6 : 0) -
        (other.test(v.name) ? 6 : 0) +
        (/natural|neural|online/i.test(v.name) ? 4 : 0) +
        (/google/i.test(v.name) ? 2 : 0) +
        (v.localService ? 0 : 1)
    const ranked = voices.sort((a, b) => score(b) - score(a))
    const good = ranked.filter((v) => score(v) >= score(ranked[0]) - 4)
    return good[variant % Math.max(1, good.length)] ?? ranked[0] ?? null
}

export class BrowserPresenter implements Presenter {
    readonly kind = "browser"
    private pending = 0
    private voice: SpeechSynthesisVoice | null = null
    private variant = 0

    constructor(
        private events: PresenterEvents,
        private gender: VoiceGender = "male",
    ) {}

    async start() {
        if (!("speechSynthesis" in window)) throw new Error("This browser cannot speak.")
        // Voices load asynchronously in some browsers.
        for (let i = 0; i < 10 && !speechSynthesis.getVoices().length; i++) await sleep(100)
        this.voice = chooseVoice(this.gender)
    }

    say(sentence: string) {
        const utterance = new SpeechSynthesisUtterance(sentence)
        if (this.voice) utterance.voice = this.voice
        utterance.rate = 1.0 + (this.variant % 2 ? 0.04 : 0)
        utterance.pitch = (this.gender === "male" ? 0.95 : 1.02) - this.variant * 0.05
        utterance.onstart = () => {
            this.events.caption(sentence)
            this.events.sentence?.(sentence, null)
            this.events.speaking(true)
        }
        utterance.onboundary = (event) => {
            if (event.name === "word") this.events.boundary?.(event.charIndex)
        }
        const done = () => {
            this.pending = Math.max(0, this.pending - 1)
            if (!this.pending) this.events.speaking(false)
        }
        utterance.onend = done
        utterance.onerror = done
        this.pending++
        speechSynthesis.speak(utterance)
    }

    setVoice(gender: VoiceGender, variant: number) {
        this.gender = gender
        this.variant = variant
        this.voice = chooseVoice(gender, variant)
    }

    async idle() {
        while (this.pending > 0 || speechSynthesis.speaking) await sleep(100)
    }

    interrupt() {
        this.pending = 0
        speechSynthesis.cancel()
        this.events.speaking(false)
    }

    async stop() {
        this.interrupt()
    }
}
