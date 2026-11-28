import { describe, expect, test } from "vitest"
import { limitLength, SentenceSplitter } from "./sentences"

describe("SentenceSplitter", () => {
    test("releases sentences as they complete", () => {
        const split = new SentenceSplitter()
        expect(split.push("Thank you for that. Now, tell me")).toEqual(["Thank you for that."])
        expect(split.push(" about a project you built? ")).toEqual(["Now, tell me about a project you built?"])
        expect(split.flush()).toEqual([])
    })

    test("waits when a full stop could be part of a number", () => {
        const split = new SentenceSplitter()
        expect(split.push("We use version 3.")).toEqual([])
        expect(split.push("5 of the model in production. ")).toEqual(["We use version 3.5 of the model in production."])
    })

    test("does not break on abbreviations or very short fragments", () => {
        const split = new SentenceSplitter()
        expect(split.push("Ok. Think of a tool, e.g. a search index. Go on")).toEqual([
            "Ok. Think of a tool, e.g. a search index.",
        ])
        expect(split.flush()).toEqual(["Go on"])
    })

    test("token by token gives the same result", () => {
        const text = "Hello, I'm your interviewer today. Could you introduce yourself? Take your time."
        const split = new SentenceSplitter()
        const out = [...text].flatMap((c) => split.push(c)).concat(split.flush())
        expect(out).toEqual([
            "Hello, I'm your interviewer today.",
            "Could you introduce yourself?",
            "Take your time.",
        ])
    })
})

test("long sentences are cut at a comma or space", () => {
    const sentence = "word, ".repeat(150).trim()
    const parts = limitLength(sentence, 100)
    expect(parts.every((p) => p.length <= 100)).toBe(true)
    expect(parts.join(" ")).toBe(sentence)
})
