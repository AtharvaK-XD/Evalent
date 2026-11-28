// Splits streaming text into sentences, so speech can start before the reply is finished.

const ENDING = /[.!?…]+["')\]]*(\s+|$)/g
// "e.g." or "Mr." should not end a sentence.
const NOT_AN_END = /\b(e\.g|i\.e|etc|vs|mr|mrs|ms|dr|no)\.$/i
const MIN_LENGTH = 12

export class SentenceSplitter {
    private buffer = ""

    /** Adds text and returns any sentences now complete. */
    push(text: string): string[] {
        this.buffer += text
        const sentences: string[] = []
        let start = 0
        for (const match of this.buffer.matchAll(ENDING)) {
            const end = match.index! + match[0].length
            // A full stop at the very end might be "3." of "3.5" still arriving.
            if (end === this.buffer.length && !/\s$/.test(match[0])) break
            const candidate = this.buffer.slice(start, end).trim()
            if (candidate.length < MIN_LENGTH || NOT_AN_END.test(candidate)) continue
            sentences.push(candidate)
            start = end
        }
        this.buffer = this.buffer.slice(start)
        return sentences
    }

    /** Returns whatever is left once the reply is complete. */
    flush(): string[] {
        const rest = this.buffer.trim()
        this.buffer = ""
        return rest ? [rest] : []
    }
}

/** Splits a long sentence so no single speech request is too large. */
export function limitLength(sentence: string, max = 500): string[] {
    if (sentence.length <= max) return [sentence]
    const parts: string[] = []
    let rest = sentence
    while (rest.length > max) {
        // Cut after a comma (kept) or at a space, so each part stays within max.
        const cut = Math.max(rest.lastIndexOf(", ", max - 2), rest.lastIndexOf(" ", max - 1))
        const at = cut > max / 2 ? cut + 1 : max
        parts.push(rest.slice(0, at).trim())
        rest = rest.slice(at)
    }
    if (rest.trim()) parts.push(rest.trim())
    return parts
}
