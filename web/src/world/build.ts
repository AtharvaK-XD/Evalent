// The interview floor, floating in space: a cut-away office slab with two glass walls,
// five interview pods along the back, a lounge, a coffee bar and a reception desk.
// Units are metres. The floor top is y = 0; +z points toward the open front edge.

import * as THREE from "three"
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"
import { cup, drawNotes, laptop, nameCard, notepad, steam, waterGlass, type Laptop } from "./props"
import type { Lights } from "./sky"

export const FLOOR = { minX: -13, maxX: 13, minZ: -9, maxZ: 9 }
export const POD_X = [-9.6, -4.8, 0, 4.8, 9.6]
export const POD_DEPTH = 3.9 // from the back wall
export const TABLE_Z = FLOOR.minZ + 2.1
export const INTERVIEWER_Z = FLOOR.minZ + 1.25
/** Where people may walk freely; furniture sits outside this. */
export const WALK = { minX: -7.2, maxX: 7.2, minZ: -4.6, maxZ: 5.4 }

/** Points people walk between. Every straight line between two of them stays clear. */
export const WAYPOINTS: THREE.Vector2[] = [
    [-6.5, -4.2], [-3, -4.3], [0.5, -4.1], [3.6, -4.4], [6.6, -4.1],
    [-6.2, -1.2], [-2.5, -0.6], [1.2, -1.5], [4.8, -0.4], [6.8, 1.3],
    [-6.6, 2.2], [-3.2, 2.6], [0, 1.8], [3.4, 3.1], [6.2, 4.6],
    [-5.4, 5.0], [-1.8, 4.9], [1.9, 5.2], [-7.0, 4.2], [6.9, 3.6],
].map(([x, z]) => new THREE.Vector2(x, z))

/** Sofa seats in the lounge: where a person sits, which way they face, and how to get there. */
export const SOFA_SEATS: { x: number; z: number; heading: number; approach: [number, number][] }[] = [
    { x: -9.85, z: 1.73, heading: 0, approach: [[-7.4, 2.3], [-9.85, 2.3]] },
    { x: -10.95, z: 1.73, heading: 0, approach: [[-7.4, 2.55], [-10.95, 2.55], [-10.95, 2.3]] },
    { x: -9.85, z: 4.87, heading: Math.PI, approach: [[-7.4, 4.3], [-9.85, 4.3]] },
    { x: -10.95, z: 4.87, heading: Math.PI, approach: [[-7.4, 4.05], [-10.95, 4.05], [-10.95, 4.3]] },
]

/** Places to stand at the coffee bar, facing the counter. */
export const BAR_SPOTS: { x: number; z: number; heading: number }[] = [
    { x: 8.55, z: 3.75, heading: Math.atan2(1.35, 0.25) },
    { x: 8.55, z: 7.45, heading: Math.atan2(1.35, -0.25) },
]

export interface Obstacle {
    x: number
    z: number
    r: number
}

export interface Pod {
    x: number
    /** The pendant over the table (its shadow is switched on when you sit there). */
    lamp: THREE.SpotLight
    /** The interviewer's laptop, whose screen can show anything. */
    laptop: Laptop
    /** Where the interviewer's notepad lies. */
    notes: THREE.Vector3
    /** The interviewer's notepad and coffee, cleared away when a panel shares the table. */
    desk: THREE.Group
}

export interface Built {
    room: THREE.Group
    /** Things people and the first-person camera must not walk through. */
    obstacles: Obstacle[]
    /** Called every frame with elapsed seconds. */
    tick: (t: number) => void
    lights: Lights
    pods: Pod[]
}

function canvasTexture(width: number, height: number, paint: (g: CanvasRenderingContext2D) => void, repeat = 1) {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    paint(canvas.getContext("2d")!)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.repeat.set(repeat, repeat)
    texture.anisotropy = 8
    return texture
}

function rand(seed: number) {
    let s = seed
    return () => {
        s = (s * 16807) % 2147483647
        return (s - 1) / 2147483646
    }
}

