// People on the floor: candidates who wander, chat in twos and threes, take calls, read their notes,
// get coffee and sit on the sofa, and the five interviewers at their tables. Each is a Rocketbox
// avatar playing Rocketbox's motion-captured clips, blended smoothly; on top of that, code adds the
// things capture can't know: where to look (with small eye darts), nods, talking gestures, a living
// face, hair that swings with momentum, and things in their hands.

import * as THREE from "three"
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js"
import type { FaceDriver } from "../call/faceDriver"
import { instantiate, loadBody, loadClip, type BodyInstance, type Gender } from "./assets"
import { BAR_SPOTS, SOFA_SEATS, WALK, WAYPOINTS, type Obstacle } from "./build"
import { FaceRig, type Mood } from "./face"
import { attachSway, outfitMaterial } from "./materials"
import { cup, folder, phone } from "./props"

export interface PersonSpec {
    body: string
    gender: Gender
}

export type Role = "interviewer" | "walker"

const WALKS: Record<string, number> = {
    walk_neutral_01: 1.2,
    walk_neutral_02: 1.25,
    walk_stroll_01: 1.05,
    walk_slow_01: 0.85,
}
const SEATED_BASES = ["sit_table_idle_neutral_01", "sit_table_idle_neutral_02", "sit_table_breathe_01"]
/** The calm, front-facing sitting animation used while someone is sitting with you. */
const ATTENTIVE_BASE = "sit_table_breathe_01"
const SEATED_FIDGETS = ["sit_table_idle_touch_face", "sit_table_idle_look_around", "sit_table_gestic_shrug_01", "sit_table_gestic_shrug_02"]
const TALK_GESTURES = ["gestic_talk_neutral_01", "gestic_talk_neutral_02", "gestic_talk_relaxed_01"]
const STANDING_IDLES = ["idle_neutral_01", "idle_neutral_02", "idle_neutral_03", "idle_breathe_01"]
/** Bones a talking gesture may move while someone stays seated. */
const GESTURE_BONES = /Clavicle|UpperArm|Forearm|Hand|Finger|Spine2/

/** Short exchanges people have while passing time on the floor. */
const CHATS: string[][] = [
    ["How did yours go?", "Better than I thought. They went deep on caching.", "Same with me, honestly."],
    ["Is the two o'clock still on?", "Moved to half past.", "Good, I need a coffee first."],
    ["Did you get the system design round?", "Yes, a feed. I ran out of time on the cache.", "Classic."],
    ["The coffee machine's fixed, by the way.", "Finally.", "Oat milk's back too."],
    ["Who are you seeing?", "Arjun. Apparently he asks what breaks first.", "Good luck."],
    ["I froze on the first question.", "Everyone does. Did you get going again?", "Eventually, yes."],
    ["Are you here for the frontend role?", "Data analyst. You?", "AI engineer."],
    ["Sofia asked me to explain it like I was twelve.", "Did it work?", "Surprisingly well."],
    ["Do they give feedback?", "A full report, a score for every answer.", "That's actually useful."],
    ["Lovely view today.", "You never get used to it.", "No, you don't."],
    ["Did you see the moon come up earlier?", "Over the left windows, yes.", "Unreal.", "Right? Every time."],
    ["What's Marcus like?", "Precise. He'll ask how you measured it.", "Noted. Numbers ready."],
]

/**
 * How each prop sits in the right hand. In every Rocketbox hand bone the fingers point along +X,
 * the palm faces +Y and the thumb lies toward +Z; `x` and `y` say where the prop's own x and y axes
 * point in that space (its z follows), and `at` is its centre in centimetres.
 */
const GRIPS = {
    phone: { bone: "Bip01_R_Hand", at: [7, 2.2, 0.5], x: [0, 0, 1], y: [1, 0, 0] },
    cup: { bone: "Bip01_R_Hand", at: [8.5, 1.0, 5.2], x: [1, 0, 0], y: [0, 0, 1] },
    folder: { bone: "Bip01_R_Hand", at: [9, 1.8, -5], x: [1, 0, 0], y: [0, 0, -1] },
} as const
export type PropName = keyof typeof GRIPS

let blobTexture: THREE.Texture | null = null
function contactShadow(size: number) {
    if (!blobTexture) {
        const c = document.createElement("canvas")
        c.width = c.height = 128
        const g = c.getContext("2d")!
        const gradient = g.createRadialGradient(64, 64, 0, 64, 64, 64)
        gradient.addColorStop(0, "rgba(0,0,0,0.55)")
        gradient.addColorStop(0.45, "rgba(0,0,0,0.28)")
        gradient.addColorStop(1, "rgba(0,0,0,0)")
        g.fillStyle = gradient
        g.fillRect(0, 0, 128, 128)
        blobTexture = new THREE.CanvasTexture(c)
    }
    const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(size, size),
        new THREE.MeshBasicMaterial({ map: blobTexture, transparent: true, depthWrite: false, opacity: 0.8 }),
    )
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = 0.006
    mesh.renderOrder = 1
    return mesh
}

interface Aim {
    bone: THREE.Object3D
    /** The bone's forward direction in its own space. */
    forward: THREE.Vector3
    max: number
    weight: number
    eye: boolean
}

