// Turns what the interviewer is saying into mouth shapes over time. The voice tells it when a
// sentence starts (and, with the browser's voice, which word it has reached); the 3D person
// samples it every frame.

import { segmentAt, timeline, timeOfChar, totalLength, type Segment } from "./visemes"

export class FaceDriver {
    private segments: Segment[] = []
    private origin = 0
    private question = false
    private warm = false

    /** A sentence starts now. durationMs is the real audio length when known. */
    speak(text: string, durationMs?: number | null) {
        this.segments = timeline(text, durationMs)
        this.origin = performance.now()
        this.question = /\?\s*$/.test(text)
        this.warm = /\b(hello|hi|welcome|thank|thanks|great|nice|good to)\b/i.test(text)
    }

    /** How far through the sentence we are, and its tone, for the expression. */
    mood(now: number) {
        const total = totalLength(this.segments)
        const through = total ? Math.min(1, (now - this.origin) / total) : 0
        return { active: total > 0, through, question: this.question, warm: this.warm }
    }

    /** The voice reached this character; move the mouth to match. */
    sync(charIndex: number) {
        const at = timeOfChar(this.segments, charIndex)
        if (at !== null) this.origin = performance.now() - at
    }

    stop() {
        this.segments = []
    }

    /** The current mouth shape and how far through it we are (0 to 1). */
    sample(now: number) {
        const elapsed = now - this.origin
        const segment = segmentAt(this.segments, elapsed)
        if (!segment) {
            if (this.segments.length && elapsed > totalLength(this.segments)) this.segments = []
            return null
        }
        return {
            segment,
            progress: (elapsed - segment.start) / Math.max(1, segment.end - segment.start),
            // The sound that follows, so the mouth can start moving toward it (coarticulation).
            next: segmentAt(this.segments, segment.end + 1),
        }
    }
}