/** Oak planks with grain and small colour differences between boards. */
function woodTexture() {
    const r = rand(7)
    return canvasTexture(
        1024,
        1024,
        (g) => {
            const plankH = 1024 / 8
            for (let row = 0; row < 8; row++) {
                let x = -r() * 400
                while (x < 1024) {
                    const w = 380 + r() * 300
                    const tone = 0.82 + r() * 0.2
                    g.fillStyle = `rgb(${172 * tone}, ${128 * tone}, ${88 * tone})`
                    g.fillRect(x, row * plankH, w, plankH)
                    for (let i = 0; i < 26; i++) {
                        const y = row * plankH + r() * plankH
                        g.strokeStyle = `rgba(80, 50, 28, ${0.05 + r() * 0.1})`
                        g.lineWidth = 0.6 + r() * 1.6
                        g.beginPath()
                        g.moveTo(x, y)
                        g.bezierCurveTo(x + w * 0.3, y + (r() - 0.5) * 8, x + w * 0.6, y + (r() - 0.5) * 8, x + w, y)
                        g.stroke()
                    }
                    g.fillStyle = "rgba(40, 25, 15, 0.55)"
                    g.fillRect(x, row * plankH, 2, plankH)
                    x += w
                }
                g.fillStyle = "rgba(40, 25, 15, 0.5)"
                g.fillRect(0, row * plankH, 1024, 2)
            }
        },
        5,
    )
}

/** A soft woven rug. */
function rugTexture(base: string, line: string) {
    const r = rand(3)
    return canvasTexture(512, 512, (g) => {
        g.fillStyle = base
        g.fillRect(0, 0, 512, 512)
        for (let i = 0; i < 9000; i++) {
            g.fillStyle = `rgba(255,255,255,${r() * 0.05})`
            g.fillRect(r() * 512, r() * 512, 2, 1)
        }
        g.strokeStyle = line
        g.lineWidth = 6
        g.strokeRect(28, 28, 456, 456)
        g.lineWidth = 2
        g.strokeRect(46, 46, 420, 420)
    })
}

/**
 * Static furniture is built from hundreds of small parts. Drawing each one separately (and again
 * for every shadow) costs more than the drawing itself, so parts that share a look are welded into
 * one mesh. Things that move, glow or are see-through stay separate.
 */
function mergeStatic(room: THREE.Group) {
    room.updateMatrixWorld(true)
    const inverse = room.matrixWorld.clone().invert()
    const groups = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[]; cast: boolean; receive: boolean }>()
    const merged: THREE.Mesh[] = []
    const keyOf = (m: THREE.Material) => {
        const s = m as THREE.MeshPhysicalMaterial
        if (m.type !== "MeshStandardMaterial" && m.type !== "MeshPhysicalMaterial") return null
        if (m.transparent) return null
        return [m.type, s.color?.getHexString(), s.roughness, s.metalness, s.map?.uuid ?? "", s.clearcoat ?? 0, s.side, s.emissive?.getHexString()].join("|")
    }
    room.traverse((object) => {
        const mesh = object as THREE.Mesh
        if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || Array.isArray(mesh.material) || mesh.userData.keep) return
        const key = keyOf(mesh.material)
        if (!key) return
        const full = `${key}|${mesh.castShadow}|${mesh.receiveShadow}`
        let group = groups.get(full)
        if (!group) {
            group = { material: mesh.material, geometries: [], cast: mesh.castShadow, receive: mesh.receiveShadow }
            groups.set(full, group)
        }
        let geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
        for (const name of Object.keys(geometry.attributes)) if (!["position", "normal", "uv"].includes(name)) geometry.deleteAttribute(name)
        if (!geometry.getAttribute("uv")) return
        geometry.morphAttributes = {}
        geometry.applyMatrix4(inverse.clone().multiply(mesh.matrixWorld))
        geometry = geometry.index ? geometry.toNonIndexed() : geometry
        group.geometries.push(geometry)
        merged.push(mesh)
    })
    for (const mesh of merged) mesh.removeFromParent()
    for (const group of groups.values()) {
        const geometry = mergeGeometries(group.geometries, false)
        if (!geometry) continue
        const mesh = new THREE.Mesh(geometry, group.material)
        mesh.castShadow = group.cast
        mesh.receiveShadow = group.receive
        room.add(mesh)
    }
}