interface Layer {
    action: THREE.AnimationAction
    weight: number
    target: number
    additive: boolean
}

const q1 = new THREE.Quaternion()
const q2 = new THREE.Quaternion()
const q3 = new THREE.Quaternion()
const v1 = new THREE.Vector3()
const v2 = new THREE.Vector3()
const v3 = new THREE.Vector3()
const m3 = new THREE.Matrix3()

export class Person {
    readonly root = new THREE.Group()
    readonly ready: Promise<void>
    private instance: BodyInstance | null = null
    private mixer: THREE.AnimationMixer | null = null
    private clips = new Map<string, THREE.AnimationClip>()
    private additive = new Map<string, THREE.AnimationClip>()
    private layers = new Map<string, Layer>()
    /** The looping animation wanted, and the one currently in charge (its clip has loaded). */
    private baseName: string
    private activeBase: string
    private once: { name: string; until: number } | null = null
    /** How quickly the layers cross-fade, set by whoever last changed the animation. */
    private fadeRate = 3
    /** Bones the app turns after animation (eyes, neck, head), with the pose the animation gave them. */
    private posed: { bone: THREE.Object3D; rest: THREE.Quaternion }[] = []
    private heading = 0
    private rig: FaceRig | null = null
    private aims: Aim[] = []
    private aimWeight = 0
    private headTarget = new THREE.Vector3()
    private eyeTarget = new THREE.Vector3()
    private saccade = new THREE.Vector3()
    private nextSaccade = 0
    /** 0..1: how fully the head follows (1 while someone is sitting with them). */
    private attention = 0
    private bubble: CSS2DObject
    private bubbleText: HTMLDivElement
    private bubbleUntil = 0
    private nods: { start: number; size: number; length: number }[] = []
    private tilt = 0
    private tiltWanted = 0
    private head: THREE.Object3D | null = null
    private sway: { offset: { value: THREE.Vector3 }; mesh: THREE.SkinnedMesh; x: THREE.Vector3; v: THREE.Vector3; last: THREE.Vector3 | null; lastV: THREE.Vector3; scale: number } | null = null
    private held: THREE.Object3D | null = null
    private talkName = TALK_GESTURES[0]
    private wasSpeaking = false
    private nextFidget = 6 + Math.random() * 10
    private nextBase = 25 + Math.random() * 20
    private started = false
    /** The scene time of the last update. */
    private now = 0
    private shadow: THREE.Mesh
    /** Clothing meshes, their own materials, and recoloured copies (see setOutfit). */
    private clothes: THREE.SkinnedMesh[] = []
    private ownMaterials = new Map<THREE.Mesh, THREE.Material>()
    private recoloured = new Map<THREE.Mesh, THREE.MeshPhysicalMaterial>()
    private outfit: THREE.ColorRepresentation | null = null
    /** Where the person looks (world space); null to look ahead. */
    lookAt: THREE.Vector3 | null = null
    /** Drives the lips while this person speaks. */
    voice: FaceDriver | null = null
    speaking = false
    /** Interviewers: someone is sitting with them, so they keep still and attentive. */
    engaged = false
    /** Walkers: current speed (m/s), and the walk they use. */
    speed = 0
    readonly walk: string
    readonly walkSpeed: number

    constructor(
        readonly spec: PersonSpec,
        readonly seed: number,
        readonly role: Role,
        private prepare?: (object: THREE.Object3D) => Promise<void>,
    ) {
        const walks = Object.keys(WALKS)
        this.walk = walks[seed % walks.length]
        this.walkSpeed = WALKS[this.walk]
        this.baseName = role === "interviewer" ? SEATED_BASES[seed % SEATED_BASES.length] : STANDING_IDLES[seed % STANDING_IDLES.length]
        this.activeBase = this.baseName
        this.bubbleText = document.createElement("div")
        this.bubbleText.className = "world-bubble"
        this.bubble = new CSS2DObject(this.bubbleText)
        this.bubble.position.y = 2.0
        this.bubble.visible = false
        this.root.add(this.bubble)
        this.shadow = contactShadow(role === "interviewer" ? 1.0 : 0.8)
        this.shadow.visible = false
        this.root.add(this.shadow)
        this.ready = this.load()
    }

