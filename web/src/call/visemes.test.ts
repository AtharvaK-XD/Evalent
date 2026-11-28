import { expect, test } from "vitest"
import { MOUTH_TARGETS, segmentAt, timeline, timeOfChar, totalLength } from "./visemes"

const HEAD_TARGETS =
    "browInnerUp browDown_L browDown_R browOuterUp_L browOuterUp_R eyeLookUp_L eyeLookUp_R eyeLookDown_L eyeLookDown_R eyeLookIn_L eyeLookIn_R eyeLookOut_L eyeLookOut_R eyeBlink_L eyeBlink_R eyeSquint_L eyeSquint_R eyeWide_L eyeWide_R cheekPuff cheekSquint_L cheekSquint_R noseSneer_L noseSneer_R jawOpen jawForward jawLeft jawRight mouthFunnel mouthPucker mouthLeft mouthRight mouthRollUpper mouthRollLower mouthShrugUpper mouthShrugLower mouthClose mouthSmile_L mouthSmile_R mouthFrown_L mouthFrown_R mouthDimple_L mouthDimple_R mouthUpperUp_L mouthUpperUp_R mouthLowerDown_L mouthLowerDown_R mouthPress_L mouthPress_R mouthStretch_L mouthStretch_R tongueOut".split(
        " ",
    )

test("every mouth shape uses a blendshape the head model really has", () => {
    expect(MOUTH_TARGETS.filter((name) => !HEAD_TARGETS.includes(name))).toEqual([])
})

test("lips close on m, b and p and open on vowels", () => {
    const segments = timeline("Mama")
    expect(segments.map((s) => s.viseme)).toEqual(["MBP", "AA", "MBP", "AA"])
})

test("digraphs become one sound and repeats merge", () => {
    expect(timeline("the").map((s) => s.viseme)).toEqual(["TH", "E"])
    expect(timeline("all").map((s) => s.viseme)).toEqual(["AA", "L"])
})

test("segments are back to back and stretch to the real audio length", () => {
    const segments = timeline("Could you introduce yourself?", 2400)
    expect(totalLength(segments)).toBeCloseTo(2400)
    for (let i = 1; i < segments.length; i++) expect(segments[i].start).toBeCloseTo(segments[i - 1].end)
    expect(segments.at(-1)!.viseme).toBe("rest")
})

test("lookups by time and by character", () => {
    const segments = timeline("Hello there.")
    expect(segmentAt(segments, 0)?.viseme).toBe("K")
    expect(segmentAt(segments, 1e9)).toBeNull()
    const there = timeOfChar(segments, 6)!
    expect(segmentAt(segments, there)?.viseme).toBe("TH")
})
