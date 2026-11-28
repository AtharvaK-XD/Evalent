// Loads the people, their animations and the space around the floor, once, and shares them.
//
// People are Microsoft Rocketbox avatars (MIT licence), packed by tools/pack-people.mjs into one
// small binary file each (.evp): body, head and hair meshes with welded vertices, quantized
// attributes and only the face shapes the app uses. Animations are Rocketbox's own Biped clips,
// packed by tools/convert-animations.mjs (.clip), so they play on every body without retargeting.
// Nothing here parses FBX or JSON at run time, and images are decoded off the main thread.

import * as THREE from "three"
import { skinMaterial, hairMaterial, clothMaterial, glassesMaterial } from "./materials"

export type Gender = "f" | "m"
export type Part = "body" | "head" | "hair" | "glasses"

interface ManifestEntry {
    pack: string
    facial: boolean
    textures: string[]
}
type Manifest = Record<string, ManifestEntry>

interface PackMesh {
    name: string
    part: Part
    material: string
    textures: { map: string | null; normalMap: string | null }
    count: number
    attributes: {
        position: number
        normal: number
        uv: { offset: number; type: "u16" | "f32" }
        skinIndex: number
        skinWeight: number
        sway?: number
    }
    index: { offset: number; count: number; type: "u16" | "u32" }
    morphs: { name: string; count: number; scale: number; indices: number; deltas: number }[]
}

interface PackHeader {
    nodes: { name: string; type: "Bone" | "Group"; parent: number; p: number[]; q: number[]; s: number[] }[]
    mesh: { parent: number; p: number[]; q: number[]; s: number[] }
    skeleton: { bones: number[]; inverses: number; bindMatrix: number[] }
    meshes: PackMesh[]
    swayLength: number
    eye: number[]
}

/** A loaded person: geometry and materials shared by every copy of them on the floor. */
export interface BodyTemplate {
    body: string
    facial: boolean
    header: PackHeader
    geometries: THREE.BufferGeometry[]
    materials: THREE.MeshPhysicalMaterial[]
    inverses: THREE.Matrix4[]
    bindMatrix: THREE.Matrix4
    /** How far long hair hangs below the eyes, in cm (0 for short hair). */
    swayLength: number
}

/** One copy of a person, ready to add to the scene. */
export interface BodyInstance {
    root: THREE.Group
    meshes: THREE.SkinnedMesh[]
    hair: THREE.SkinnedMesh | null
    skeleton: THREE.Skeleton
}

export interface Space {
    sky: THREE.Texture
    moon: THREE.Texture
    moonBump: THREE.Texture
}

let manifest: Promise<Manifest> | null = null
const templates = new Map<string, Promise<BodyTemplate>>()
const clipCache = new Map<string, Promise<THREE.AnimationClip>>()
const clipInfo = new Map<string, { speed?: number }>()
const textureCache = new Map<string, Promise<THREE.Texture>>()
let space: Promise<Space> | null = null

function getManifest() {
    manifest ??= fetch("/people/manifest.json").then((r) => {
        if (!r.ok) throw new Error("The people have not been installed (web/public/people is missing).")
        return r.json() as Promise<Manifest>
    })
    return manifest
}

