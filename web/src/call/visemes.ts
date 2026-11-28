// Turns a spoken sentence into a timeline of mouth shapes (visemes), and each shape into
// weights for the head model's ARKit-style blendshapes. Pure and testable.

export type Viseme = "rest" | "AA" | "E" | "I" | "O" | "U" | "MBP" | "FV" | "L" | "S" | "CH" | "R" | "K" | "TH"

export interface Segment {
    start: number
    end: number
    viseme: Viseme
    /** Index in the sentence where this sound starts, for re-syncing on word boundaries. */
    charIndex: number
}

const VOWEL_MS = 95
const CONSONANT_MS = 62
const SPACE_MS = 30
const COMMA_MS = 190
const STOP_MS = 330

const DIGRAPHS: Record<string, Viseme> = {
    th: "TH",
    ch: "CH",
    sh: "CH",
    ph: "FV",
    oo: "U",
    ee: "I",
    ou: "O",
    ow: "O",
    ng: "K",
}

const LETTERS: Record<string, Viseme> = {
    a: "AA",
    e: "E",
    i: "I",
    y: "I",
    o: "O",
    u: "U",
    w: "U",
    q: "U",
    m: "MBP",
    b: "MBP",
    p: "MBP",
    f: "FV",
    v: "FV",
    l: "L",
    t: "L",
    d: "L",
    n: "L",
    s: "S",
    z: "S",
    c: "S",
    x: "S",
    j: "CH",
    r: "R",
    k: "K",
    g: "K",
    h: "K",
}

const isVowel = (v: Viseme) => v === "AA" || v === "E" || v === "I" || v === "O" || v === "U"

/** Builds the mouth timeline. With durationMs, it is stretched to fit the real audio length. */
export function timeline(text: string, durationMs?: number | null): Segment[] {
    const segments: Segment[] = []
    let at = 0
    const lower = text.toLowerCase()
    for (let i = 0; i < lower.length; ) {
        const pair = lower.slice(i, i + 2)
        const char = lower[i]
        let viseme: Viseme
        let length = 1
        let ms: number
        if (DIGRAPHS[pair]) {
            viseme = DIGRAPHS[pair]
            length = 2
            ms = isVowel(viseme) ? VOWEL_MS * 1.3 : CONSONANT_MS * 1.2
        } else if (LETTERS[char]) {
            viseme = LETTERS[char]
            ms = isVowel(viseme) ? VOWEL_MS : CONSONANT_MS
        } else if (/[.!?;:]/.test(char)) {
            viseme = "rest"
            ms = STOP_MS
        } else if (char === ",") {
            viseme = "rest"
            ms = COMMA_MS
        } else if (/\d/.test(char)) {
            viseme = "E"
            ms = VOWEL_MS * 2
        } else {
            viseme = "rest"
            ms = SPACE_MS
        }
        // A repeated sound (e.g. "ll") is one longer sound, not two.
        const previous = segments[segments.length - 1]
        if (previous && previous.viseme === viseme && viseme !== "rest") {
            previous.end += ms * 0.4
            at = previous.end
        } else {
            segments.push({ start: at, end: at + ms, viseme, charIndex: i })
            at += ms
        }
        i += length
    }
    if (durationMs && at > 0) {
        const scale = durationMs / at
        for (const s of segments) {
            s.start *= scale
            s.end *= scale
        }
    }
    return segments
}

export function totalLength(segments: Segment[]): number {
    return segments.length ? segments[segments.length - 1].end : 0
}

/** The segment playing at a time, or null once the sentence is over. */
export function segmentAt(segments: Segment[], ms: number): Segment | null {
    let low = 0
    let high = segments.length - 1
    while (low <= high) {
        const mid = (low + high) >> 1
        if (ms < segments[mid].start) high = mid - 1
        else if (ms >= segments[mid].end) low = mid + 1
        else return segments[mid]
    }
    return null
}

/** Where in the timeline a character starts (for word-boundary events). */
export function timeOfChar(segments: Segment[], charIndex: number): number | null {
    let best: Segment | null = null
    for (const s of segments) {
        if (s.charIndex > charIndex) break
        best = s
    }
    return best ? best.start : null
}

export type Shape = Partial<Record<string, number>>

/** Blendshape weights for each mouth shape. Names match the head model's ARKit set. */
export const SHAPES: Record<Viseme, Shape> = {
    rest: {},
    AA: { jawOpen: 0.42, mouthLowerDown_L: 0.25, mouthLowerDown_R: 0.25, mouthUpperUp_L: 0.1, mouthUpperUp_R: 0.1 },
    E: { jawOpen: 0.24, mouthStretch_L: 0.32, mouthStretch_R: 0.32, mouthSmile_L: 0.12, mouthSmile_R: 0.12, mouthLowerDown_L: 0.15, mouthLowerDown_R: 0.15 },
    I: { jawOpen: 0.14, mouthStretch_L: 0.42, mouthStretch_R: 0.42, mouthSmile_L: 0.18, mouthSmile_R: 0.18 },
    O: { jawOpen: 0.32, mouthFunnel: 0.5, mouthPucker: 0.22 },
    U: { jawOpen: 0.12, mouthPucker: 0.62, mouthFunnel: 0.3 },
    MBP: { mouthClose: 0.25, mouthPress_L: 0.45, mouthPress_R: 0.45, mouthRollLower: 0.12, mouthRollUpper: 0.1 },
    FV: { jawOpen: 0.06, mouthRollLower: 0.45, mouthUpperUp_L: 0.2, mouthUpperUp_R: 0.2 },
    L: { jawOpen: 0.17, mouthLowerDown_L: 0.1, mouthLowerDown_R: 0.1 },
    S: { jawOpen: 0.07, mouthStretch_L: 0.28, mouthStretch_R: 0.28, mouthSmile_L: 0.08, mouthSmile_R: 0.08 },
    CH: { jawOpen: 0.12, mouthFunnel: 0.38, mouthPucker: 0.12, mouthShrugUpper: 0.2 },
    R: { jawOpen: 0.14, mouthPucker: 0.32, mouthFunnel: 0.15 },
    K: { jawOpen: 0.22, mouthLowerDown_L: 0.08, mouthLowerDown_R: 0.08 },
    TH: { jawOpen: 0.12, tongueOut: 0.18, mouthLowerDown_L: 0.1, mouthLowerDown_R: 0.1 },
}

/** Every blendshape the mouth uses, so the renderer can relax the ones not in the current shape. */
export const MOUTH_TARGETS = [...new Set(Object.values(SHAPES).flatMap((shape) => Object.keys(shape)))]
