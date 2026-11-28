// Camera moves, planned like a film crew would: where the camera travels, what it looks at, how the
// lens changes, and how it feels (a drone banks into turns and floats; a person walking bobs).
//
//   glide   from wherever the camera is, over the floor, down to the table (short visits)
//   space   from far out in space, in over the floor's open edge, across the room, into the chair
//   orbit   down to the table, then around it, settling into the chair across from them
//   crane   straight down from high above the table, tilting up to meet their eyes
//   walk    on foot from the entrance, between the people, and sitting down

import * as THREE from "three"

export type ShotKind = "glide" | "space" | "orbit" | "crane" | "walk"

export const ARRIVALS: { kind: Exclude<ShotKind, "glide">; label: string }[] = [
    { kind: "space", label: "Drone from space" },
    { kind: "orbit", label: "Orbit the table" },
    { kind: "crane", label: "Crane down" },
    { kind: "walk", label: "Walk in" },
]

const KEY = "evalent-arrival"

export function savedArrival(): Exclude<ShotKind, "glide"> {
    const value = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY)
    return ARRIVALS.some((a) => a.kind === value) ? (value as Exclude<ShotKind, "glide">) : "space"
}

export function saveArrival(kind: Exclude<ShotKind, "glide">) {
    localStorage.setItem(KEY, kind)
}

export interface Pose {
    position: THREE.Vector3
    look: THREE.Vector3
    fov: number
}

export interface Shot {
    kind: ShotKind
    duration: number
    /** Camera motion blur while moving. */
    blur: number
    sample(k: number, time: number): Pose & { roll: number }
}

interface Context {
    /** Where the camera is now. */
    from: Pose
    /** The chair (or standing spot) the shot ends at. */
    to: Pose
    /** The interviewer's table. */
    table: THREE.Vector3
    /** Their face, which the camera should end up looking at. */
    face: () => THREE.Vector3
}

/** Slow out, cruise, slow in. */
function travel(k: number, accel = 0.22) {
    const a = accel
    const v = 1 / (1 - a)
    if (k < a) return (v * k * k) / (2 * a)
    if (k > 1 - a) return 1 - (v * (1 - k) * (1 - k)) / (2 * a)
    return v * (k - a / 2)
}

const smooth = (a: number, b: number, k: number) => THREE.MathUtils.smoothstep(k, a, b)

/** A gentle float, as a drone holds position in moving air. */
function drift(time: number, amount: number) {
    return new THREE.Vector3(
        Math.sin(time * 1.3) * 0.6 + Math.sin(time * 2.9 + 1) * 0.4,
        Math.sin(time * 1.7 + 2) * 0.5 + Math.sin(time * 3.7) * 0.3,
        Math.sin(time * 1.1 + 4) * 0.5,
    ).multiplyScalar(amount)
}

function pathShot(
    kind: ShotKind,
    points: THREE.Vector3[],
    duration: number,
    look: (k: number, at: THREE.Vector3, ahead: THREE.Vector3) => THREE.Vector3,
    fov: (k: number) => number,
    options: { blur?: number; bank?: number; float?: number; bob?: number; accel?: number } = {},
): Shot {
    const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.5)
    const length = curve.getLength()
    const { blur = 1, bank = 1, float = 0.012, bob = 0, accel = 0.22 } = options
    return {
        kind,
        duration,
        blur,
        sample(k, time) {
            const u = travel(THREE.MathUtils.clamp(k, 0, 1), accel)
            const position = curve.getPointAt(u)
            const ahead = curve.getPointAt(Math.min(1, u + 0.04))
            // Bank into turns: how hard the path bends sideways, scaled by speed.
            const before = curve.getPointAt(Math.max(0, u - 0.02))
            const after = curve.getPointAt(Math.min(1, u + 0.02))
            const d1 = position.clone().sub(before)
            const d2 = after.clone().sub(position)
            const bend = Math.atan2(d1.x * d2.z - d1.z * d2.x, d1.x * d2.x + d1.z * d2.z)
            const speed = (length / duration) * (k > 0.2 && k < 0.8 ? 1 : 0.5)
            const roll = THREE.MathUtils.clamp(-bend * speed * bank * 0.35, -0.14, 0.14) * (1 - smooth(0.85, 1, k))
            if (float > 0) position.add(drift(time, float * (1 - smooth(0.9, 1, k) * 0.7)))
            if (bob > 0) {
                const steps = u * length * 1.55 // about two steps per 1.3 m
                const walking = 1 - smooth(0.82, 0.95, k)
                position.y += Math.abs(Math.sin(steps * Math.PI)) * bob * walking - bob * 0.5 * walking
                position.x += Math.sin(steps * Math.PI) * bob * 0.45 * walking
            }
            return { position, look: look(k, position, ahead), fov: fov(k), roll }
        },
    }
}

