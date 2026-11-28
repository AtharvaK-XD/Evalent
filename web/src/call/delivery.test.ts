import { describe, expect, it } from "vitest"
import { measureDelivery } from "./delivery"
import { parseSketch } from "./SketchPad"

describe("measureDelivery", () => {
    it("counts words and the fillers speech recognition keeps", () => {
        const d = measureDelivery("So basically I mean we sort of, you know, cached it. Basically.", 6, 1.24)
        expect(d.words).toBe(12)
        expect(d.filler_words).toEqual({ basically: 2, "I mean": 1, "sort of": 1, "you know": 1 })
        expect(d.fillers).toBe(5)
        expect(d.longest_pause).toBe(1.2)
    })

    it("never claims an impossibly fast pace when timing is missing", () => {
        const d = measureDelivery("one two three four five six seven", 0, 0)
        expect(d.seconds).toBeGreaterThanOrEqual(2)
    })
})

describe("parseSketch", () => {
    it("turns arrow lines into boxes and labelled connections", () => {
        const diagram = parseSketch("Client -> API: HTTPS\nAPI -> Queue -> Worker\nCache")
        expect(diagram.nodes).toEqual(["Client", "API", "Queue", "Worker", "Cache"])
        expect(diagram.edges).toEqual([
            { from: "Client", to: "API", label: "HTTPS" },
            { from: "API", to: "Queue", label: "" },
            { from: "Queue", to: "Worker", label: "" },
        ])
    })
})