    private async load() {
        const template = await loadBody(this.spec.body)
        const instance = instantiate(template)
        const body = instance.root
        body.scale.setScalar(0.01) // centimetres to metres
        this.instance = instance
        this.clothes = instance.meshes.filter((_, i) => template.header.meshes[i].part === "body")
        if (this.outfit !== null) this.applyOutfit()
        this.setupAims(body)
        this.mixer = new THREE.AnimationMixer(body)
        await this.ensure(this.baseName)
        if (this.role === "walker") await this.ensure(this.walk)
        const base = this.layer(this.baseName)!
        base.weight = base.target = 1
        // Full weight from the first frame, or the person would show their bind pose (a T) until updated.
        base.action.setEffectiveWeight(1)
        base.action.play()
        base.action.time = (this.seed * 1.37) % base.action.getClip().duration
        this.mixer.update(0)
        body.updateMatrixWorld(true)
        this.rig = new FaceRig(instance.meshes)
        if (instance.hair && template.swayLength > 0) {
            const material = instance.hair.material as THREE.MeshPhysicalMaterial
            this.sway = {
                offset: attachSway(material),
                mesh: instance.hair,
                x: new THREE.Vector3(),
                v: new THREE.Vector3(),
                last: null,
                lastV: new THREE.Vector3(),
                scale: Math.min(1.4, template.swayLength / 20),
            }
        }
        this.posed = this.aims.map(({ bone }) => ({ bone, rest: bone.quaternion.clone() }))
        if (this.prepare) await this.prepare(body)
        this.root.add(body)
        this.shadow.visible = true
        this.started = true
        // Warm up the clips this person will want soon.
        const soon = this.role === "interviewer" ? [...SEATED_BASES, ...SEATED_FIDGETS, ...TALK_GESTURES, "sit_table_gestic_thoughtful"] : [...STANDING_IDLES, "gestic_talk_neutral_01", "gestic_listen_accept_01"]
        for (const name of soon) void this.ensure(name).catch(() => {})
    }

    /** Called before any animation plays: in the modelling pose the head and eyes face straight ahead (+Z). */
    private setupAims(body: THREE.Object3D) {
        // Eye contact: the head and eyes turn toward lookAt, within natural limits.
        body.updateMatrixWorld(true)
        const aimFor = (name: string, max: number, weight: number, eye = false) => {
            const bone = body.getObjectByName(name)
            if (!bone) return
            const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(bone.getWorldQuaternion(q2).invert())
            this.aims.push({ bone, forward: forward.normalize(), max, weight, eye })
        }
        this.head = body.getObjectByName("Bip01_Head") ?? null
        aimFor("Bip01_Neck", 0.35, 0.35)
        aimFor("Bip01_Head", 0.55, 0.62)
        aimFor("Bip01_LEye", 0.32, 1, true)
        aimFor("Bip01_REye", 0.32, 1, true)
    }

    /** Loads a clip (and its additive version for talking gestures) the first time it is needed. */
    private async ensure(name: string) {
        if (this.clips.has(name)) return
        const clip = await loadClip(this.spec.gender, name)
        this.clips.set(name, clip)
        if (TALK_GESTURES.includes(name) && this.role === "interviewer") {
            const additive = clip.clone()
            additive.tracks = additive.tracks.filter((t) => GESTURE_BONES.test(t.name) && t.name.endsWith(".quaternion"))
            THREE.AnimationUtils.makeClipAdditive(additive, 0, clip, 15)
            additive.name = `${name}+`
            this.additive.set(name, additive)
        }
    }

    private layer(name: string, additive = false): Layer | null {
        const key = additive ? `${name}+` : name
        let layer = this.layers.get(key)
        if (layer) return layer
        const clip = additive ? this.additive.get(name) : this.clips.get(name)
        if (!clip || !this.mixer) return null
        const action = this.mixer.clipAction(clip)
        if (additive) action.blendMode = THREE.AdditiveAnimationBlendMode
        action.setEffectiveWeight(0)
        layer = { action, weight: 0, target: 0, additive }
        this.layers.set(key, layer)
        return layer
    }

    get position() {
        return this.root.position
    }

    /** Recolour the suit (null puts their own clothes back). Works before the person has loaded. */
    setOutfit(color: THREE.ColorRepresentation | null) {
        this.outfit = color
        this.applyOutfit()
    }

    private applyOutfit() {
        for (const mesh of this.clothes) {
            if (!this.ownMaterials.has(mesh)) this.ownMaterials.set(mesh, mesh.material as THREE.Material)
            const own = this.ownMaterials.get(mesh) as THREE.MeshPhysicalMaterial
            if (this.outfit === null) {
                mesh.material = own
                continue
            }
            let material = this.recoloured.get(mesh)
            if (!material) {
                material = outfitMaterial(own)
                this.recoloured.set(mesh, material)
            }
            ;(material.userData.tint as { value: THREE.Color }).value.set(this.outfit)
            mesh.material = material
        }
    }

    get loaded() {
        return this.instance !== null && this.root.children.includes(this.instance.root)
    }

    get currentMood(): Mood {
        return this.rig?.currentMood ?? "neutral"
    }

    /** Change the looping animation (sitting, standing, a call, the sofa). */
    setBase(name: string, fade = 0.6) {
        if (name === this.baseName) return
        this.baseName = name
        void this.ensure(name)
            .then(() => {
                if (this.baseName !== name) return
                const layer = this.layer(name)
                if (!layer) return
                if (!layer.action.isScheduled()) {
                    layer.action.reset().play()
                    layer.action.time = Math.random() * layer.action.getClip().duration * 0.5
                }
                layer.action.setLoop(THREE.LoopRepeat, Infinity)
                this.activeBase = name
                this.fadeRate = 1 / Math.max(0.15, fade / 3)
            })
            .catch(() => {})
    }

    /** Play a gesture once, then settle back into the looping animation. */
    perform(name: string, fade = 0.45) {
        void this.ensure(name)
            .then(() => {
                const layer = this.layer(name)
                if (!layer || name === this.activeBase) return
                layer.action.reset()
                layer.action.setLoop(THREE.LoopOnce, 1)
                layer.action.clampWhenFinished = true
                layer.action.play()
                this.fadeRate = 1 / Math.max(0.15, fade / 3)
                this.once = { name, until: this.now + layer.action.getClip().duration - fade }
            })
            .catch(() => {})
    }

