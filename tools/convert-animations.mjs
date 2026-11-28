// Turns Rocketbox animations (3ds Max Biped FBX, or clips already saved as three.js JSON) into a
// small binary format the browser reads without parsing: rotations as 16-bit numbers, sampled at
// an even rate, with tracks that never move stored once.
//
// Kept: rotations for every body and finger bone, and the root and pelvis positions (sitting
// needs them). Dropped: face bones (the app drives faces itself) and the footsteps helper.
// Walks are sampled at 30 fps, everything else at 15. Long clips are trimmed (see LIMIT).
//
// Usage: node tools/convert-animations.mjs <dir with .fbx or .json> <web/public/people/anim>
//
// File layout (.clip): "EVC1", header length (uint32), JSON header, then the data:
//   header { name, duration, fps, frames, tracks: [{ bone, kind: "q" | "p", frames, offset }] }
//   "q" tracks: frames x 4 int16 (value / 32767); "p" tracks: frames x 3 float32.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, extname, join } from "node:path"
import * as THREE from "../web/node_modules/three/build/three.module.js"
import { FBXLoader } from "../web/node_modules/three/examples/jsm/loaders/FBXLoader.js"

const [source, target] = process.argv.slice(2)
mkdirSync(target, { recursive: true })

const FACE = /Bip01_(M[A-Z]|[LR](Eye|Mouth|Masseter|Caninus|Upperlip|Cheek|InnerEyebrow|OuterEyebrow)|MMiddleEyebrow|MNose|REyeBlink|LEyeBlink)/
const LIMIT = [
    [/gestic_talk|gestic_listen/, 12],
    [/idle_waiting|idle_neutral_0[2-9]/, 16],
]

function load(file) {
    const path = join(source, file)
    if (extname(file) === ".json") return THREE.AnimationClip.parse(JSON.parse(readFileSync(path, "utf8")))
    const buffer = readFileSync(path)
    const root = new FBXLoader().parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), "")
    return root.animations[0] ?? null
}

function convert(file) {
    const clip = load(file)
    const name = basename(file, extname(file)).replace(/\.max$/, "")
    if (!clip) return console.log("no clip in", file)
    const fps = name.includes("walk") ? 30 : 15
    const limit = LIMIT.find(([pattern]) => pattern.test(name))?.[1] ?? Infinity
    const duration = Math.min(limit, clip.duration)
    const frames = Math.max(2, Math.round(duration * fps) + 1)
    const times = Array.from({ length: frames }, (_, i) => Math.min(duration, i / fps))

    const header = { name, duration, fps, frames, tracks: [] }
    const chunks = []
    let offset = 0
    const add = (typed) => {
        const pad = (4 - (offset % 4)) % 4
        if (pad) {
            chunks.push(new Uint8Array(pad))
            offset += pad
        }
        const at = offset
        chunks.push(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength))
        offset += typed.byteLength
        return at
    }

    for (const track of clip.tracks) {
        const [bone, property] = track.name.split(".")
        const rotation = property === "quaternion"
        const position = property === "position" && (bone === "Bip01" || bone === "Bip01_Pelvis")
        if ((!rotation && !position) || !bone.startsWith("Bip01") || FACE.test(bone) || bone.includes("Footsteps")) continue
        const interpolant = track.createInterpolant()
        const size = rotation ? 4 : 3
        const values = new Float32Array(frames * size)
        times.forEach((t, i) => values.set(interpolant.evaluate(t).slice(0, size), i * size))
        if (rotation) {
            // Keep neighbouring quaternions on the same side so interpolation takes the short way.
            for (let i = 1; i < frames; i++) {
                let dot = 0
                for (let k = 0; k < 4; k++) dot += values[(i - 1) * 4 + k] * values[i * 4 + k]
                if (dot < 0) for (let k = 0; k < 4; k++) values[i * 4 + k] *= -1
            }
        }
        let still = true
        for (let i = 1; i < frames && still; i++) {
            for (let k = 0; k < size; k++) {
                if (Math.abs(values[i * size + k] - values[k]) > (rotation ? 2e-4 : 0.05)) still = false
            }
        }
        const used = still ? 1 : frames
        const data = rotation
            ? Int16Array.from(values.subarray(0, used * 4), (v) => Math.round(THREE.MathUtils.clamp(v, -1, 1) * 32767))
            : new Float32Array(values.subarray(0, used * 3))
        header.tracks.push({ bone, kind: rotation ? "q" : "p", frames: used, offset: add(data) })
    }

    const json = new TextEncoder().encode(JSON.stringify(header))
    const jsonPadded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(0x20)
    jsonPadded.set(json)
    const out = new Uint8Array(8 + jsonPadded.length + offset)
    out.set(new Uint8Array(new Uint32Array([0x31435645, jsonPadded.length]).buffer), 0) // "EVC1"
    out.set(jsonPadded, 8)
    let at = 8 + jsonPadded.length
    for (const chunk of chunks) {
        out.set(chunk, at)
        at += chunk.byteLength
    }
    writeFileSync(join(target, `${name}.clip`), out)
    console.log(`${name}.clip`, duration.toFixed(1), "s", header.tracks.length, "tracks", Math.round(out.length / 1024), "KB")
}

for (const file of readdirSync(source).filter((f) => /\.(fbx|json)$/.test(f))) convert(file)
