// A face that lives: lip-sync from visemes, moods made of ARKit blendshapes, natural blinking and
// small brow movements while talking. Works on any Rocketbox "facial" head (visemes AA_VI_00..14
// and ARKit AK_01..52); faces without blendshapes are simply skipped.

import * as THREE from "three"
import type { FaceDriver } from "../call/faceDriver"
import type { Viseme } from "../call/visemes"

export type Mood = "neutral" | "warm" | "interested" | "thinking" | "concerned" | "amused" | "focused"

/** Oculus viseme blendshapes in the Rocketbox faces, for each mouth shape. */
const VISEME_MORPH: Record<Viseme, string> = {
    rest: "AA_VI_00",
    MBP: "AA_VI_01",
    FV: "AA_VI_02",
    TH: "AA_VI_03",
    L: "AA_VI_04",
    K: "AA_VI_05",
    CH: "AA_VI_06",
    S: "AA_VI_07",
    R: "AA_VI_09",
    AA: "AA_VI_10",
    E: "AA_VI_11",
    I: "AA_VI_12",
    O: "AA_VI_13",
    U: "AA_VI_14",
}
const OPEN_VOWELS = new Set<Viseme>(["AA", "O", "E", "U"])

// ARKit shapes by number: 01/02 brow down, 03 brow inner up, 04/05 brow outer up, 07/08 cheek
// squint, 09/10 blink, 19/20 eye squint, 21/22 eye wide, 25 jaw open, 28/29 dimple, 30/31 frown,
// 33 mouth left, 36/37 press, 44/45 smile.
const MOODS: Record<Mood, Record<string, number>> = {
    neutral: { AK_44: 0.07, AK_45: 0.07 },
    focused: { AK_01: 0.06, AK_02: 0.06, AK_44: 0.06, AK_45: 0.06 },
    warm: { AK_44: 0.42, AK_45: 0.4, AK_07: 0.22, AK_08: 0.2, AK_19: 0.12, AK_20: 0.12, AK_28: 0.14, AK_29: 0.14 },
    interested: { AK_03: 0.16, AK_04: 0.2, AK_05: 0.2, AK_21: 0.07, AK_22: 0.07, AK_44: 0.13, AK_45: 0.13 },
    thinking: { AK_01: 0.22, AK_02: 0.2, AK_36: 0.24, AK_37: 0.24, AK_33: 0.12, AK_19: 0.14, AK_20: 0.14 },
    concerned: { AK_03: 0.32, AK_01: 0.12, AK_02: 0.12, AK_30: 0.13, AK_31: 0.13 },
    amused: { AK_44: 0.6, AK_45: 0.58, AK_07: 0.38, AK_08: 0.36, AK_19: 0.24, AK_20: 0.24, AK_25: 0.06 },
}

interface Target {
    mesh: THREE.Mesh
    index: number
}

export class FaceRig {
    private targets = new Map<string, Target[]>()
    private weights = new Map<string, number>()
    private moodWeights: Record<string, number> = { ...MOODS.neutral }
    private mood: Mood = "neutral"
    private nextBlink = 1.5 + Math.random() * 2
    private blinkStart = -1
    private doubleBlink = false
    private browUntil = -1
    private browNext = 0
    /** Recent mouth openness (0..1), for head motion while talking. */
    energy = 0
    readonly active: boolean