async function fetchBuffer(url: string) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} did not load (${response.status})`)
    return response.arrayBuffer()
}

function readHeader<T>(buffer: ArrayBuffer, magic: number): { header: T; base: number } {
    const view = new DataView(buffer)
    if (view.getUint32(0, true) !== magic) throw new Error("Not an Evalent asset file")
    const length = view.getUint32(4, true)
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length))) as T
    return { header, base: 8 + length }
}

/** Decodes an image off the main thread. */
export function loadTexture(url: string, color: boolean): Promise<THREE.Texture> {
    const key = `${url}|${color}`
    let loading = textureCache.get(key)
    if (!loading) {
        loading = (async () => {
            const blob = await (await fetch(url)).blob()
            const bitmap = await createImageBitmap(blob, {
                imageOrientation: "flipY",
                premultiplyAlpha: "none",
                colorSpaceConversion: "none",
            })
            const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement)
            texture.flipY = false
            texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace
            texture.anisotropy = 8
            texture.generateMipmaps = true
            texture.minFilter = THREE.LinearMipmapLinearFilter
            texture.needsUpdate = true
            return texture
        })()
        textureCache.set(key, loading)
        loading.catch(() => textureCache.delete(key))
    }
    return loading
}

function buildGeometry(buffer: ArrayBuffer, base: number, mesh: PackMesh) {
    const n = mesh.count
    const at = (offset: number) => base + offset
    const g = new THREE.BufferGeometry()
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buffer, at(mesh.attributes.position), n * 3), 3))
    g.setAttribute("normal", new THREE.BufferAttribute(new Int8Array(buffer, at(mesh.attributes.normal), n * 3), 3, true))
    const uv = mesh.attributes.uv
    g.setAttribute(
        "uv",
        uv.type === "u16"
            ? new THREE.BufferAttribute(new Uint16Array(buffer, at(uv.offset), n * 2), 2, true)
            : new THREE.BufferAttribute(new Float32Array(buffer, at(uv.offset), n * 2), 2),
    )
    g.setAttribute("skinIndex", new THREE.BufferAttribute(new Uint8Array(buffer, at(mesh.attributes.skinIndex), n * 4), 4))
    g.setAttribute("skinWeight", new THREE.BufferAttribute(new Uint8Array(buffer, at(mesh.attributes.skinWeight), n * 4), 4, true))
    if (mesh.attributes.sway !== undefined) {
        g.setAttribute("sway", new THREE.BufferAttribute(new Uint8Array(buffer, at(mesh.attributes.sway), n), 1, true))
    }
    const index = mesh.index
    g.setIndex(
        new THREE.BufferAttribute(
            index.type === "u16" ? new Uint16Array(buffer, at(index.offset), index.count) : new Uint32Array(buffer, at(index.offset), index.count),
            1,
        ),
    )
    if (mesh.morphs.length) {
        g.morphAttributes.position = mesh.morphs.map((morph) => {
            const dense = new Float32Array(n * 3)
            const Indices = n < 65536 ? Uint16Array : Uint32Array
            const indices = new Indices(buffer, at(morph.indices), morph.count)
            const deltas = new Int16Array(buffer, at(morph.deltas), morph.count * 3)
            for (let k = 0; k < morph.count; k++) {
                const i = indices[k] * 3
                dense[i] = deltas[k * 3] * morph.scale
                dense[i + 1] = deltas[k * 3 + 1] * morph.scale
                dense[i + 2] = deltas[k * 3 + 2] * morph.scale
            }
            const attribute = new THREE.BufferAttribute(dense, 3)
            attribute.name = morph.name
            return attribute
        })
        g.morphTargetsRelative = true
    }
    g.name = mesh.name
    return g
}

/** A person's meshes and materials, loaded once. */
export function loadBody(body: string, quality: { textureScale: number } = { textureScale: 1 }): Promise<BodyTemplate> {
    let loading = templates.get(body)
    if (!loading) {
        loading = getManifest().then(async (all) => {
            const entry = all[body]
            if (!entry?.pack) throw new Error(`Unknown person ${body}`)
            const buffer = await fetchBuffer(`/people/${body}/${entry.pack}`)
            const { header, base } = readHeader<PackHeader>(buffer, 0x31505645)
            const geometries = header.meshes.map((mesh) => buildGeometry(buffer, base, mesh))
            const url = (file: string | null) => (file ? `/people/${body}/${file}` : null)
            const materials = await Promise.all(
                header.meshes.map(async (mesh) => {
                    const [map, normalMap] = await Promise.all([
                        mesh.textures.map ? loadTexture(url(mesh.textures.map)!, true) : null,
                        mesh.textures.normalMap ? loadTexture(url(mesh.textures.normalMap)!, false) : null,
                    ])
                    const options = { name: mesh.material, map, normalMap, textureScale: quality.textureScale }
                    if (mesh.part === "head") return skinMaterial(options)
                    if (mesh.part === "hair") return hairMaterial(options)
                    if (mesh.part === "glasses") return glassesMaterial(options)
                    return clothMaterial(options)
                }),
            )
            const inverses: THREE.Matrix4[] = []
            const raw = new Float32Array(buffer, base + header.skeleton.inverses, header.skeleton.bones.length * 16)
            for (let i = 0; i < header.skeleton.bones.length; i++) inverses.push(new THREE.Matrix4().fromArray(raw, i * 16))
            return {
                body,
                facial: entry.facial,
                header,
                geometries,
                materials,
                inverses,
                bindMatrix: new THREE.Matrix4().fromArray(header.skeleton.bindMatrix),
                swayLength: header.swayLength,
            }
        })
        templates.set(body, loading)
        loading.catch(() => templates.delete(body))
    }
    return loading
}

/** Builds a fresh skeleton for one copy of a person; meshes share the template's geometry. */
export function instantiate(template: BodyTemplate): BodyInstance {
    const { header } = template
    const nodes = header.nodes.map((n) => {
        const node = n.type === "Bone" ? new THREE.Bone() : new THREE.Group()
        node.name = n.name
        node.position.fromArray(n.p)
        node.quaternion.fromArray(n.q)
        node.scale.fromArray(n.s)
        return node
    })
    header.nodes.forEach((n, i) => {
        if (n.parent >= 0) nodes[n.parent].add(nodes[i])
    })
    const root = nodes[0] as THREE.Group
    const bones = header.skeleton.bones.map((i) => nodes[i] as THREE.Bone)
    const skeleton = new THREE.Skeleton(bones, template.inverses)
    let hair: THREE.SkinnedMesh | null = null
    const meshes = template.geometries.map((geometry, i) => {
        const part = header.meshes[i].part
        // Hair gets its own material so its sway can differ from anyone else's.
        const material = part === "hair" && geometry.getAttribute("sway") ? template.materials[i].clone() : template.materials[i]
        const mesh = new THREE.SkinnedMesh(geometry, material)
        mesh.name = header.meshes[i].name
        mesh.position.fromArray(header.mesh.p)
        mesh.quaternion.fromArray(header.mesh.q)
        mesh.scale.fromArray(header.mesh.s)
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.frustumCulled = false
        if (part === "hair" && geometry.getAttribute("sway")) hair = mesh
        nodes[header.mesh.parent].add(mesh)
        return mesh
    })
    root.updateMatrixWorld(true)
    for (const mesh of meshes) mesh.bind(skeleton, template.bindMatrix)
    return { root, meshes, hair, skeleton }
}

/** Every texture a group of objects uses, to upload ahead of time. */
export function texturesOf(object: THREE.Object3D) {
    const found = new Set<THREE.Texture>()
    object.traverse((o) => {
        const mesh = o as THREE.Mesh
        if (!mesh.isMesh) return
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) found.add(value)
        }
    })
    return [...found]
}

/** One animation clip for one body type, loaded the first time someone needs it. */
export function loadClip(gender: Gender, name: string): Promise<THREE.AnimationClip> {
    const key = `${gender}_${name}`
    let loading = clipCache.get(key)
    if (!loading) {
        loading = fetchBuffer(`/people/anim/${key}.clip`).then((buffer) => {
            const { header, base } = readHeader<{
                name: string
                duration: number
                fps: number
                frames: number
                speed?: number
                tracks: { bone: string; kind: "q" | "p"; frames: number; offset: number }[]
            }>(buffer, 0x31435645)
            clipInfo.set(key, { speed: header.speed })
            const timesFor = new Map<number, Float32Array>()
            const times = (frames: number) => {
                let t = timesFor.get(frames)
                if (!t) {
                    t = Float32Array.from({ length: frames }, (_, i) => Math.min(header.duration, i / header.fps))
                    timesFor.set(frames, t)
                }
                return t
            }
            const tracks = header.tracks.map((track) => {
                if (track.kind === "q") {
                    const raw = new Int16Array(buffer, base + track.offset, track.frames * 4)
                    const values = Float32Array.from(raw, (v) => v / 32767)
                    return new THREE.QuaternionKeyframeTrack(`${track.bone}.quaternion`, times(track.frames), values)
                }
                const values = new Float32Array(buffer, base + track.offset, track.frames * 3).slice()
                return new THREE.VectorKeyframeTrack(`${track.bone}.position`, times(track.frames), values)
            })
            return new THREE.AnimationClip(name, header.duration, tracks)
        })
        clipCache.set(key, loading)
        loading.catch(() => clipCache.delete(key))
    }
    return loading
}

/** How fast a walk clip moves its feet, in metres per second, if known. */
export function walkSpeed(gender: Gender, name: string): number | undefined {
    return clipInfo.get(`${gender}_${name}`)?.speed
}

export function loadSpace(): Promise<Space> {
    space ??= (async () => {
        const [sky, moon, moonBump] = await Promise.all([
            loadTexture("/space/milkyway.jpg", true),
            loadTexture("/space/moon_color.jpg", true),
            loadTexture("/space/moon_height.png", false),
        ])
        sky.mapping = THREE.EquirectangularReflectionMapping
        sky.generateMipmaps = false
        sky.minFilter = THREE.LinearFilter
        return { sky, moon, moonBump }
    })()
    return space
}
