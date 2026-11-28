// Packs each Rocketbox person (FBX) into one small binary file the browser can use as it is.
//
// The FBX files are slow to open in a browser: every interviewer carries 175 face shapes stored for
// all 27,000 vertices (about 56 MB once decoded), and the mesh repeats every vertex once per
// triangle. This tool:
//   - splits each person into body, head and hair meshes (one material each),
//   - welds repeated vertices (about 4x fewer to skin and draw),
//   - keeps only the face shapes the app uses (visemes + the ARKit set), stored sparsely, on the
//     meshes they actually move,
//   - quantizes normals, texture coordinates and skin weights,
//   - marks how much each hair vertex may sway (long hair moves, short hair and beards do not).
//
// Usage: node tools/pack-people.mjs <dir with one folder per body> <web/public/people>
// Each source folder holds the body's .fbx; the target folder already holds its textures and
// manifest.json (made by tools/convert-textures.py). Writes <body>.evp next to the textures and
// adds "pack" to the manifest.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as THREE from "../web/node_modules/three/build/three.module.js"
import { FBXLoader } from "../web/node_modules/three/examples/jsm/loaders/FBXLoader.js"
import { mergeVertices } from "../web/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js"

// No images in Node: textures are attached in the browser by material name.
THREE.TextureLoader.prototype.load = () => new THREE.Texture()

const [source, target] = process.argv.slice(2)
const KEEP_MORPH = /^(AA_VI_\d\d_|AK_\d\d_)/

class Blob {
    chunks = []
    length = 0
    add(typed) {
        const pad = (4 - (this.length % 4)) % 4
        if (pad) this.push(new Uint8Array(pad))
        const offset = this.length
        this.push(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength))
        return offset
    }
    push(bytes) {
        this.chunks.push(bytes)
        this.length += bytes.byteLength
    }
}

function partGeometry(geometry, materialIndex, morphNames) {
    const triangles = geometry.groups.filter((g) => g.materialIndex === materialIndex)
    const count = triangles.reduce((n, g) => n + g.count, 0)
    const out = new THREE.BufferGeometry()
    const copy = (attribute) => {
        const size = attribute.itemSize
        const array = new Float32Array(count * size)
        let at = 0
        for (const g of triangles) {
            for (let i = g.start; i < g.start + g.count; i++) {
                for (let k = 0; k < size; k++) array[at++] = attribute.array[i * size + k]
            }
        }
        return new THREE.BufferAttribute(array, size)
    }
    for (const name of ["position", "normal", "uv", "skinIndex", "skinWeight"]) out.setAttribute(name, copy(geometry.attributes[name]))
    out.morphAttributes.position = []
    for (const { name, attribute } of morphNames) {
        const morph = copy(attribute)
        let moved = false
        for (let i = 0; i < morph.array.length && !moved; i++) moved = Math.abs(morph.array[i]) > 1e-3
        if (!moved) continue
        morph.name = name
        out.morphAttributes.position.push(morph)
    }
    out.morphTargetsRelative = true
    return mergeVertices(out, 1e-4)
}