    say(text: string, now: number, seconds = 3.4) {
        this.bubbleText.textContent = text
        this.bubble.visible = true
        this.bubbleText.classList.remove("show")
        void this.bubbleText.offsetWidth
        this.bubbleText.classList.add("show")
        this.bubbleUntil = now + seconds
    }

    face(x: number, z: number, dt: number, rate = 5) {
        const want = Math.atan2(x - this.root.position.x, z - this.root.position.z)
        this.turnTo(want, dt, rate)
    }

    turnTo(angle: number, dt: number, rate = 5) {
        let delta = angle - this.heading
        delta = Math.atan2(Math.sin(delta), Math.cos(delta))
        this.heading += delta * Math.min(1, dt * rate)
        this.root.rotation.y = this.heading
    }

    get facing() {
        return this.heading
    }

    setHeading(angle: number) {
        this.heading = angle
        this.root.rotation.y = angle
    }

    setMood(mood: Mood) {
        this.rig?.setMood(mood)
        this.tiltWanted = mood === "interested" ? 0.06 : mood === "thinking" ? -0.04 : 0
    }

    /** A nod: "yes", or a small one while listening. */
    nod(size = 0.14, length = 0.9) {
        this.nods.push({ start: this.now, size, length })
    }

    /** Put something in their hand, or empty it. */
    hold(prop: PropName | null) {
        if (this.held) {
            this.held.removeFromParent()
            this.held = null
        }
        if (!prop || !this.instance) return
        const grip = GRIPS[prop]
        const bone = this.instance.root.getObjectByName(grip.bone)
        if (!bone) return
        const object = prop === "phone" ? phone() : prop === "cup" ? cup() : folder()
        object.scale.setScalar(100) // the bones live in centimetres
        object.position.fromArray(grip.at)
        const x = new THREE.Vector3().fromArray(grip.x)
        const y = new THREE.Vector3().fromArray(grip.y)
        object.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)))
        bone.add(object)
        this.held = object
    }

    /** Where the face is, for the camera to look at. */
    headPosition(): THREE.Vector3 | null {
        if (!this.head) return null
        return this.head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.06, 0))
    }

    update(dt: number, now: number) {
        if (!this.started || !this.mixer || !this.instance) return
        this.now = now
        if (this.once && now > this.once.until) {
            this.once = null
            this.fadeRate = 2.4
        }
        if (this.role === "interviewer") this.behaveSeated(now)
        this.blend(dt)
        // Undo last frame's head and eye turning first: the animation only rewrites a bone when its
        // value changes, so otherwise the turns would pile up and twist the neck.
        for (const { bone, rest } of this.posed) bone.quaternion.copy(rest)
        this.mixer.update(dt)
        for (const { bone, rest } of this.posed) rest.copy(bone.quaternion)
        this.root.updateMatrixWorld(true)
        this.aimAll(dt, now)
        this.headMotion(now)
        this.rig?.update(dt, now, this.voice, this.speaking)
        this.updateSway(dt, now)
        if (this.bubble.visible && now > this.bubbleUntil) {
            this.bubble.visible = false
            this.bubbleText.classList.remove("show")
        }
    }

    /** Small habits of someone sitting at a table: shifting position, touching their face, gesturing. */
    private behaveSeated(now: number) {
        if (this.engaged) {
            // Someone is sitting with them: sit calmly, facing them, with no looking about.
            if (this.once && SEATED_FIDGETS.includes(this.once.name)) {
                this.once = null
                this.fadeRate = 3
            }
            this.setBase(ATTENTIVE_BASE, 1.6)
            this.nextBase = now + 10
            this.nextFidget = now + 12
        }
        if (now > this.nextBase && !this.once && !this.speaking) {
            this.nextBase = now + 28 + Math.random() * 30
            const options = SEATED_BASES.filter((b) => b !== this.baseName)
            this.setBase(options[Math.floor(Math.random() * options.length)], 2.4)
        }
        if (now > this.nextFidget && !this.once && !this.speaking) {
            this.nextFidget = now + 12 + Math.random() * 22
            if (now > 3) this.perform(SEATED_FIDGETS[Math.floor(Math.random() * SEATED_FIDGETS.length)], 0.8)
        }
        // Talking: arms join in, with one gesture set per stretch of speech.
        if (this.speaking && !this.wasSpeaking) {
            this.talkName = TALK_GESTURES[Math.floor(Math.random() * TALK_GESTURES.length)]
            void this.ensure(this.talkName).catch(() => {})
        }
        this.wasSpeaking = this.speaking
        const talk = this.layer(this.talkName, true)
        for (const layer of this.layers.values()) if (layer.additive && layer !== talk) layer.target = 0
        if (talk) {
            talk.target = this.speaking ? 0.8 : 0
            if (this.speaking && !talk.action.isScheduled()) {
                talk.action.reset().play()
                talk.action.time = Math.random() * talk.action.getClip().duration * 0.6
            }
        }
    }

    /**
     * Works out how much each animation counts this frame. Exactly one looping animation or gesture is
     * always in charge (walkers mix their walk in by speed), and the weights always add up to one, so
     * the skeleton can never fall back to its modelling pose (standing with the arms out).
     */
    private blend(dt: number) {
        const lead = this.once?.name ?? this.activeBase
        let moving = 0
        if (this.role === "walker" && this.layer(this.walk) && !this.once && this.baseIsIdle()) {
            moving = THREE.MathUtils.smoothstep(this.speed, 0.05, this.walkSpeed * 0.55)
        }
        for (const [key, layer] of this.layers) {
            if (layer.additive) continue
            if (this.role === "walker" && key === this.walk) {
                layer.target = moving
                layer.action.timeScale = THREE.MathUtils.clamp(this.speed / this.walkSpeed, 0.55, 1.35)
            } else {
                layer.target = key === lead ? 1 - moving : 0
            }
            // A stopped animation contributes nothing, so anything wanted must be running.
            if (layer.target > 0 && !layer.action.isScheduled()) layer.action.reset().play()
        }
        let sum = 0
        for (const [key, layer] of this.layers) {
            const rate = layer.additive ? 2 : key === this.walk ? 8 : this.fadeRate
            layer.weight += (layer.target - layer.weight) * (1 - Math.exp(-rate * dt))
            if (Math.abs(layer.weight - layer.target) < 0.002) layer.weight = layer.target
            if (!layer.additive && layer.action.isScheduled()) sum += layer.weight
        }
        // Safety net: never let every animation fade out at once.
        const fallback = this.layers.get(this.activeBase)
        if (sum < 0.001 && fallback) {
            if (!fallback.action.isScheduled()) fallback.action.reset().play()
            fallback.weight = sum = 1
        }
        for (const layer of this.layers.values()) {
            const weight = layer.additive ? layer.weight : sum > 0 ? layer.weight / sum : 0
            layer.action.setEffectiveWeight(weight)
            if (layer.weight === 0 && layer.target === 0 && layer.action.isScheduled()) layer.action.stop()
        }
    }

    private baseIsIdle() {
        return STANDING_IDLES.includes(this.baseName)
    }

    private aimAll(dt: number, now: number) {
        const target: THREE.Vector3 | null = this.lookAt
        this.attention += ((this.engaged ? 1 : 0) - this.attention) * (1 - Math.exp(-3 * dt))
        this.aimWeight += ((target ? 1 : 0) - this.aimWeight) * (1 - Math.exp(-4 * dt))
        if (!target || this.aimWeight < 0.01) {
            if (target) this.headTarget.copy(target)
            return
        }
        if (this.headTarget.lengthSq() === 0) this.headTarget.copy(target)
        const jump = this.headTarget.distanceTo(target)
        this.headTarget.lerp(target, 1 - Math.exp(-(jump > 0.6 ? 7 : 4.5) * dt))
        // The eyes dart between points on what they look at, every half second or so.
        if (now > this.nextSaccade) {
            const spread = this.engaged ? 0.02 : 0.025
            this.saccade.set((Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread * 0.7, 0)
            this.nextSaccade = now + 0.35 + Math.random() * 1.4
            if (jump > 0.8) this.rig?.blink(now)
        }
        this.eyeTarget.copy(target).add(this.saccade)
        for (const aim of this.aims) this.aim(aim, aim.eye ? this.eyeTarget : this.headTarget, this.aimWeight)
    }

    /** Turn a bone (in world space) toward a point, limited and blended. */
    private aim(aim: Aim, target: THREE.Vector3, blend: number) {
        const { bone } = aim
        const world = bone.getWorldQuaternion(q1)
        const from = v1.copy(aim.forward).applyQuaternion(world).normalize()
        const to = v2.copy(target).sub(bone.getWorldPosition(v3)).normalize()
        const turn = q2.setFromUnitVectors(from, to)
        const angle = 2 * Math.acos(Math.min(1, Math.abs(turn.w)))
        // With someone across the table, the head turns all the way to them, whatever the body is doing.
        const a = this.attention
        const max = THREE.MathUtils.lerp(aim.max, aim.eye ? 0.4 : 1.1, a)
        const weight = aim.eye ? aim.weight : THREE.MathUtils.lerp(aim.weight, aim.bone === this.head ? 1 : 0.5, a)
        const limit = angle > max ? max / angle : 1
        turn.slerp(q3.identity(), 1 - limit * weight * blend)
        const parent = bone.parent!.getWorldQuaternion(q3).invert()
        bone.quaternion.copy(parent.multiply(turn.multiply(world)))
        bone.updateMatrixWorld(true)
    }

    /** Nods, a tilt of interest, and the small head movements people make as they talk. */
    private headMotion(now: number) {
        if (!this.head) return
        let pitch = 0
        this.nods = this.nods.filter((n) => now - n.start < n.length)
        for (const n of this.nods) pitch += Math.sin((Math.max(0, now - n.start) / n.length) * Math.PI) * n.size
        let yaw = 0
        if (this.speaking && this.rig) {
            pitch += this.rig.energy * 0.045 + Math.sin(now * 1.7 + this.seed) * 0.012
            yaw += Math.sin(now * 0.8 + this.seed * 2) * 0.025
        }
        this.tilt += (this.tiltWanted - this.tilt) * 0.05
        if (Math.abs(pitch) + Math.abs(yaw) + Math.abs(this.tilt) < 1e-4) return
        const right = v1.set(1, 0, 0).applyQuaternion(this.root.quaternion)
        const up = v2.set(0, 1, 0)
        const forward = v3.set(0, 0, 1).applyQuaternion(this.root.quaternion)
        const turn = q1.setFromAxisAngle(right, pitch)
        turn.multiply(q2.setFromAxisAngle(up, yaw))
        turn.multiply(q2.setFromAxisAngle(forward, this.tilt))
        const world = this.head.getWorldQuaternion(q3)
        const parent = this.head.parent!.getWorldQuaternion(q2).invert()
        this.head.quaternion.copy(parent.multiply(turn.multiply(world)))
        this.head.updateMatrixWorld(true)
    }

    /** Long hair lags behind the head and swings back, like a damped spring. */
    private updateSway(dt: number, now: number) {
        const s = this.sway
        if (!s || !this.head || dt <= 0) return
        const at = this.head.getWorldPosition(v1)
        if (!s.last) {
            s.last = at.clone()
            return
        }
        const velocity = v2.copy(at).sub(s.last).divideScalar(dt)
        const accel = v3.copy(velocity).sub(s.lastV).divideScalar(dt).clampLength(0, 25)
        s.last.copy(at)
        s.lastV.copy(velocity)
        // x'' = -k x - c x' - a (the head's acceleration pushes the hair the other way) + a light draught.
        const k = 55
        const c = 7
        const force = accel.multiplyScalar(-0.06)
        force.x += Math.sin(now * 0.9 + this.seed) * 0.02
        force.z += Math.sin(now * 0.6 + this.seed * 3) * 0.015
        s.v.addScaledVector(s.x, -k * dt).addScaledVector(s.v, -c * dt).addScaledVector(force, dt * 10)
        s.x.addScaledVector(s.v, dt).clampLength(0, 0.04 * s.scale)
        // Into the hair mesh's own space (centimetres, z up).
        m3.setFromMatrix4(s.mesh.matrixWorld).invert()
        s.offset.value.copy(s.x).applyMatrix3(m3)
    }
}

