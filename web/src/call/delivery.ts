// How an answer was spoken: length, pace and filler words. Measured here, in the browser, and
// sent with the answer so the report can coach delivery as well as content.
//
// Speech recognition tends to drop "um" and "uh", so the count leans on the fillers it keeps:
// "you know", "basically", "I mean", "sort of" and similar.

import type { Delivery } from "../lib/api"

const FILLERS: [string, RegExp][] = [
    ["um", /\b(um+|uhm+|erm+)\b/gi],
    ["uh", /\b(uh+|er+|ah+)\b/gi],
    ["like", /\blike,/gi],
    ["you know", /\byou know\b/gi],
    ["basically", /\bbasically\b/gi],
    ["actually", /\bactually\b/gi],
    ["literally", /\bliterally\b/gi],
    ["I mean", /\bI mean\b/gi],
    ["sort of", /\bsort of\b/gi],
    ["kind of", /\bkind of\b/gi],
    ["so yeah", /\bso yeah\b/gi],
]

export function measureDelivery(text: string, seconds: number, longestPause: number): Delivery {
    const words = text.split(/\s+/).filter(Boolean).length
    const fillerWords: Record<string, number> = {}
    let fillers = 0
    for (const [name, pattern] of FILLERS) {
        const count = text.match(pattern)?.length ?? 0
        if (count) {
            fillerWords[name] = count
            fillers += count
        }
    }
    return {
        seconds: Math.round(Math.max(seconds, words / 3.5) * 10) / 10,
        words,
        fillers,
        filler_words: fillerWords,
        longest_pause: Math.round(longestPause * 10) / 10,
    }
}