const mat = (color: number, roughness = 0.8, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, ...extra })

function box(w: number, h: number, d: number, material: THREE.Material, radius = 0) {
    const geometry = radius > 0 ? new RoundedBoxGeometry(w, h, d, 3, radius) : new THREE.BoxGeometry(w, h, d)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    return mesh
}

export function chair(fabric: THREE.Material, metal: THREE.Material) {
    const group = new THREE.Group()
    const seat = box(0.5, 0.08, 0.48, fabric, 0.03)
    seat.position.y = 0.46
    const back = box(0.5, 0.48, 0.07, fabric, 0.03)
    back.position.set(0, 0.74, -0.22)
    back.rotation.x = -0.08
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.42, 12), metal)
    stem.position.y = 0.22
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.28, 0.03, 24), metal)
    base.position.y = 0.015
    for (const part of [stem, base]) {
        part.castShadow = true
        part.receiveShadow = true
    }
    group.add(seat, back, stem, base)
    return group
}

/** A single leaf: pointed, folded along the midrib and arching under its own weight. */
let leafShape: THREE.BufferGeometry | null = null
let leafLook: THREE.MeshStandardMaterial | null = null
function leafParts() {
    if (!leafShape) {
        const shape = new THREE.Shape()
        shape.moveTo(0, 0)
        shape.bezierCurveTo(0.09, 0.02, 0.115, 0.17, 0, 0.3)
        shape.bezierCurveTo(-0.115, 0.17, -0.09, 0.02, 0, 0)
        const g = new THREE.ShapeGeometry(shape, 10)
        const position = g.attributes.position as THREE.BufferAttribute
        const uv = g.attributes.uv as THREE.BufferAttribute
        for (let i = 0; i < position.count; i++) {
            const x = position.getX(i)
            const y = position.getY(i)
            uv.setXY(i, x / 0.24 + 0.5, y / 0.3)
            position.setZ(i, -1.1 * y * y + Math.abs(x) * 0.45)
        }
        g.computeVertexNormals()
        leafShape = g
        const c = document.createElement("canvas")
        c.width = 128
        c.height = 256
        const g2 = c.getContext("2d")!
        const fill = g2.createLinearGradient(0, 0, 128, 0)
        fill.addColorStop(0, "#2f5a2a")
        fill.addColorStop(0.5, "#4f8240")
        fill.addColorStop(1, "#2f5a2a")
        g2.fillStyle = fill
        g2.fillRect(0, 0, 128, 256)
        g2.strokeStyle = "rgba(200,230,170,0.55)"
        g2.lineWidth = 3
        g2.beginPath()
        g2.moveTo(64, 256)
        g2.lineTo(64, 0)
        g2.stroke()
        g2.lineWidth = 1.2
        g2.strokeStyle = "rgba(190,225,160,0.3)"
        for (let y = 230; y > 20; y -= 22) {
            for (const side of [-1, 1]) {
                g2.beginPath()
                g2.moveTo(64, y)
                g2.quadraticCurveTo(64 + side * 30, y - 14, 64 + side * 58, y - 34)
                g2.stroke()
            }
        }
        const texture = new THREE.CanvasTexture(c)
        texture.colorSpace = THREE.SRGBColorSpace
        texture.anisotropy = 8
        leafLook = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.48, side: THREE.DoubleSide })
    }
    return { geometry: leafShape, material: leafLook! }
}