type Plan =
    | { kind: "wander"; target: THREE.Vector2; then?: Plan }
    | { kind: "pause"; until: number }
    | { kind: "meet"; target: THREE.Vector2; group: Walker[]; until: number }
    | { kind: "talk"; group: Walker[]; until: number }
    | { kind: "phone" | "notes"; until: number }
    | { kind: "bar"; spot: number; until: number }
    | { kind: "sofa"; seat: number; until: number; stage: "sit" | "rise"; t: number }

interface Walker {
    person: Person
    plan: Plan
    /** Waypoints still to walk before the current target (for the sofa and the bar). */
    path: THREE.Vector2[]
    exempt: boolean
}

/** Everyone who walks about, and the rules they follow. */
export class Crowd {
    private walkers: Walker[] = []
    private chats: { group: Walker[]; lines: string[]; next: number; index: number }[] = []
    private random: () => number
    private seatTaken = new Set<number>()
    private barTaken = new Set<number>()

    constructor(
        people: Person[],
        private obstacles: Obstacle[],
        seed = 1,
    ) {
        let s = seed
        this.random = () => {
            s = (s * 16807) % 2147483647
            return (s - 1) / 2147483646
        }
        const spots = [...WAYPOINTS].sort(() => this.random() - 0.5)
        people.forEach((person, i) => {
            const at = spots[i % spots.length]
            person.position.set(at.x, 0, at.y)
            person.setHeading(this.random() * Math.PI * 2)
            this.walkers.push({ person, plan: { kind: "pause", until: this.random() * 4 }, path: [], exempt: false })
        })
    }