function packBody(fbxPath, texturesDir, textures) {
    const buffer = readFileSync(fbxPath)
    const root = new FBXLoader().parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), "")
    root.updateMatrixWorld(true)
    let skinned = null
    root.traverse((o) => {
        if (o.isSkinnedMesh && !skinned) skinned = o
    })
    if (!skinned) throw new Error(`No skinned mesh in ${fbxPath}`)

    // Every node except the mesh, in parent-first order.
    const nodes = []
    const indexOf = new Map()
    root.traverse((o) => {
        if (o === skinned) return
        indexOf.set(o, nodes.length)
        nodes.push({
            name: o.name,
            type: o.isBone ? "Bone" : "Group",
            parent: o.parent ? (indexOf.get(o.parent) ?? -1) : -1,
            p: o.position.toArray(),
            q: o.quaternion.toArray(),
            s: o.scale.toArray(),
        })
    })

    const blob = new Blob()
    const geometry = skinned.geometry
    const morphNames = (geometry.morphAttributes.position ?? [])
        .map((attribute, i) => ({ name: (attribute.name || Object.keys(skinned.morphTargetDictionary)[i]).replace(/^.*\./, ""), attribute }))
        .filter(({ name }) => KEEP_MORPH.test(name))
    const materials = Array.isArray(skinned.material) ? skinned.material : [skinned.material]

    // Where the eyes and head are, in the same (bind pose, world) space as the vertices.
    const worldOf = (name) => root.getObjectByName(name)?.getWorldPosition(new THREE.Vector3())
    const eye = worldOf("Bip01_LEye") ?? worldOf("Bip01_Head")
    const headAt = worldOf("Bip01_Head")

    const inverses = new Float32Array(skinned.skeleton.boneInverses.length * 16)
    skinned.skeleton.boneInverses.forEach((m, i) => inverses.set(m.elements, i * 16))
    const skeleton = {
        bones: skinned.skeleton.bones.map((b) => indexOf.get(b)),
        inverses: blob.add(inverses),
        bindMatrix: skinned.bindMatrix.elements.slice(),
    }

    const meshes = []
    let swayLength = 0
    materials.forEach((material, materialIndex) => {
        const lower = material.name.toLowerCase()
        const part = lower.includes("glasses") ? "glasses" : lower.includes("opacity") ? "hair" : lower.includes("head") ? "head" : "body"
        const g = partGeometry(geometry, materialIndex, morphNames)
        const n = g.attributes.position.count
        const position = new Float32Array(g.attributes.position.array)
        const normal = new Int8Array(n * 3)
        const v = new THREE.Vector3()
        for (let i = 0; i < n; i++) {
            v.fromBufferAttribute(g.attributes.normal, i).normalize()
            normal[i * 3] = Math.round(v.x * 127)
            normal[i * 3 + 1] = Math.round(v.y * 127)
            normal[i * 3 + 2] = Math.round(v.z * 127)
        }
        const uvIn = g.attributes.uv.array
        const uvInRange = uvIn.every((u) => u >= 0 && u <= 1)
        const uv = uvInRange ? Uint16Array.from(uvIn, (u) => Math.round(u * 65535)) : new Float32Array(uvIn)
        const skinIndex = new Uint8Array(n * 4)
        const skinWeight = new Uint8Array(n * 4)
        for (let i = 0; i < n; i++) {
            let sum = 0
            for (let k = 0; k < 4; k++) sum += g.attributes.skinWeight.array[i * 4 + k]
            let total = 0
            let largest = 0
            for (let k = 0; k < 4; k++) {
                skinIndex[i * 4 + k] = g.attributes.skinIndex.array[i * 4 + k]
                const w = Math.round((g.attributes.skinWeight.array[i * 4 + k] / (sum || 1)) * 255)
                skinWeight[i * 4 + k] = w
                total += w
                if (w > skinWeight[i * 4 + largest]) largest = k
            }
            skinWeight[i * 4 + largest] += 255 - total
        }
        const index = g.index.count < 65536 ? Uint16Array.from(g.index.array) : Uint32Array.from(g.index.array)

        // Hair below the eyes sways a little; beards (in front of the face) and lashes do not.
        let sway = null
        if (part === "hair") {
            sway = new Uint8Array(n)
            const world = new THREE.Vector3()
            let deepest = 0
            for (let i = 0; i < n; i++) {
                world.fromBufferAttribute(g.attributes.position, i).applyMatrix4(skinned.matrixWorld)
                const drop = eye.y - 4 - world.y
                const face = world.z - headAt.z > 3 && Math.abs(world.x - headAt.x) < 8
                const w = face ? 0 : THREE.MathUtils.clamp(drop / 22, 0, 1)
                sway[i] = Math.round(w * 255)
                if (w > 0) deepest = Math.max(deepest, drop + 4)
            }
            if (deepest < 14) sway.fill(0)
            else swayLength = Math.round(deepest)
        }

        const morphs = (g.morphAttributes.position ?? []).map((morph) => {
            const moved = []
            let largest = 0
            for (let i = 0; i < n; i++) {
                const x = morph.getX(i)
                const y = morph.getY(i)
                const z = morph.getZ(i)
                const m = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
                if (m > 1e-3) {
                    moved.push(i)
                    largest = Math.max(largest, m)
                }
            }
            const scale = largest / 32767
            const indices = (n < 65536 ? Uint16Array : Uint32Array).from(moved)
            const deltas = new Int16Array(moved.length * 3)
            moved.forEach((i, k) => {
                deltas[k * 3] = Math.round(morph.getX(i) / scale)
                deltas[k * 3 + 1] = Math.round(morph.getY(i) / scale)
                deltas[k * 3 + 2] = Math.round(morph.getZ(i) / scale)
            })
            return { name: morph.name, count: moved.length, scale, indices: blob.add(indices), deltas: blob.add(deltas) }
        })

        const stem = material.name
        const find = (suffix) => textures.find((t) => t.replace(/\.\w+$/, "") === `${stem}_${suffix}`) ?? null
        meshes.push({
            name: `${skinned.name}_${part}`,
            part,
            material: stem,
            textures: { map: find("color"), normalMap: find("normal") },
            count: n,
            attributes: {
                position: blob.add(position),
                normal: blob.add(normal),
                uv: { offset: blob.add(uv), type: uvInRange ? "u16" : "f32" },
                skinIndex: blob.add(skinIndex),
                skinWeight: blob.add(skinWeight),
                ...(sway ? { sway: blob.add(sway) } : {}),
            },
            index: { offset: blob.add(index), count: index.length, type: index instanceof Uint16Array ? "u16" : "u32" },
            morphs,
        })
    })

    const mesh = {
        parent: indexOf.get(skinned.parent),
        p: skinned.position.toArray(),
        q: skinned.quaternion.toArray(),
        s: skinned.scale.toArray(),
    }
    const header = { version: 1, nodes, mesh, skeleton, meshes, swayLength, eye: eye.toArray() }
    const json = new TextEncoder().encode(JSON.stringify(header))
    const jsonPadded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(0x20)
    jsonPadded.set(json)
    const head = new Uint32Array([0x31505645, jsonPadded.length]) // "EVP1", header length
    const out = new Uint8Array(8 + jsonPadded.length + blob.length)
    out.set(new Uint8Array(head.buffer), 0)
    out.set(jsonPadded, 8)
    let at = 8 + jsonPadded.length
    for (const chunk of blob.chunks) {
        out.set(chunk, at)
        at += chunk.byteLength
    }
    const verts = meshes.map((m) => `${m.part} ${m.count}v ${m.morphs.length}m`).join(", ")
    return { bytes: out, summary: `${verts}; sway ${swayLength} cm` }
}

const manifestPath = join(target, "manifest.json")
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
for (const body of readdirSync(source)) {
    const dir = join(source, body)
    const fbx = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith(".fbx")) : null
    if (!fbx || !manifest[body]) continue
    const { bytes, summary } = packBody(join(dir, fbx), join(target, body), manifest[body].textures)
    const file = `${body}.evp`
    writeFileSync(join(target, body, file), bytes)
    manifest[body] = { pack: file, facial: fbx.includes("_facial"), textures: manifest[body].textures }
    console.log(body, `${Math.round(bytes.length / 1024)} KB`, summary)
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