/** A potted fiddle-leaf fig: one trunk, broad leaves spiralling up it on short stalks. */
function plant(r: () => number) {
    const group = new THREE.Group()
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.19, 0.5, 32), mat(0xd9d2c5, 0.7))
    pot.position.y = 0.25
    pot.castShadow = pot.receiveShadow = true
    const soil = new THREE.Mesh(new THREE.CircleGeometry(0.232, 24), mat(0x2b2118, 1))
    soil.rotation.x = -Math.PI / 2
    soil.position.y = 0.503
    const bark = mat(0x6b5a45, 0.8)
    const trunkHeight = 0.95 + r() * 0.35
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, trunkHeight, 7), bark)
    trunk.position.y = 0.47 + trunkHeight / 2
    trunk.rotation.z = (r() - 0.5) * 0.08
    trunk.castShadow = true
    group.add(pot, soil, trunk)
    const { geometry, material } = leafParts()
    const count = 22
    for (let i = 0; i < count; i++) {
        const k = i / (count - 1)
        const a = i * 2.39996 + r() * 0.3
        const y = 0.62 + k * (trunkHeight - 0.05)
        const leaf = new THREE.Mesh(geometry, material)
        leaf.position.set(Math.cos(a) * 0.03, y, Math.sin(a) * 0.03)
        leaf.rotation.order = "YXZ"
        leaf.rotation.y = -a + Math.PI / 2
        // Lower leaves lean out further; the top ones stand more upright.
        leaf.rotation.x = -(1.25 - k * 0.6 + (r() - 0.5) * 0.3)
        leaf.rotation.z = (r() - 0.5) * 0.4
        leaf.scale.setScalar(0.95 + r() * 0.4 - k * 0.2)
        leaf.castShadow = true
        leaf.receiveShadow = true
        group.add(leaf)
    }
    return group
}