    private pickWaypoint(from: THREE.Vector3) {
        let best = WAYPOINTS[0]
        for (let tries = 0; tries < 6; tries++) {
            best = WAYPOINTS[Math.floor(this.random() * WAYPOINTS.length)]
            if (best.distanceTo(new THREE.Vector2(from.x, from.z)) > 3) break
        }
        return best.clone()
    }

    private free(walker: Walker) {
        return walker.person.loaded && (walker.plan.kind === "pause" || (walker.plan.kind === "wander" && !walker.plan.then))
    }

    /** What someone does next when they have nothing on. */
    private choose(walker: Walker, now: number) {
        const { person } = walker
        const here = person.position
        const roll = this.random()
        if (roll < 0.34) {
            const nearby = this.walkers.filter((o) => o !== walker && this.free(o) && o.person.position.distanceTo(here) < 7)
            if (nearby.length) {
                const group = [walker, ...nearby.slice(0, this.random() < 0.35 && nearby.length > 1 ? 2 : 1)]
                const centre = new THREE.Vector2()
                for (const w of group) centre.add(new THREE.Vector2(w.person.position.x, w.person.position.z))
                centre.divideScalar(group.length)
                centre.x = THREE.MathUtils.clamp(centre.x, WALK.minX + 1, WALK.maxX - 1)
                centre.y = THREE.MathUtils.clamp(centre.y, WALK.minZ + 1, WALK.maxZ - 1)
                const radius = group.length === 2 ? 0.6 : 0.72
                const start = this.random() * Math.PI * 2
                group.forEach((w, i) => {
                    const a = start + (i / group.length) * Math.PI * 2
                    w.plan = { kind: "meet", target: centre.clone().add(new THREE.Vector2(Math.cos(a), Math.sin(a)).multiplyScalar(radius)), group, until: now + 14 }
                    w.path = []
                })
                return
            }
        }
        if (roll < 0.47) {
            walker.plan = { kind: "phone", until: now + 14 + this.random() * 16 }
            person.hold("phone")
            person.setBase(person.spec.gender === "m" && this.random() < 0.6 ? "cell_phone_talk_01" : "cell_phone_textmessage", 0.8)
            return
        }
        if (roll < 0.6) {
            walker.plan = { kind: "notes", until: now + 12 + this.random() * 14 }
            person.hold("folder")
            person.setBase("documents_check", 0.8)
            return
        }
        if (roll < 0.72) {
            const spot = [0, 1].find((i) => !this.barTaken.has(i))
            if (spot !== undefined) {
                this.barTaken.add(spot)
                const s = BAR_SPOTS[spot]
                walker.path = [new THREE.Vector2(WALK.maxX - 0.3, s.z)]
                walker.exempt = true
                walker.plan = { kind: "wander", target: new THREE.Vector2(s.x, s.z), then: { kind: "bar", spot, until: now + 25 + this.random() * 20 } }
                return
            }
        }
        if (roll < 0.86) {
            const seat = SOFA_SEATS.findIndex((_, i) => !this.seatTaken.has(i))
            if (seat >= 0) {
                this.seatTaken.add(seat)
                const s = SOFA_SEATS[seat]
                walker.path = s.approach.map(([x, z]) => new THREE.Vector2(x, z))
                walker.exempt = true
                const front = walker.path.pop()!
                walker.plan = { kind: "wander", target: front, then: { kind: "sofa", seat, until: now + 30 + this.random() * 30, stage: "sit", t: 0 } }
                return
            }
        }
        walker.plan = { kind: "wander", target: this.pickWaypoint(here) }
    }

