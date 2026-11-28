// Prints what an FBX holds: meshes, materials and their textures, bones, blendshapes, clips.
// Usage: node tools/inspect-fbx.mjs path/to/file.fbx

import { readFileSync } from "node:fs"
import * as THREE from "../web/node_modules/three/build/three.module.js"
import { FBXLoader } from "../web/node_modules/three/examples/jsm/loaders/FBXLoader.js"

// No images in Node: record texture names instead of loading them.
const seen = []
THREE.TextureLoader.prototype.load = function (url) {
    seen.push(url)
    const texture = new THREE.Texture()
    texture.name = url
    return texture
}

const file = process.argv[2]
const buffer = readFileSync(file)
const loader = new FBXLoader()
const root = loader.parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), "")

const bones = []
root.traverse((o) => {
    if (o.isBone) bones.push(o.name)
})
console.log("bones", bones.length, bones.slice(0, 80).join(", "))
root.traverse((o) => {
    if (!o.isMesh) return
    const materials = Array.isArray(o.material) ? o.material : [o.material]
    console.log(
        "mesh",
        o.name,
        o.isSkinnedMesh ? "skinned" : "",
        "verts",
        o.geometry.attributes.position.count,
        "materials",
        materials.map((m) => `${m.name}[${m.type}] map=${m.map?.name ?? "-"} normal=${m.normalMap?.name ?? "-"} alpha=${m.alphaMap?.name ?? "-"} transparent=${m.transparent}`).join(" | "),
    )
    if (o.morphTargetDictionary) console.log("  morphs", Object.keys(o.morphTargetDictionary).length, Object.keys(o.morphTargetDictionary).join(", "))
})
const box = new THREE.Box3().setFromObject(root)
console.log("size", box.getSize(new THREE.Vector3()).toArray().map((v) => v.toFixed(1)).join(" "), "root scale", root.scale.toArray())
for (const clip of root.animations) {
    console.log("clip", clip.name, clip.duration.toFixed(2), "tracks", clip.tracks.length, clip.tracks.slice(0, 6).map((t) => t.name).join(", "))
}
console.log("textures", [...new Set(seen)].join(", "))