/** Builds the room and everything around it. */
export function buildWorld(cast: { name: string; title: string }[]): Built {
    const room = new THREE.Group()
    const obstacles: Obstacle[] = []
    const ticks: ((t: number) => void)[] = []
    const lamps: THREE.SpotLight[] = []
    const bulbs: THREE.MeshBasicMaterial[] = []
    const pods: Pod[] = []
    const r = rand(5)
    const width = FLOOR.maxX - FLOOR.minX
    const depth = FLOOR.maxZ - FLOOR.minZ

    // The slab: wooden floor on a thick concrete base with a faint glowing edge.
    const floor = new THREE.Mesh(
        new THREE.BoxGeometry(width, 0.06, depth),
        new THREE.MeshPhysicalMaterial({ map: woodTexture(), roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35 }),
    )
    floor.position.y = -0.03
    floor.receiveShadow = true
    room.add(floor)
    const base = box(width + 0.3, 0.6, depth + 0.3, mat(0x2a2d31, 0.9))
    base.position.y = -0.36
    room.add(base)
    const edge = new THREE.Mesh(
        new THREE.BoxGeometry(width + 0.34, 0.025, depth + 0.34),
        new THREE.MeshBasicMaterial({ color: 0x55d6c2 }),
    )
    edge.position.y = -0.64
    room.add(edge)

    // Back and left walls with long windows onto space.
    const plaster = mat(0xe9e4da, 0.92)
    const frame = mat(0x2b2b2e, 0.5, { metalness: 0.6 })
    const glass = new THREE.MeshPhysicalMaterial({
        color: 0xbfd9e0,
        roughness: 0.05,
        metalness: 0,
        transparent: true,
        opacity: 0.12,
        envMapIntensity: 1.4,
        depthWrite: false,
    })
    const wallHeight = 4.2
    const sill = 0.9
    const head = 3.5
    const wall = (length: number, along: "x" | "z") => {
        const group = new THREE.Group()
        const make = (h: number, y: number) => {
            const mesh = box(along === "x" ? length : 0.25, h, along === "x" ? 0.25 : length, plaster)
            mesh.position.y = y
            group.add(mesh)
        }
        make(sill, sill / 2)
        make(wallHeight - head, (head + wallHeight) / 2)
        const panes = Math.round(length / 2.2)
        for (let i = 0; i <= panes; i++) {
            const offset = -length / 2 + (i * length) / panes
            const mullion = box(along === "x" ? 0.08 : 0.12, head - sill, along === "x" ? 0.12 : 0.08, frame)
            mullion.position.set(along === "x" ? offset : 0, (sill + head) / 2, along === "x" ? 0 : offset)
            group.add(mullion)
        }
        const pane = new THREE.Mesh(
            new THREE.PlaneGeometry(length, head - sill),
            glass,
        )
        pane.position.y = (sill + head) / 2
        if (along === "z") pane.rotation.y = Math.PI / 2
        group.add(pane)
        return group
    }
    const back = wall(width, "x")
    back.position.z = FLOOR.minZ + 0.125
    const left = wall(depth, "z")
    left.position.x = FLOOR.minX + 0.125
    room.add(back, left)

    // Five interview pods: glass partitions, a round table, two chairs and a warm pendant light.
    const fabrics = [0x34495e, 0x6b4f3a, 0x3d5a4a, 0x7a3f3f, 0x4a4566].map((c) => mat(c, 0.95))
    const metal = mat(0x8c8f94, 0.35, { metalness: 0.8 })
    const tableTop = new THREE.MeshPhysicalMaterial({ color: 0xa9a39b, roughness: 0.5, clearcoat: 0.2 })
    POD_X.forEach((x, i) => {
        const pod = new THREE.Group()
        pod.position.x = x
        const rug = new THREE.Mesh(
            new THREE.PlaneGeometry(3.4, 3.0),
            new THREE.MeshStandardMaterial({ map: rugTexture(["#3a3f4a", "#5a4637", "#33463d", "#523434", "#3e3b52"][i], "rgba(255,255,255,0.18)"), roughness: 1 }),
        )
        rug.rotation.x = -Math.PI / 2
        rug.position.set(0, 0.004, TABLE_Z)
        rug.receiveShadow = true
        pod.add(rug)
        const top = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.04, 48), tableTop)
        top.position.set(0, 0.74, TABLE_Z)
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.72, 12), metal)
        leg.position.set(0, 0.36, TABLE_Z)
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.03, 32), metal)
        foot.position.set(0, 0.015, TABLE_Z)
        for (const part of [top, leg, foot]) {
            part.castShadow = part.receiveShadow = true
            pod.add(part)
        }
        // The interviewer's chair behind the table, yours across from it.
        const theirs = chair(fabrics[i], metal)
        theirs.position.set(0, 0, INTERVIEWER_Z - 0.18)
        const yours = chair(fabrics[i], metal)
        yours.position.set(0, 0, TABLE_Z + 1.0)
        yours.rotation.y = Math.PI
        pod.add(theirs, yours)
        // A pendant over the table.
        const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 1.6, 6), frame)
        cord.position.set(0, 3.4, TABLE_Z)
        const shade = new THREE.Mesh(
            new THREE.ConeGeometry(0.26, 0.24, 32, 1, true),
            new THREE.MeshStandardMaterial({ color: 0x1d1d1f, roughness: 0.4, side: THREE.DoubleSide }),
        )
        shade.position.set(0, 2.5, TABLE_Z)
        const bulbMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffd7a0).multiplyScalar(1.6) })
        bulbs.push(bulbMaterial)
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), bulbMaterial)
        bulb.position.set(0, 2.4, TABLE_Z)
        const lamp = new THREE.SpotLight(0xffc98a, 1.6, 7, 1.0, 0.85, 1.6)
        lamp.position.set(0, 2.32, TABLE_Z)
        lamp.target.position.set(0, 0, TABLE_Z)
        lamp.castShadow = false
        lamp.shadow.mapSize.set(1024, 1024)
        lamp.shadow.bias = -0.0006
        lamp.shadow.normalBias = 0.02
        lamp.shadow.radius = 5
        lamp.shadow.camera.near = 0.5
        lamp.shadow.camera.far = 4
        lamps.push(lamp)
        pod.add(cord, shade, bulb, lamp, lamp.target)

        // On the table: the interviewer's laptop, notes and coffee; a name card and water for you.
        const surface = 0.76
        const screen = laptop(1)
        drawNotes(screen.canvas, cast[i]?.name ? `${cast[i].name}'s notes` : "Notes", i + 3)
        screen.update()
        screen.group.position.set(0.3, surface, TABLE_Z - 0.26)
        screen.group.rotation.y = Math.PI + 0.45
        const pad = notepad(i + 7)
        pad.position.set(-0.17, surface, TABLE_Z - 0.3)
        pad.rotation.y = Math.PI - 0.12
        const coffeeCup = cup(true)
        coffeeCup.position.set(-0.4, surface + 0.004, TABLE_Z - 0.12)
        coffeeCup.rotation.y = 2.2
        const wisps = steam()
        wisps.mesh.position.set(-0.4, surface + 0.095, TABLE_Z - 0.12)
        ticks.push((t) => wisps.tick(t + i * 7))
        const card = nameCard(cast[i]?.name ?? "", cast[i]?.title ?? "")
        card.position.set(-0.06, surface, TABLE_Z + 0.2)
        const water = waterGlass()
        water.position.set(0.3, surface, TABLE_Z + 0.36)
        const yourPad = notepad(i + 21)
        yourPad.position.set(-0.1, surface, TABLE_Z + 0.4)
        yourPad.rotation.y = 0.1
        const desk = new THREE.Group()
        desk.add(pad, coffeeCup, wisps.mesh)
        for (const movable of [screen.group, desk]) movable.traverse((o) => (o.userData.keep = true))
        pod.add(screen.group, desk, card, water, yourPad)
        pods.push({ x, lamp, laptop: screen, notes: new THREE.Vector3(x - 0.17, surface, TABLE_Z - 0.3), desk })
        // Glass partition to the right of each pod (the last one has the room edge).
        if (i < POD_X.length - 1) {
            const partition = new THREE.Mesh(new THREE.BoxGeometry(0.04, 2.4, POD_DEPTH - 0.4), glass)
            partition.position.set(2.4, 1.2, FLOOR.minZ + (POD_DEPTH - 0.4) / 2)
            const rail = box(0.06, 0.06, POD_DEPTH - 0.4, frame)
            rail.position.set(2.4, 2.4, FLOOR.minZ + (POD_DEPTH - 0.4) / 2)
            pod.add(partition, rail)
        }
        const leafy = plant(r)
        leafy.position.set(-1.45, 0, FLOOR.minZ + 0.55)
        pod.add(leafy)
        room.add(pod)
        obstacles.push({ x, z: TABLE_Z, r: 0.75 }, { x, z: TABLE_Z + 1.0, r: 0.35 }, { x, z: INTERVIEWER_Z - 0.18, r: 0.35 })
    })

    // Lounge, front left: two sofas facing each other over a low table, open to the floor so
    // people can walk in and sit down.
    const sofaFabric = mat(0x7d8f85, 0.95)
    const lounge = new THREE.Group()
    lounge.position.set(-10.4, 0, 3.3)
    const loungeRug = new THREE.Mesh(
        new THREE.PlaneGeometry(4.4, 5.0),
        new THREE.MeshStandardMaterial({ map: rugTexture("#c9bba5", "rgba(90,70,50,0.35)"), roughness: 1 }),
    )
    loungeRug.rotation.x = -Math.PI / 2
    loungeRug.position.y = 0.004
    loungeRug.receiveShadow = true
    lounge.add(loungeRug)
    for (const side of [-1, 1]) {
        const sofa = new THREE.Group()
        const seat = box(2.2, 0.42, 0.9, sofaFabric, 0.08)
        seat.position.y = 0.25
        const backrest = box(2.2, 0.55, 0.22, sofaFabric, 0.08)
        backrest.position.set(0, 0.62, -0.36)
        const armL = box(0.2, 0.6, 0.9, sofaFabric, 0.07)
        armL.position.set(-1.1, 0.33, 0)
        const armR = armL.clone()
        armR.position.x = 1.1
        sofa.add(seat, backrest, armL, armR)
        sofa.position.z = side * 1.7
        sofa.rotation.y = side > 0 ? Math.PI : 0
        lounge.add(sofa)
    }
    const coffee = box(1.2, 0.38, 0.65, new THREE.MeshPhysicalMaterial({ color: 0x5b3b25, roughness: 0.35, clearcoat: 0.5 }), 0.03)
    coffee.position.y = 0.19
    lounge.add(coffee)
    const magazine = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.006, 0.31), mat(0x9a3b32, 0.6))
    magazine.position.set(0.25, 0.383, 0.05)
    magazine.rotation.y = 0.4
    const loungeCup = cup(true)
    loungeCup.position.set(-0.3, 0.384, -0.1)
    lounge.add(magazine, loungeCup)
    room.add(lounge)
    obstacles.push({ x: -10.4, z: 1.6, r: 1.2 }, { x: -10.4, z: 3.3, r: 0.75 }, { x: -10.4, z: 5.0, r: 1.2 })
    const corner = plant(r)
    corner.position.set(-12.3, 0, 7.8)
    room.add(corner)

    // Coffee bar, front right.
    const counter = box(3.6, 1.05, 0.8, new THREE.MeshPhysicalMaterial({ color: 0x2e3438, roughness: 0.3, clearcoat: 0.8 }), 0.04)
    counter.position.set(10.3, 0.525, 5.6)
    counter.rotation.y = -Math.PI / 2
    const counterTop = box(3.8, 0.05, 0.95, mat(0xf1ede6, 0.3), 0.02)
    counterTop.position.set(10.3, 1.07, 5.6)
    counterTop.rotation.y = -Math.PI / 2
    const machine = box(0.5, 0.45, 0.4, mat(0xb9bcc0, 0.25, { metalness: 0.9 }), 0.04)
    machine.position.set(10.4, 1.32, 4.6)
    room.add(counter, counterTop, machine)
    for (let i = 0; i < 3; i++) {
        const stool = new THREE.Group()
        const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 24), mat(0x6b4f3a, 0.6))
        seat.position.y = 0.75
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.74, 8), metal)
        post.position.y = 0.37
        seat.castShadow = post.castShadow = true
        stool.add(seat, post)
        stool.position.set(9.4, 0, 4.6 + i * 0.9)
        room.add(stool)
    }
    obstacles.push({ x: 10.3, z: 5.6, r: 2.2 })

    // Reception desk near the open front edge.
    const desk = box(3.2, 1.05, 0.7, new THREE.MeshPhysicalMaterial({ color: 0xf2eee6, roughness: 0.4, clearcoat: 0.3 }), 0.05)
    desk.position.set(0, 0.525, 7.4)
    const deskStrip = new THREE.Mesh(
        new THREE.BoxGeometry(3.0, 0.03, 0.02),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0x55d6c2).multiplyScalar(2) }),
    )
    deskStrip.position.set(0, 0.85, 7.76)
    room.add(desk, deskStrip)
    obstacles.push({ x: 0, z: 7.4, r: 1.7 })

    // Daylight from a distant star, with soft shadows across the floor.
    const sun = new THREE.DirectionalLight(0xfff1e0, 2.2)
    sun.position.set(14, 22, 12)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    const s = sun.shadow.camera
    s.left = -16
    s.right = 16
    s.top = 14
    s.bottom = -14
    s.near = 5
    s.far = 60
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.03
    sun.shadow.radius = 4
    room.add(sun, sun.target)
    const fill = new THREE.HemisphereLight(0x9fb8d8, 0x3a2e25, 0.35)
    room.add(fill)

    mergeStatic(room)

    return {
        room,
        obstacles,
        tick: (t) => {
            for (const tick of ticks) tick(t)
        },
        lights: { sun, fill, lamps, bulbs },
        pods,
    }
}