    update(dt: number, now: number) {
        for (const walker of this.walkers) {
            const { person } = walker
            if (!person.loaded) continue
            const plan = walker.plan
            if (plan.kind === "pause" && now > plan.until) this.choose(walker, now)
            this.act(walker, dt, now)
            person.update(dt, now)
        }
        this.updateChats(now)
    }

    private act(walker: Walker, dt: number, now: number) {
        const { person } = walker
        const here = person.position
        const plan = walker.plan
        if (plan.kind === "wander" || plan.kind === "meet") {
            const goal = walker.path[0] ?? plan.target
            const to = new THREE.Vector2(goal.x - here.x, goal.y - here.z)
            const distance = to.length()
            const last = walker.path.length === 0
            if (distance < (last ? 0.12 : 0.35)) {
                if (!last) {
                    walker.path.shift()
                    return
                }
                this.arrive(walker, now)
                return
            }
            // Ease in and out of walking; slow down before the last stop.
            const want = last ? Math.min(person.walkSpeed, Math.sqrt(2 * 1.1 * distance)) : person.walkSpeed
            person.speed += THREE.MathUtils.clamp(want - person.speed, -1.6 * dt, 1.2 * dt)
            const steer = to.clone().normalize()
            for (const other of this.walkers) {
                if (other === walker) continue
                const away = new THREE.Vector2(here.x - other.person.position.x, here.z - other.person.position.z)
                const d = away.length()
                const friend = plan.kind === "meet" && plan.group.includes(other)
                const room = friend ? 0.85 : 1.15
                if (d > 0.001 && d < room) steer.add(away.normalize().multiplyScalar((room - d) * 2.2))
            }
            if (!walker.exempt) {
                for (const o of this.obstacles) {
                    const away = new THREE.Vector2(here.x - o.x, here.z - o.z)
                    const d = away.length() - o.r
                    if (d < 0.6) steer.add(away.normalize().multiplyScalar((0.6 - d) * 3))
                }
            }
            steer.normalize()
            const step = Math.min(distance, person.speed * dt)
            here.x += steer.x * step
            here.z += steer.y * step
            person.face(here.x + steer.x, here.z + steer.y, dt, 3 + person.speed * 2.5)
            // Glance at someone passing close by.
            const near = this.walkers.find((o) => o !== walker && o.person.position.distanceTo(here) < 2.2)
            person.lookAt = near ? near.person.headPosition() : null
            return
        }
        person.speed = Math.max(0, person.speed - 2.5 * dt)
        if (plan.kind === "talk") {
            const speaking = this.chats.find((c) => c.group === plan.group)
            const speaker = speaking ? speaking.group[(speaking.index + speaking.group.length - 1) % speaking.group.length] : null
            const others = plan.group.filter((w) => w !== walker)
            const focus = speaker && speaker !== walker ? speaker : others[0]
            if (focus) {
                const p = focus.person.position
                person.face(p.x, p.z, dt, 3)
                person.lookAt = focus.person.headPosition()
            }
            if (now > plan.until) {
                person.lookAt = null
                walker.plan = { kind: "wander", target: this.pickWaypoint(here) }
            }
            return
        }
        if (plan.kind === "phone" || plan.kind === "notes") {
            person.lookAt = null
            if (now > plan.until) this.finish(walker, now)
            return
        }
        if (plan.kind === "bar") {
            const spot = BAR_SPOTS[plan.spot]
            person.turnTo(spot.heading, dt, 3)
            if (now > plan.until) {
                this.barTaken.delete(plan.spot)
                this.finish(walker, now)
                walker.path = [new THREE.Vector2(WALK.maxX - 0.3, spot.z)]
                walker.exempt = true
            } else if (this.random() < dt / 9) person.perform("drink_drinking", 0.6)
            return
        }
        if (plan.kind === "sofa") {
            const seat = SOFA_SEATS[plan.seat]
            plan.t += dt
            // Sitting down and getting up: the body lowers back onto the seat over the blend.
            const front = seat.approach[seat.approach.length - 1]
            const k = THREE.MathUtils.smoothstep(Math.min(1, plan.t / 1.1), 0, 1)
            const [fromX, fromZ, toX, toZ] = plan.stage === "sit" ? [front[0], front[1], seat.x, seat.z] : [seat.x, seat.z, front[0], front[1]]
            here.x = THREE.MathUtils.lerp(fromX, toX, k)
            here.z = THREE.MathUtils.lerp(fromZ, toZ, k)
            person.turnTo(seat.heading, dt, 6)
            if (plan.stage === "sit" && now > plan.until) {
                plan.stage = "rise"
                plan.t = 0
                person.setBase(STANDING_IDLES[0], 1.1)
            } else if (plan.stage === "rise" && plan.t > 1.2) {
                this.seatTaken.delete(plan.seat)
                walker.path = seat.approach.slice(0, -1).reverse().map(([x, z]) => new THREE.Vector2(x, z))
                walker.exempt = true
                walker.plan = { kind: "wander", target: this.pickWaypoint(here) }
            }
            return
        }
    }