export function planShot(kind: ShotKind, c: Context): Shot {
    const { from, to, table } = c
    const lookBlend = (k: number, a: number, b: number, early: THREE.Vector3) => early.clone().lerp(c.face(), smooth(a, b, k))
    if (kind === "space") {
        const start = new THREE.Vector3(table.x * 0.4 + 26, 30, 92)
        const points = [
            start,
            new THREE.Vector3(table.x * 0.5 + 14, 12, 38),
            new THREE.Vector3(table.x * 0.7 + 5, 4.2, 11),
            new THREE.Vector3(table.x + 1.8, 2.1, table.z + 3.4),
            to.position.clone().add(new THREE.Vector3(0, 0.08, 0.35)),
            to.position.clone(),
        ]
        const floor = new THREE.Vector3(0, 0.5, -1)
        return pathShot(
            kind,
            points,
            8.5,
            (k, _at, ahead) => (k < 0.45 ? floor.clone().lerp(ahead, smooth(0.25, 0.45, k) * 0.3) : lookBlend(k, 0.45, 0.85, floor.clone().lerp(ahead, 0.3))),
            (k) => THREE.MathUtils.lerp(46, to.fov, smooth(0.55, 1, k)),
            { blur: 1, bank: 1.2, float: 0.02, accel: 0.18 },
        )
    }
    if (kind === "orbit") {
        const radius = 2.5
        const points = [from.position.clone(), new THREE.Vector3(table.x + 4, 4.2, table.z + 4.5)]
        for (let i = 0; i <= 6; i++) {
            const a = THREE.MathUtils.lerp(1.25, 0.0, i / 6)
            const h = THREE.MathUtils.lerp(2.8, 1.45, i / 6)
            points.push(new THREE.Vector3(table.x + Math.sin(a) * radius, h, table.z + Math.cos(a) * radius))
        }
        points.push(to.position.clone())
        return pathShot(
            kind,
            points,
            7.5,
            (k, _at, ahead) => lookBlend(k, 0.15, 0.4, ahead.clone().lerp(table.clone().setY(0.9), 0.6)),
            (k) => THREE.MathUtils.lerp(from.fov, to.fov, smooth(0.6, 1, k)),
            { blur: 0.8, bank: 0.6, float: 0.012 },
        )
    }
    if (kind === "crane") {
        const top = new THREE.Vector3(table.x + 0.2, 9, table.z + 2.2)
        const points = [
            from.position.clone(),
            top,
            new THREE.Vector3(table.x + 0.1, 4.2, table.z + 2.0),
            new THREE.Vector3(table.x, 1.9, table.z + 1.6),
            to.position.clone(),
        ]
        const below = table.clone().setY(0.5)
        return pathShot(
            kind,
            points,
            7,
            (k) => (k < 0.3 ? below.clone() : lookBlend(k, 0.35, 0.8, below)),
            (k) => THREE.MathUtils.lerp(48, to.fov, smooth(0.5, 1, k)),
            { blur: 0.7, bank: 0.2, float: 0.008 },
        )
    }
    if (kind === "walk") {
        const side = table.x >= 0 ? 1 : -1
        const eye = 1.66
        const points = [
            new THREE.Vector3(side * 2.6, eye, 8.7),
            new THREE.Vector3(side * 2.9, eye, 5.6),
            new THREE.Vector3(table.x * 0.55, eye, 1.4),
            new THREE.Vector3(table.x * 0.92 + 0.35, eye, table.z + 2.3),
            new THREE.Vector3(table.x + 0.18, eye - 0.05, table.z + 1.45),
            to.position.clone().add(new THREE.Vector3(0, 0.15, 0.25)),
            to.position.clone(),
        ]
        const curve = new THREE.CatmullRomCurve3(points, false, "centripetal")
        const seconds = Math.max(8, curve.getLength() / 1.35)
        return pathShot(
            kind,
            points,
            seconds,
            (k, at, ahead) => {
                const along = ahead.clone().setY(at.y - 0.08)
                return along.lerp(c.face(), smooth(0.55, 0.85, k))
            },
            () => to.fov + 4,
            { blur: 0.25, bank: 0, float: 0, bob: 0.022, accel: 0.08 },
        )
    }
    // glide
    const high = new THREE.Vector3(from.position.x * 0.45 + table.x * 0.55, Math.max(from.position.y * 0.7, 5), (from.position.z + table.z) * 0.45 + 3)
    const low = new THREE.Vector3(table.x + 0.4, 2.0, table.z + 3.1)
    const far = from.position.distanceTo(to.position)
    return pathShot(
        kind,
        [from.position.clone(), high, low, to.position.clone()],
        THREE.MathUtils.clamp(far / 7, 3.2, 5),
        (k) => from.look.clone().lerp(c.face(), smooth(0, 0.75, k)),
        (k) => THREE.MathUtils.lerp(from.fov, to.fov, smooth(0.3, 1, k)),
        { blur: 0.9, bank: 0.8, float: 0.01 },
    )
}
