// How the interview room sounds: the interviewer's voice placed in front of you (HRTF, so
// it sounds like it comes from across a table on headphones), the room's echo from a
// generated impulse response, and a quiet office in the background.

export type Acoustics = "office" | "boardroom" | "hall"

export const ACOUSTICS: Record<Acoustics, { label: string; seconds: number; decay: number; wet: number; preDelay: number }> = {
    office: { label: "Small office", seconds: 0.5, decay: 3.2, wet: 0.16, preDelay: 0.006 },
    boardroom: { label: "Boardroom", seconds: 1.1, decay: 2.6, wet: 0.24, preDelay: 0.012 },
    hall: { label: "Glass hall", seconds: 2.6, decay: 2.0, wet: 0.34, preDelay: 0.024 },
}

export interface SoundSettings {
    acoustics: Acoustics
    ambience: boolean
}

const KEY = "evalent-room-sound"

export function savedSound(): SoundSettings {
    try {
        const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}")
        return {
            acoustics: parsed.acoustics in ACOUSTICS ? parsed.acoustics : "boardroom",
            ambience: parsed.ambience !== false,
        }
    } catch {
        return { acoustics: "boardroom", ambience: true }
    }
}

export function saveSound(settings: SoundSettings) {
    try {
        localStorage.setItem(KEY, JSON.stringify(settings))
    } catch {
        // Not remembered in private browsing.
    }
}

/** A stereo impulse response: a few early reflections, then a decaying, darkening tail. */
function impulse(context: BaseAudioContext, kind: Acoustics): AudioBuffer {
    const { seconds, decay, preDelay } = ACOUSTICS[kind]
    const rate = context.sampleRate
    const length = Math.floor(rate * (seconds + preDelay))
    const buffer = context.createBuffer(2, length, rate)
    for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel)
        let low = 0
        const start = Math.floor(preDelay * rate)
        for (let i = start; i < length; i++) {
            const t = (i - start) / (length - start)
            // Higher frequencies die faster: a one-pole low-pass that closes over time.
            const white = Math.random() * 2 - 1
            const closing = 0.15 + 0.8 * t
            low += (white - low) * (1 - closing)
            data[i] = low * Math.pow(1 - t, decay)
        }
        // Early reflections off the table, the walls and the glass.
        for (const [time, gain] of [
            [0.007, 0.5],
            [0.013, 0.35],
            [0.021, 0.28],
            [0.034, 0.2],
        ]) {
            const at = start + Math.floor((time + channel * 0.0013) * rate)
            if (at < length) data[at] += gain * (channel ? 0.9 : 1)
        }
    }
    return buffer
}

/** Brown noise: the low rumble of air handling and a building. */
function roomTone(context: BaseAudioContext): AudioBuffer {
    const length = context.sampleRate * 6
    const buffer = context.createBuffer(2, length, context.sampleRate)
    for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel)
        let last = 0
        for (let i = 0; i < length; i++) {
            last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02
            data[i] = last * 3.2
        }
        // Fade the loop's ends together so it does not click.
        const fade = context.sampleRate * 0.2
        for (let i = 0; i < fade; i++) {
            const k = i / fade
            data[i] *= k
            data[length - 1 - i] *= k
        }
    }
    return buffer
}

export class RoomSound {
    readonly context: AudioContext
    /** Connect the interviewer's voice here. */
    readonly voice: GainNode
    private convolver: ConvolverNode
    private wet: GainNode
    private ambience: GainNode
    private tone: AudioBufferSourceNode | null = null
    private ticks = 0

    constructor(private settings: SoundSettings) {
        this.context = new AudioContext({ latencyHint: "interactive" })
        const c = this.context
        this.voice = c.createGain()
        // Across the table: a little to the left of centre, at head height, about a metre away.
        const panner = new PannerNode(c, {
            panningModel: "HRTF",
            distanceModel: "inverse",
            refDistance: 1,
            positionX: -0.15,
            positionY: 0.05,
            positionZ: -1.1,
        })
        const presence = new BiquadFilterNode(c, { type: "peaking", frequency: 3000, Q: 0.8, gain: 2 })
        const dry = c.createGain()
        dry.gain.value = 1.1
        this.convolver = c.createConvolver()
        this.wet = c.createGain()
        this.voice.connect(presence).connect(panner).connect(dry).connect(c.destination)
        presence.connect(this.convolver).connect(this.wet).connect(c.destination)
        this.ambience = c.createGain()
        this.ambience.gain.value = 0
        this.ambience.connect(c.destination)
        this.apply(settings)
    }

    async resume() {
        await this.context.resume()
    }

    apply(settings: SoundSettings) {
        this.settings = settings
        this.convolver.buffer = impulse(this.context, settings.acoustics)
        this.wet.gain.value = ACOUSTICS[settings.acoustics].wet
        if (settings.ambience) this.startAmbience()
        else this.stopAmbience()
    }

    private startAmbience() {
        if (this.tone) return
        const c = this.context
        const source = c.createBufferSource()
        source.buffer = roomTone(c)
        source.loop = true
        const lowpass = new BiquadFilterNode(c, { type: "lowpass", frequency: 420 })
        source.connect(lowpass).connect(this.ambience)
        source.start()
        this.tone = source
        this.ambience.gain.setTargetAtTime(0.05 * this.busy, c.currentTime, 1.5)
        // Now and then, somewhere else in the building: a door, a cup on a desk, keys.
        const tick = () => {
            this.ticks = window.setTimeout(tick, 5000 + Math.random() * 11000)
            this.distantSound()
        }
        this.ticks = window.setTimeout(tick, 4000)
    }

    /** 0..1: how much of the office you hear (1 crossing the floor, low at the interview table). */
    private busy = 1

    setBusy(level: number) {
        this.busy = Math.max(0, Math.min(1, level))
        if (this.tone) this.ambience.gain.setTargetAtTime(0.05 * this.busy, this.context.currentTime, 2.5)
    }

    private stopAmbience() {
        window.clearTimeout(this.ticks)
        this.tone?.stop()
        this.tone = null
        this.ambience.gain.value = 0
    }

    private distantSound() {
        const c = this.context
        const now = c.currentTime
        const clicks = 1 + Math.floor(Math.random() * 5)
        const pan = new StereoPannerNode(c, { pan: Math.random() * 1.6 - 0.8 })
        const level = c.createGain()
        level.gain.value = 0.012 + Math.random() * 0.015
        const band = new BiquadFilterNode(c, { type: "bandpass", frequency: 900 + Math.random() * 2400, Q: 1.2 })
        band.connect(level).connect(pan)
        pan.connect(this.convolver)
        pan.connect(this.ambience)
        for (let i = 0; i < clicks; i++) {
            const length = Math.floor(c.sampleRate * 0.03)
            const buffer = c.createBuffer(1, length, c.sampleRate)
            const data = buffer.getChannelData(0)
            for (let j = 0; j < length; j++) data[j] = (Math.random() * 2 - 1) * Math.pow(1 - j / length, 6)
            const source = c.createBufferSource()
            source.buffer = buffer
            source.connect(band)
            source.start(now + i * (0.12 + Math.random() * 0.15))
        }
    }

    /** Route a media element's live stream (the Simli video's voice) through the room. */
    attachStream(stream: MediaStream) {
        if (!stream.getAudioTracks().length) return false
        this.context.createMediaStreamSource(stream).connect(this.voice)
        return true
    }

    async close() {
        this.stopAmbience()
        await this.context.close().catch(() => {})
    }
}