    constructor(meshes: THREE.Mesh[]) {
        for (const mesh of meshes) {
            if (!mesh.morphTargetDictionary || !mesh.morphTargetInfluences) continue
            for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
                const key = name.replace(/^.*\./, "").slice(0, 8) // "AA_VI_10", "AK_44_Mo" -> by number
                const id = key.startsWith("AK_") ? key.slice(0, 5) : key
                const list = this.targets.get(id) ?? []
                list.push({ mesh, index })
                this.targets.set(id, list)
            }
        }
        this.active = this.targets.size > 0
    }

    setMood(mood: Mood) {
        this.mood = mood
    }

    get currentMood() {
        return this.mood
    }

    private set(id: string, value: number) {
        const list = this.targets.get(id)
        if (!list) return
        for (const { mesh, index } of list) mesh.morphTargetInfluences![index] = value
    }

    private ease(id: string, want: number, dt: number, up: number, down: number) {
        const have = this.weights.get(id) ?? 0
        const next = have + (want - have) * (1 - Math.exp(-(want > have ? up : down) * dt))
        this.weights.set(id, next)
        return next
    }

    /** Starts a blink now (used when the eyes make a big movement). */
    blink(now: number) {
        if (this.blinkStart < 0 && now > 0) this.blinkStart = now
    }

    update(dt: number, now: number, voice: FaceDriver | null, speaking: boolean) {
        if (!this.active) return
        // Lips: the current viseme rises fast and falls a little slower, like real coarticulation.
        const sample = speaking ? voice?.sample(performance.now()) : undefined
        const viseme = sample?.segment.viseme
        const target = viseme ? VISEME_MORPH[viseme] : null
        let open = 0
        for (const id of Object.values(VISEME_MORPH)) {
            const want = id === target && id !== "AA_VI_00" ? 0.82 : 0
            const value = this.ease(id, want, dt, 28, 15)
            this.set(id, value)
            if (id === target && viseme && OPEN_VOWELS.has(viseme)) open = Math.max(open, value)
        }
        this.energy += (open - this.energy) * (1 - Math.exp(-6 * dt))

        // Mood, with the voice's own colour on top (a smile on warm lines, brows up on questions).
        const voiceMood = speaking ? voice?.mood(performance.now()) : undefined
        let mood: Mood = this.mood
        if (voiceMood?.active && voiceMood.warm && (mood === "neutral" || mood === "focused")) mood = "warm"
        const wants: Record<string, number> = { ...MOODS[mood] }
        if (voiceMood?.active && voiceMood.question) wants.AK_03 = Math.max(wants.AK_03 ?? 0, 0.3)
        // Small brow lifts on stressed words.
        if (speaking && now > this.browNext) {
            this.browUntil = now + 0.35 + Math.random() * 0.3
            this.browNext = now + 1.6 + Math.random() * 2.8
        }
        if (now < this.browUntil) {
            wants.AK_04 = (wants.AK_04 ?? 0) + 0.22
            wants.AK_05 = (wants.AK_05 ?? 0) + 0.22
        }
        const ids = new Set([...Object.keys(this.moodWeights), ...Object.keys(wants)])
        for (const id of ids) {
            const have = this.moodWeights[id] ?? 0
            const want = wants[id] ?? 0
            const next = have + (want - have) * (1 - Math.exp(-(want > have ? 5 : 3.2) * dt))
            this.moodWeights[id] = next
            this.set(id, next)
        }

        // Blinks every few seconds; sometimes twice; a little faster closing than opening.
        if (now > this.nextBlink && this.blinkStart < 0) this.blinkStart = now
        let blink = 0
        if (this.blinkStart >= 0) {
            const t = Math.max(0, now - this.blinkStart)
            blink = t < 0.075 ? t / 0.075 : t < 0.11 ? 1 : Math.max(0, 1 - (t - 0.11) / 0.14)
            if (t > 0.25) {
                this.blinkStart = -1
                if (!this.doubleBlink && Math.random() < 0.14) {
                    this.doubleBlink = true
                    this.nextBlink = now + 0.12
                } else {
                    this.doubleBlink = false
                    this.nextBlink = now + (speaking ? 1.8 : 2.4) + Math.random() * 3.6
                }
            }
        }
        // Never outside 0..1: a stray value here stretches the eyelids into spikes.
        const squint = this.moodWeights.AK_19 ?? 0
        const lids = THREE.MathUtils.clamp(blink + squint * 0.3, 0, 1)
        this.set("AK_09", lids)
        this.set("AK_10", lids)
    }
}