    private arrive(walker: Walker, now: number) {
        const { person } = walker
        const plan = walker.plan
        person.speed = 0
        if (plan.kind === "meet") {
            const ready = plan.group.every((w) => w.plan.kind === "meet" && w.person.position.distanceTo(person.position) < 2.2)
            const arrived = plan.group.every((w) => w === walker || w.person.speed < 0.05)
            if (ready && arrived) this.startChat(plan.group, now)
            else if (now > plan.until || plan.group.some((w) => w.plan.kind !== "meet" && w.plan.kind !== "talk")) walker.plan = { kind: "pause", until: now + 1 }
            return
        }
        if (plan.kind === "wander" && plan.then) {
            walker.plan = plan.then
            walker.exempt = plan.then.kind === "sofa"
            if (plan.then.kind === "bar") {
                person.hold("cup")
                person.setBase("drink_idle", 0.8)
            }
            if (plan.then.kind === "sofa") person.setBase(this.random() < 0.5 ? "sit_chair_idle_neutral_01" : "sit_chair_idle_relaxed_01", 1.1)
            return
        }
        walker.exempt = false
        walker.plan = { kind: "pause", until: now + 2 + this.random() * 6 }
        person.setBase(STANDING_IDLES[Math.floor(this.random() * STANDING_IDLES.length)], 0.8)
    }

    private finish(walker: Walker, now: number) {
        walker.person.hold(null)
        walker.person.setBase(STANDING_IDLES[Math.floor(this.random() * STANDING_IDLES.length)], 0.8)
        walker.plan = { kind: "wander", target: this.pickWaypoint(walker.person.position) }
        walker.exempt = walker.path.length > 0
        void now
    }

    private updateChats(now: number) {
        for (const talk of this.chats) {
            if (now < talk.next || talk.index >= talk.lines.length) continue
            const speaker = talk.group[talk.index % talk.group.length]
            speaker.person.say(talk.lines[talk.index], now)
            speaker.person.perform(this.random() < 0.5 ? "gestic_talk_neutral_01" : "gestic_talk_neutral_02")
            for (const listener of talk.group) {
                if (listener === speaker) continue
                if (talk.index === talk.lines.length - 1 && this.random() < 0.4) listener.person.perform("gestic_laugh_low")
                else if (this.random() < 0.6) listener.person.perform(this.random() < 0.5 ? "gestic_listen_accept_01" : "gestic_listen_accept_02")
            }
            talk.index++
            talk.next = now + 3.4 + this.random() * 1.4
        }
        this.chats = this.chats.filter((talk) => talk.group[0].plan.kind === "talk")
    }

    private startChat(group: Walker[], now: number) {
        const lines = CHATS[Math.floor(this.random() * CHATS.length)]
        const until = now + 1 + lines.length * 4.6
        for (const w of group) {
            w.plan = { kind: "talk", group, until }
            w.person.speed = 0
        }
        this.chats.push({ group, lines, next: now + 0.6, index: 0 })
    }
}

