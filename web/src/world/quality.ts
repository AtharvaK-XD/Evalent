// Picks how much the floor draws so it stays smooth on this machine, and keeps adjusting.
//
// A tier is chosen from the graphics chip (or a saved choice), then the frame time is watched:
// if frames take too long the resolution drops a step (and, at the bottom, the costliest effects
// turn off); if there is plenty of headroom it climbs back. Background tabs are ignored.

import type * as THREE from "three"

export type TierName = "low" | "medium" | "high"
/** What the person chose: let it adapt, a fixed tier, or the sharpest picture at all times. */
export type QualityChoice = TierName | "auto" | "sharpest"

export interface Tier {
    name: TierName
    /** Upper limit on the device pixel ratio. */
    maxPixelRatio: number
    msaa: number
    ao: boolean
    bloom: boolean
    shadowSize: number
    /** Never lower the resolution to keep up (the "sharpest" choice). */
    locked?: boolean
}

const TIERS: Record<TierName, Tier> = {
    low: { name: "low", maxPixelRatio: 1, msaa: 2, ao: false, bloom: true, shadowSize: 1024 },
    medium: { name: "medium", maxPixelRatio: 1.5, msaa: 4, ao: false, bloom: true, shadowSize: 2048 },
    high: { name: "high", maxPixelRatio: 2, msaa: 4, ao: true, bloom: true, shadowSize: 2048 },
}

const KEY = "evalent-quality"

export function savedQuality(): QualityChoice {
    const value = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY)
    return value === "low" || value === "medium" || value === "high" || value === "sharpest" ? value : "auto"
}

export function saveQuality(value: QualityChoice) {
    if (value === "auto") localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, value)
}

export function chooseTier(renderer: THREE.WebGLRenderer, saved: QualityChoice = savedQuality()): Tier {
    if (saved === "sharpest") return { ...TIERS.high, maxPixelRatio: 3, locked: true }
    if (saved !== "auto") return { ...TIERS[saved] }
    const gl = renderer.getContext()
    const info = gl.getExtension("WEBGL_debug_renderer_info")
    const chip = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ""
    const mobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)
    // Phones draw less, but at their own sharpness rather than a blurry 1x.
    if (mobile) return { ...TIERS.low, maxPixelRatio: 2 }
    if (/SwiftShader|llvmpipe|Software|Basic Render/i.test(chip)) return { ...TIERS.low }
    if (/Intel|Iris|UHD|Mali|Adreno|PowerVR|Radeon\(TM\) Graphics|Vega \d Graphics/i.test(chip)) return { ...TIERS.medium }
    return { ...TIERS.high }
}

/** Watches frame times and moves the resolution (and then effects) up or down. */
export class Governor {
    scale = 1
    private average = 1 / 60
    private slowFor = 0
    private fastFor = 0
    private settled = 0

    constructor(
        readonly tier: Tier,
        private apply: (scale: number) => void,
    ) {}

    /** Call once per frame with the real time since the last one. */
    sample(dt: number) {
        if (this.tier.locked || document.visibilityState !== "visible" || dt <= 0 || dt > 0.12) return
        this.settled += dt
        if (this.settled < 2) return // ignore the first moments (shaders compiling, images uploading)
        this.average += (dt - this.average) * 0.05
        if (this.average > 1 / 42) {
            this.slowFor += dt
            this.fastFor = 0
        } else if (this.average < 1 / 75) {
            this.fastFor += dt
            this.slowFor = 0
        } else {
            this.slowFor = this.fastFor = 0
        }
        if (this.slowFor > 1.5) {
            this.slowFor = 0
            if (this.scale > 0.6) {
                this.scale = Math.max(0.6, this.scale * 0.85)
                this.apply(this.scale)
            } else if (this.tier.ao) this.tier.ao = false
        } else if (this.fastFor > 5 && this.scale < 1) {
            this.fastFor = 0
            this.scale = Math.min(1, this.scale * 1.1)
            this.apply(this.scale)
        }
    }
}
