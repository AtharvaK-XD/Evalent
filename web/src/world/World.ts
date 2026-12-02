// The interview floor: renderer, camera, people. It lives for the whole visit behind every page.
//
// Camera modes:
//   overview  a slow drift high above the floor (scrolling turns it)
//   frame     a wide shot of one interviewer at their table (setup, waiting room)
//   fly       a planned camera move (see shots.ts): a drone from space, an orbit, a crane, a walk
//   met       standing in front of the table, face to face
//   seated    in the chair across the table: where the interview happens
//   walk      first person, WASD and the mouse
//
// The camera never jumps: every mode is reached through a critically damped spring, and planned
// shots ease in and out. Things load without stalls: images are uploaded one per frame and shaders
// are compiled before anyone appears.

import * as THREE from "three"
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js"
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js"
import { AVATARS, type Avatar } from "../call/avatars"
import { FaceDriver } from "../call/faceDriver"
import { loadSpace, texturesOf } from "./assets"
import { drawDiagram, parseSketch } from "../call/SketchPad"
import { buildWorld, chair, FLOOR, INTERVIEWER_Z, POD_X, TABLE_Z, type Built, type Obstacle } from "./build"
import type { Mood } from "./face"
import { Crowd, Person, type PersonSpec } from "./people"
import { Post } from "./post"
import { outfitColor, savedOutfit } from "./outfits"
import { chooseTier, Governor, type QualityChoice, type Tier } from "./quality"
import { planShot, savedArrival, type Shot, type ShotKind } from "./shots"
import { WallScreen } from "./extras"
import { Sky, type Lighting } from "./sky"

const CROWD: PersonSpec[] = [
    { body: "Business_Female_02", gender: "f" },
    { body: "Business_Male_02", gender: "m" },
    { body: "Business_Female_03", gender: "f" },
    { body: "Business_Male_03", gender: "m" },
    { body: "Business_Male_04", gender: "m" },
    { body: "Business_Male_07", gender: "m" },
]
/** More people on machines that can draw them, in other colours so nobody looks like a twin. */
const MORE_CROWD: (PersonSpec & { outfit: string })[] = [
    { body: "Business_Male_03", gender: "m", outfit: "#3d5a9e" },
    { body: "Business_Female_02", gender: "f", outfit: "#7d3340" },
    { body: "Business_Male_07", gender: "m", outfit: "#8a5f3f" },
    { body: "Business_Female_03", gender: "f", outfit: "#3f6b52" },
]

/** Where an interviewer sits, relative to their table's centre line. */
const SEAT_Z = INTERVIEWER_Z - 0.02
/** Your eyes, sitting across the table. */
const SEATED_EYE = 1.2
const SEATED_FOV = 40
const WIDE_FOV = 42

export interface Handlers {
    /** Someone clicked an interviewer (or pressed E next to one). */
    onPick?: (avatar: Avatar) => void
    /** The camera reached the interviewer it was sent to. */
    onArrive?: (avatar: Avatar) => void
    /** First-person mode started or ended. */
    onWalkChange?: (walking: boolean, near: Avatar | null) => void
}

/** Page text that floating names and chat lines in the room must not be drawn over. */
const KEEP_CLEAR = "[data-keep-clear] > *, .masthead .wrap > *, .page-foot .wrap > *"

type Mode = "overview" | "frame" | "fly" | "met" | "seated" | "walk" | "photo" | "farewell"

/** What the glass screen behind the interviewer shows during a call. */
export interface ScreenLines {
    title: string
    detail: string
    time: string
    low: boolean
}

interface Pose {
    position: THREE.Vector3
    look: THREE.Vector3
    fov: number
}

/** The next frame, or a moment later if the tab is in the background (where frames pause). */
const nextFrame = () =>
    new Promise<void>((resolve) => {
        const done = () => {
            window.clearTimeout(timer)
            resolve()
        }
        const timer = window.setTimeout(done, 120)
        requestAnimationFrame(done)
    })

/** Moves `current` toward `target` like a critically damped spring (no overshoot, no jerk). */
function smoothDamp(current: THREE.Vector3, velocity: THREE.Vector3, target: THREE.Vector3, smoothTime: number, dt: number) {
    const omega = 2 / smoothTime
    const x = omega * dt
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
    const change = current.clone().sub(target)
    const temp = velocity.clone().addScaledVector(change, omega).multiplyScalar(dt)
    velocity.sub(temp.clone().multiplyScalar(omega)).multiplyScalar(decay)
    current.copy(target).add(change.add(temp).multiplyScalar(decay))
}

export class World {
    private renderer: THREE.WebGLRenderer
    private labels = new CSS2DRenderer()
    private labelFrame = 0
    private post: Post
    private tier: Tier
    private governor: Governor
    private pixelRatio = 1
    private scene = new THREE.Scene()
    private camera = new THREE.PerspectiveCamera(WIDE_FOV, 1, 0.05, 2000)
    private clock = new THREE.Clock()
    private frameId = 0
    private disposed = false
    private built: Built
    private sky: Sky
    private crowd: Crowd | null = null
    private interviewers = new Map<string, Person>()
    private tags: CSS2DObject[] = []
    private obstacles: Obstacle[] = []
    private pointer = new THREE.Vector2()
    private handlers: Handlers = {}
    private mode: Mode = "overview"
    private focus: Avatar | null = null
    private tagsOn = true
    private shiftWanted = 0
    private shiftNow = 0
    private orbit = 0
    private position = new THREE.Vector3(19, 14, 21)
    private velocity = new THREE.Vector3()
    private look = new THREE.Vector3(0, 0.9, -1.5)
    private lookVelocity = new THREE.Vector3()
    private fov = WIDE_FOV
    private roll = 0
    private flight: { avatar: Avatar; seat: boolean; shot: Shot; start: number } | null = null
    private controls: PointerLockControls
    private keys = new Set<string>()
    private near: Avatar | null = null
    private observer: ResizeObserver
    private heroLamp: THREE.SpotLight
    private heroPod = -1
    /** A soft light from your side of the table, so the face across from you reads even at night. */
    private keyLight = new THREE.SpotLight(0xffeedd, 0, 7, 0.75, 0.9, 1.4)
    private envTarget: THREE.WebGLRenderTarget | null = null
    private host = { listening: false, thinking: false, nextNod: 0 }
    /** Panelists sitting with the lead interviewer, and the chairs brought for them. */
    private panel: Avatar[] = []
    private panelChairs: THREE.Group | null = null
    /** The glass screen behind the interviewer: the question and the time left. */
    private screen = new WallScreen()
    /** Photo mode: the camera orbits what you were looking at; drag to turn, wheel to move in. */
    private photo = { target: new THREE.Vector3(), yaw: 0, pitch: 0.2, distance: 6, dragging: false, x: 0, y: 0, before: "overview" as Mode }
    private farewellFrom = 0
    /** Mouth movement for whoever is speaking in the interview. */
    readonly face = new FaceDriver()
    /** How fast this machine draws the floor, for the speed report. */
    readonly stats = {
        /** Milliseconds from opening the page to the first drawn frame, and to the people being seated. */
        firstFrameMs: null as number | null,
        readyMs: null as number | null,
        fps: 0,
        people: 0,
    }
    readonly ready: Promise<void>

    constructor(private hostElement: HTMLElement) {
        this.renderer = new THREE.WebGLRenderer({ antialias: false, stencil: false, powerPreference: "high-performance" })
        this.tier = chooseTier(this.renderer)
        this.renderer.shadowMap.enabled = true
        this.renderer.shadowMap.type = THREE.PCFShadowMap
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping
        this.renderer.toneMappingExposure = 1.0
        this.renderer.domElement.className = "world-canvas"
        hostElement.appendChild(this.renderer.domElement)
        this.labels.domElement.className = "world-labels"
        hostElement.appendChild(this.labels.domElement)

        this.post = new Post(this.renderer, this.scene, this.camera, this.tier)
        this.governor = new Governor(this.tier, () => this.resize())

        this.built = buildWorld(AVATARS.map((a) => ({ name: a.name, title: a.title })))
        this.scene.add(this.built.room)
        this.obstacles = this.built.obstacles
        const sun = this.built.lights.sun
        sun.shadow.mapSize.set(this.tier.shadowSize, this.tier.shadowSize)
        this.sky = new Sky(this.built.lights)
        this.scene.add(this.sky.group, ...this.sky.near)
        // One lamp that casts shadows, moved to whichever table you are at (switching shadows on
        // and off would recompile every material and stall a frame).
        this.heroLamp = new THREE.SpotLight(0xffc98a, 0, 7, 1.0, 0.85, 1.6)
        this.heroLamp.castShadow = true
        this.heroLamp.shadow.mapSize.set(1024, 1024)
        this.heroLamp.shadow.bias = -0.0006
        this.heroLamp.shadow.normalBias = 0.02
        this.heroLamp.shadow.radius = 5
        this.heroLamp.shadow.camera.near = 0.5
        this.heroLamp.shadow.camera.far = 4
        this.scene.add(this.heroLamp, this.heroLamp.target)
        this.scene.add(this.keyLight, this.keyLight.target)
        this.scene.add(this.screen.group)

        this.camera.position.copy(this.position)
        this.camera.lookAt(this.look)
        this.controls = new PointerLockControls(this.camera, this.renderer.domElement)
        this.controls.addEventListener("lock", () => this.handlers.onWalkChange?.(true, this.near))
        this.controls.addEventListener("unlock", () => {
            this.handlers.onWalkChange?.(false, null)
            if (this.mode === "walk") this.overview({ shift: this.shiftWanted, tags: true })
        })

        this.observer = new ResizeObserver(() => this.resize())
        this.observer.observe(hostElement)
        window.addEventListener("pointermove", this.onPointer)
        window.addEventListener("keydown", this.onKey)
        window.addEventListener("keyup", this.onKeyUp)
        window.addEventListener("pointerdown", this.onPhotoDown)
        window.addEventListener("pointerup", this.onPhotoUp)
        window.addEventListener("wheel", this.onPhotoWheel, { passive: true })
        this.resize()
        this.ready = this.populate()
        this.loop()
        if (import.meta.env.DEV) Object.assign(window, { __world: this, __THREE: THREE })
    }

    /** Uploads an object's images one per frame and compiles its shaders, so it appears without a stall. */
    private prepare = async (object: THREE.Object3D) => {
        // A person's few images go up together (a few milliseconds), behind the loading screen.
        for (const texture of texturesOf(object)) this.renderer.initTexture(texture)
        await nextFrame()
        const holder = new THREE.Group()
        holder.add(object)
        try {
            await this.renderer.compileAsync(holder, this.camera, this.scene)
        } catch {
            // compiling ahead is only an optimisation
        }
        holder.remove(object)
    }

    private async populate() {
        loadSpace().then(
            (space) => {
                this.sky.apply(space)
                this.captureEnvironment()
            },
            (error) => console.warn("Space images did not load", error),
        )
        this.captureEnvironment()

        AVATARS.forEach((avatar, i) => {
            const spec: PersonSpec = { body: avatar.body, gender: avatar.voice === "female" ? "f" : "m" }
            const person = new Person(spec, i + 11, "interviewer", this.prepare)
            person.setOutfit(outfitColor(savedOutfit(avatar.id)))
            person.position.set(POD_X[i], 0, SEAT_Z)
            person.setHeading(0)
            this.scene.add(person.root)
            this.interviewers.set(avatar.id, person)
            const tag = document.createElement("button")
            tag.type = "button"
            tag.className = "world-tag"
            tag.innerHTML = `<strong>${avatar.name}</strong><span>${avatar.title}</span>`
            tag.addEventListener("click", () => this.handlers.onPick?.(avatar))
            const label = new CSS2DObject(tag)
            label.position.set(0, 1.85, 0)
            person.root.add(label)
            this.tags.push(label)
        })
        // The floor is "ready" once the interviewers are seated; the crowd arrives a moment later.
        await Promise.all([...this.interviewers.values()].map((p) => p.ready.catch((e) => console.warn(e))))
        this.stats.readyMs = Math.round(performance.now())
        const specs: (PersonSpec & { outfit?: string })[] = this.tier.name === "low" ? CROWD : [...CROWD, ...MORE_CROWD]
        const walkers = specs.map((spec, i) => {
            const person = new Person(spec, i + 1, "walker", this.prepare)
            if (spec.outfit) person.setOutfit(spec.outfit)
            return person
        })
        walkers.forEach((person) => this.scene.add(person.root))
        this.stats.people = walkers.length + this.interviewers.size
        this.crowd = new Crowd(walkers, this.obstacles, 7)
        // Reflections of the real room, now that it has people in it.
        void Promise.all(walkers.map((w) => w.ready.catch(() => {}))).then(() => this.captureEnvironment())
    }

    /** Reflections and soft ambient light taken from the room itself (instead of a stock photo). */
    private captureEnvironment() {
        const pmrem = new THREE.PMREMGenerator(this.renderer)
        const previous = this.envTarget
        const background = this.scene.environment
        this.scene.environment = null
        this.envTarget = pmrem.fromScene(this.scene, 0.02, 0.1, 1200, { position: new THREE.Vector3(0, 1.7, 0), size: 256 })
        this.scene.environment = this.envTarget.texture
        this.scene.environmentIntensity = 0.85
        previous?.dispose()
        pmrem.dispose()
        void background
    }

    setHandlers(handlers: Handlers) {
        this.handlers = handlers
    }

    /** What the floor is drawing at (for a quality setting). */
    get quality() {
        return { tier: this.tier.name, scale: this.governor.scale }
    }

    /** High above the floor. shift slides the picture right to leave room for words on the left. */
    overview({ shift = 0, tags = true }: { shift?: number; tags?: boolean } = {}) {
        if (this.controls.isLocked) this.controls.unlock()
        this.mode = "overview"
        this.flight = null
        this.setFocus(null)
        this.shiftWanted = shift
        this.tagsOn = tags
    }

    /** Scrolling the landing page turns the camera around the floor (0 at the top, 1 at the end). */
    setOrbit(fraction: number) {
        this.orbit = THREE.MathUtils.clamp(fraction, 0, 1)
    }

    /** A wide shot of one interviewer at their table. */
    frame(avatar: Avatar, shift = 0.18) {
        if (this.mode === "fly" || this.mode === "seated") return
        this.mode = "frame"
        this.setFocus(avatar)
        this.flight = null
        this.shiftWanted = shift
        this.tagsOn = false
    }

    /**
     * Move the camera to this interviewer: to stand in front of them, or to sit down across the
     * table. `shot` picks the camera move (default: a glide for visits, the saved arrival shot for
     * sitting down).
     */
    flyTo(
        avatar: Avatar,
        { seat = false, fromEntrance = false, shot }: { seat?: boolean; fromEntrance?: boolean; seconds?: number; shot?: ShotKind } = {},
    ) {
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        if (index < 0) return
        if (this.controls.isLocked) this.controls.unlock()
        const kind: ShotKind = shot ?? (seat && fromEntrance ? savedArrival() : "glide")
        const to = seat ? this.seatPose(avatar) : this.metPose(avatar)
        const plan = planShot(kind, {
            from: { position: this.position.clone(), look: this.look.clone(), fov: this.fov },
            to,
            table: new THREE.Vector3(POD_X[index], 0.76, TABLE_Z),
            face: () => this.headOf(avatar),
        })
        this.flight = { avatar, seat, shot: plan, start: this.clock.elapsedTime }
        this.mode = "fly"
        this.setFocus(avatar)
        this.shiftWanted = 0
        this.tagsOn = false
        this.sky.frameMoonFor(seat)
    }

    /** Sit straight down at the table (no flight), e.g. when rejoining a call. */
    sit(avatar: Avatar) {
        this.mode = "seated"
        this.setFocus(avatar)
        this.flight = null
        this.shiftWanted = 0
        this.tagsOn = false
        const pose = this.seatPose(avatar)
        this.position.copy(pose.position)
        this.look.copy(pose.look)
        this.velocity.set(0, 0, 0)
        this.lookVelocity.set(0, 0, 0)
        this.fov = pose.fov
        this.sky.frameMoonFor(true)
    }

    /** First person: walk around the floor with WASD and the mouse. */
    walk() {
        this.mode = "walk"
        this.flight = null
        this.setFocus(null)
        this.shiftWanted = 0
        this.tagsOn = true
        this.camera.position.set(0, 1.65, 8.6)
        this.camera.lookAt(0, 1.6, 0)
        this.controls.lock()
    }

    /** Recolour an interviewer's suit (null: their own). */
    setOutfit(avatar: Avatar, color: string | null) {
        this.interviewers.get(avatar.id)?.setOutfit(color)
    }

    /** Change how sharp the picture is; "sharpest" never lowers the resolution to keep up. */
    setQuality(choice: QualityChoice) {
        const next = chooseTier(this.renderer, choice)
        Object.assign(this.tier, { locked: false }, next)
        this.governor.scale = 1
        this.resize()
    }

    /** Hold the light at a time of day, or let the station's orbit run. */
    setLighting(kind: Lighting) {
        this.sky.setLighting(kind)
    }

    /** The glass screen behind this interviewer shows these lines (null hides it). */
    setScreen(avatar: Avatar | null, lines: ScreenLines | null) {
        const index = avatar ? AVATARS.findIndex((a) => a.id === avatar.id) : -1
        if (index < 0 || !lines) return this.screen.show(null)
        // On a stand beside them, level with their face, turned toward your chair.
        this.screen.group.position.set(POD_X[index] + 0.74, WallScreen.HEIGHT, INTERVIEWER_Z + 0.12)
        this.screen.group.rotation.set(0, -0.5, 0)
        this.screen.show(lines)
    }

    /** The interviewer greets you as you sit down: a smile and a nod. */
    greet(avatar: Avatar) {
        const person = this.interviewers.get(avatar.id)
        if (!person) return
        person.setMood("warm")
        person.nod(0.12, 0.9)
        window.setTimeout(() => person.setMood("focused"), 2600)
    }

    /**
     * The end of an interview: a warm goodbye, then the camera rises from the table and pulls
     * back until the floor is a lit room floating over Earth.
     */
    farewell(avatar: Avatar) {
        const person = this.interviewers.get(avatar.id)
        person?.setMood("warm")
        person?.nod(0.1, 0.8)
        this.screen.show(null)
        this.mode = "farewell"
        this.flight = null
        this.farewellFrom = this.clock.elapsedTime
        this.tagsOn = false
        this.sky.frameMoonFor(false)
    }

    /** Photo mode: free camera around the current view, with the page hidden by the caller. */
    startPhoto() {
        if (this.mode === "photo") return
        if (this.controls.isLocked) this.controls.unlock()
        const offset = this.position.clone().sub(this.look)
        this.photo.target.copy(this.look)
        this.photo.distance = THREE.MathUtils.clamp(offset.length(), 1.2, 60)
        this.photo.yaw = Math.atan2(offset.x, offset.z)
        this.photo.pitch = Math.asin(THREE.MathUtils.clamp(offset.y / Math.max(offset.length(), 1e-3), -0.95, 0.95))
        this.photo.before = this.mode
        this.mode = "photo"
        this.flight = null
    }

    stopPhoto() {
        if (this.mode !== "photo") return
        const before = this.photo.before
        this.mode = before === "fly" || before === "walk" || before === "photo" ? "overview" : before
    }

    get inPhoto() {
        return this.mode === "photo"
    }

    /** The current picture, at full quality, as a PNG data URL. */
    capture(): string {
        const t = this.clock.elapsedTime
        this.post.render(0, t, this.sky.sunDirection, this.sky.daylight)
        return this.renderer.domElement.toDataURL("image/png")
    }

    interviewer(avatar: Avatar): Person | undefined {
        return this.interviewers.get(avatar.id)
    }

    /** The interviewer you are sitting with starts or stops talking. */
    setSpeaking(avatar: Avatar, speaking: boolean) {
        const person = this.interviewers.get(avatar.id)
        if (!person) return
        person.voice = this.face
        person.speaking = speaking
        if (speaking) this.setThinking(avatar, false)
        if (!speaking) this.face.stop()
    }

    /** You are answering: they listen, nodding now and then. */
    setListening(avatar: Avatar, listening: boolean) {
        const person = this.interviewers.get(avatar.id)
        if (!person || this.host.listening === listening) return
        this.host.listening = listening
        this.host.nextNod = this.clock.elapsedTime + 2.5 + Math.random() * 2
        person.setMood(listening ? "interested" : "focused")
    }

    /** They are working out what to say next: a thoughtful face, still looking at you. */
    setThinking(avatar: Avatar, thinking: boolean) {
        const person = this.interviewers.get(avatar.id)
        if (!person || this.host.thinking === thinking) return
        this.host.thinking = thinking
        person.setMood(thinking ? "thinking" : "focused")
    }

    /** A nod: the interviewer heard your answer. */
    acknowledge(avatar: Avatar) {
        const person = this.interviewers.get(avatar.id)
        if (!person) return
        person.nod(0.13, 0.85)
        this.setListening(avatar, false)
    }

    /** Set how the interviewer looks (warm, interested, thinking, concerned, amused...). */
    react(avatar: Avatar, mood: Mood) {
        this.interviewers.get(avatar.id)?.setMood(mood)
    }

    /**
     * A panel interview: the other interviewers come over and sit either side of the lead, on
     * chairs brought to the table. An empty list sends them back to their own tables.
     */
    seatPanel(lead: Avatar, others: Avatar[]) {
        for (const member of this.panel) {
            const index = AVATARS.findIndex((a) => a.id === member.id)
            const person = this.interviewers.get(member.id)
            if (!person) continue
            person.position.set(POD_X[index], 0, SEAT_Z)
            person.setHeading(0)
            person.engaged = false
            person.root.getObjectByName("panel-label")?.removeFromParent()
        }
        this.panelChairs?.removeFromParent()
        this.panelChairs = null
        this.panel = others.filter((o) => o.id !== lead.id).slice(0, 2)
        const leadIndex = AVATARS.findIndex((a) => a.id === lead.id)
        this.built.pods.forEach((pod, i) => {
            const shared = i === leadIndex && this.panel.length > 0
            pod.desk.visible = !shared
            pod.laptop.group.position.set(shared ? 0.02 : 0.3, 0.76, TABLE_Z + (shared ? -0.2 : -0.26))
            pod.laptop.group.rotation.y = Math.PI + (shared ? 0 : 0.45)
        })
        if (!this.panel.length) return
        const x = POD_X[AVATARS.findIndex((a) => a.id === lead.id)]
        this.panelChairs = new THREE.Group()
        const fabric = new THREE.MeshStandardMaterial({ color: 0x3b4252, roughness: 0.95 })
        const metal = new THREE.MeshStandardMaterial({ color: 0x8c8f94, roughness: 0.35, metalness: 0.8 })
        this.panel.forEach((member, i) => {
            const person = this.interviewers.get(member.id)
            if (!person) return
            // Around the table, either side of the lead, turned toward you.
            const angle = (i === 0 ? -1 : 1) * 1.08
            const px = x + Math.sin(angle) * -0.87
            const pz = TABLE_Z + Math.cos(angle) * -0.87
            const heading = Math.atan2(x - px, TABLE_Z + 0.55 - pz)
            person.position.set(px, 0, pz)
            person.setHeading(heading)
            person.engaged = true
            const seat = chair(fabric, metal)
            seat.position.set(px - Math.sin(heading) * 0.16, 0, pz - Math.cos(heading) * 0.16)
            seat.rotation.y = heading
            this.panelChairs!.add(seat)
        })
        this.scene.add(this.panelChairs)
    }

    /** Shows the candidate's code or design sketch on the lead interviewer's laptop. */
    showWork(avatar: Avatar, text: string, mode: "code" | "sketch") {
        const laptop = this.laptopOf(avatar)
        if (!laptop) return
        const g = laptop.canvas.getContext("2d")!
        const { width, height } = laptop.canvas
        g.fillStyle = "#0f1217"
        g.fillRect(0, 0, width, height)
        if (mode === "sketch") {
            drawDiagram(g, parseSketch(text), width, height)
        } else {
            g.font = "15px ui-monospace, Consolas, monospace"
            g.textBaseline = "top"
            text.split("\n")
                .slice(0, 22)
                .forEach((line, i) => {
                    g.fillStyle = "#5b6472"
                    g.fillText(String(i + 1).padStart(2, " "), 10, 12 + i * 17)
                    g.fillStyle = /^\s*(def|function|class|return|const|let|for|if|while|select|from|where)\b/i.test(line) ? "#7fd8c9" : "#dfe6ee"
                    g.fillText(line.slice(0, 64), 40, 12 + i * 17)
                })
        }
        laptop.update()
    }

    /** The interviewer's laptop screen (for the coding round). */
    laptopOf(avatar: Avatar) {
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        return this.built.pods[index]?.laptop ?? null
    }

    private setFocus(avatar: Avatar | null) {
        const previous = this.focus
        this.focus = avatar
        if (previous && previous.id !== avatar?.id && !this.panel.some((p) => p.id === previous.id)) {
            const person = this.interviewers.get(previous.id)
            if (person) {
                person.engaged = false
                person.setMood("neutral")
            }
        }
        if (avatar) {
            const person = this.interviewers.get(avatar.id)
            if (person) person.engaged = true
        }
        this.sky.setPeriod(avatar ? 1800 : 480)
        if (!avatar) this.sky.frameMoonFor(false)
        this.host.listening = false
        this.host.thinking = false
    }

    private headOf(avatar: Avatar): THREE.Vector3 {
        const person = this.interviewers.get(avatar.id)
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        const head = person?.headPosition() ?? new THREE.Vector3(POD_X[index], 1.22, SEAT_Z + 0.1)
        head.y = THREE.MathUtils.clamp(head.y, 1.08, 1.42)
        return head
    }

    private seatPose(avatar: Avatar): Pose {
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        // With a panel at the table, the view widens to take them all in.
        const fov = this.panel.length ? 50 : SEATED_FOV
        return { position: new THREE.Vector3(POD_X[index], SEATED_EYE, TABLE_Z + 0.98), look: this.headOf(avatar), fov }
    }

    private metPose(avatar: Avatar): Pose {
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        return { position: new THREE.Vector3(POD_X[index] + 0.2, 1.55, TABLE_Z + 1.7), look: this.headOf(avatar), fov: WIDE_FOV }
    }

    private framePose(avatar: Avatar): Pose {
        const index = AVATARS.findIndex((a) => a.id === avatar.id)
        const x = POD_X[index]
        return { position: new THREE.Vector3(x + 2.1, 2.2, TABLE_Z + 4.4), look: new THREE.Vector3(x, 1.0, TABLE_Z - 0.3), fov: WIDE_FOV }
    }

    private overviewPose(t: number): Pose {
        const a = 0.73 + Math.sin(t * 0.05) * 0.1 + this.pointer.x * 0.05 - this.orbit * 1.1
        const radius = 28.5 - this.orbit * 6
        return {
            position: new THREE.Vector3(Math.sin(a) * radius, 14 - this.pointer.y * 0.8 - this.orbit * 4, Math.cos(a) * radius),
            look: new THREE.Vector3(0, 0.9, -1.5),
            fov: WIDE_FOV,
        }
    }

    private onPointer = (event: PointerEvent) => {
        this.pointer.set((event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1)
        if (this.mode === "photo" && this.photo.dragging) {
            this.photo.yaw -= (event.clientX - this.photo.x) * 0.005
            this.photo.pitch = THREE.MathUtils.clamp(this.photo.pitch + (event.clientY - this.photo.y) * 0.004, -0.2, 1.45)
            this.photo.x = event.clientX
            this.photo.y = event.clientY
        }
    }

    private onKey = (event: KeyboardEvent) => {
        if (!this.controls.isLocked) return
        this.keys.add(event.code)
        if (event.code === "KeyE" && this.near) this.handlers.onPick?.(this.near)
    }

    private onKeyUp = (event: KeyboardEvent) => this.keys.delete(event.code)

    private onPhotoDown = (event: PointerEvent) => {
        if (this.mode !== "photo" || (event.target as HTMLElement)?.closest?.("button, a, input")) return
        this.photo.dragging = true
        this.photo.x = event.clientX
        this.photo.y = event.clientY
    }

    private onPhotoUp = () => {
        this.photo.dragging = false
    }

    private onPhotoWheel = (event: WheelEvent) => {
        if (this.mode !== "photo") return
        this.photo.distance = THREE.MathUtils.clamp(this.photo.distance * Math.exp(event.deltaY * 0.001), 1.2, 80)
    }

    private resize() {
        const { clientWidth: w, clientHeight: h } = this.hostElement
        if (!w || !h) return
        this.pixelRatio = Math.min(window.devicePixelRatio, this.tier.maxPixelRatio) * this.governor.scale
        this.renderer.setPixelRatio(this.pixelRatio)
        this.renderer.setSize(w, h, false)
        this.labels.setSize(w, h)
        this.post.setSize(w, h, this.pixelRatio)
        this.camera.aspect = w / h
        this.applyShift()
    }

    private applyShift() {
        const { clientWidth: w, clientHeight: h } = this.hostElement
        if (Math.abs(this.shiftNow) > 0.001) this.camera.setViewOffset(w, h, -w * this.shiftNow, 0, w, h)
        else this.camera.clearViewOffset()
        this.camera.updateProjectionMatrix()
    }

    private glideTo(pose: Pose, dt: number, smoothTime: number) {
        smoothDamp(this.position, this.velocity, pose.position, smoothTime, dt)
        smoothDamp(this.look, this.lookVelocity, pose.look, smoothTime * 0.7, dt)
        this.fov += (pose.fov - this.fov) * (1 - Math.exp(-3 * dt))
        this.roll *= Math.exp(-4 * dt)
    }

    private updateCamera(dt: number, t: number) {
        if (this.mode === "fly" && this.flight) {
            const f = this.flight
            const k = Math.min(1, (t - f.start) / f.shot.duration)
            const pose = f.shot.sample(k, t)
            const previous = this.position.clone()
            this.position.copy(pose.position)
            this.velocity.copy(pose.position).sub(previous).divideScalar(Math.max(dt, 1e-3))
            this.look.lerp(pose.look, k < 0.02 ? 1 : 1 - Math.exp(-10 * dt))
            this.lookVelocity.set(0, 0, 0)
            this.fov = pose.fov
            this.roll += (pose.roll - this.roll) * (1 - Math.exp(-5 * dt))
            if (k >= 1) {
                this.flight = null
                this.mode = f.seat ? "seated" : "met"
                this.velocity.set(0, 0, 0)
                this.handlers.onArrive?.(f.avatar)
            }
        } else if (this.mode === "walk" && this.controls.isLocked) {
            this.walkStep(dt, t)
            this.position.copy(this.camera.position)
            return
        } else if (this.mode === "seated" && this.focus) {
            // Sitting still: breathing, small shifts of the head, glancing a little with the mouse.
            const pose = this.seatPose(this.focus)
            pose.look.add(new THREE.Vector3(this.pointer.x * 0.32, -this.pointer.y * 0.16, 0))
            pose.position.y += Math.sin(t * 1.35) * 0.004 + Math.sin(t * 0.31) * 0.006
            pose.position.x += Math.sin(t * 0.23) * 0.012
            this.glideTo(pose, dt, 0.45)
        } else if (this.mode === "photo") {
            const p = this.photo
            const offset = new THREE.Vector3(
                Math.sin(p.yaw) * Math.cos(p.pitch),
                Math.sin(p.pitch),
                Math.cos(p.yaw) * Math.cos(p.pitch),
            ).multiplyScalar(p.distance)
            const position = p.target.clone().add(offset)
            position.y = Math.max(position.y, 0.3)
            this.glideTo({ position, look: p.target.clone(), fov: this.fov }, dt, 0.25)
        } else if (this.mode === "farewell" && this.focus) {
            // Up from the chair and back, slowly at first, until the floor floats small over Earth.
            const index = AVATARS.findIndex((a) => a.id === this.focus!.id)
            const k = THREE.MathUtils.smoothstep(t - this.farewellFrom, 0, 14)
            const x = POD_X[index]
            const position = new THREE.Vector3(x + 9 * k, SEATED_EYE + 38 * k * k, TABLE_Z + 0.98 + 34 * k)
            const look = new THREE.Vector3(x * (1 - k), 1.1 - 0.4 * k, TABLE_Z - 1.5 * k)
            this.glideTo({ position, look, fov: SEATED_FOV + (WIDE_FOV + 8 - SEATED_FOV) * k }, dt, 1.2)
        } else if (this.mode === "met" && this.focus) {
            this.glideTo(this.metPose(this.focus), dt, 0.6)
        } else if (this.mode === "frame" && this.focus) {
            this.glideTo(this.framePose(this.focus), dt, 0.9)
        } else {
            this.glideTo(this.overviewPose(t), dt, 1.1)
        }
        this.camera.position.copy(this.position)
        this.camera.up.set(0, 1, 0)
        this.camera.lookAt(this.look)
        if (Math.abs(this.roll) > 1e-4) this.camera.rotateZ(this.roll)
        if (Math.abs(this.camera.fov - this.fov) > 0.01) {
            this.camera.fov = this.fov
            this.camera.updateProjectionMatrix()
        }
    }

    private walkStep(dt: number, t: number) {
        const speed = (this.keys.has("ShiftLeft") ? 3.2 : 1.8) * dt
        if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) this.controls.moveForward(speed)
        if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) this.controls.moveForward(-speed)
        if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) this.controls.moveRight(-speed)
        if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) this.controls.moveRight(speed)
        const p = this.camera.position
        p.x = THREE.MathUtils.clamp(p.x, FLOOR.minX + 0.5, FLOOR.maxX - 0.4)
        p.z = THREE.MathUtils.clamp(p.z, FLOOR.minZ + 0.5, FLOOR.maxZ - 0.3)
        for (const o of this.obstacles) {
            const dx = p.x - o.x
            const dz = p.z - o.z
            const d = Math.hypot(dx, dz)
            const min = o.r + 0.25
            if (d < min && d > 0.0001) {
                p.x = o.x + (dx / d) * min
                p.z = o.z + (dz / d) * min
            }
        }
        p.y = 1.62 + Math.sin(t * 7) * 0.012 * (this.keys.size ? 1 : 0)
        let near: Avatar | null = null
        AVATARS.forEach((avatar) => {
            const person = this.interviewers.get(avatar.id)
            if (person && person.position.distanceTo(new THREE.Vector3(p.x, 0, p.z)) < 2.8) near = avatar
        })
        if (near !== this.near) {
            this.near = near
            this.handlers.onWalkChange?.(true, near)
        }
    }

    /** Sharp, close shadows at the table you are at; the whole floor otherwise. */
    private updateShadows() {
        const close = this.focus && (this.mode === "seated" || this.mode === "met" || this.mode === "frame" || (this.mode === "fly" && this.flight?.seat))
        const index = close && this.focus ? AVATARS.findIndex((a) => a.id === this.focus!.id) : -1
        const sun = this.built.lights.sun
        const s = sun.shadow.camera
        const size = index >= 0 ? 3.4 : 16
        if (s.right !== size) {
            s.left = -size
            s.right = size
            s.top = index >= 0 ? size : 14
            s.bottom = index >= 0 ? -size : -14
            s.updateProjectionMatrix()
            sun.shadow.radius = index >= 0 ? 6 : 4
        }
        sun.target.position.set(index >= 0 ? POD_X[index] : 0, 0, index >= 0 ? TABLE_Z : 0)
        sun.target.updateMatrixWorld()
        // Shadow maps nobody can see are not redrawn.
        sun.shadow.autoUpdate = this.sky.daylight > 0.01
        this.heroLamp.shadow.autoUpdate = index >= 0
        // The hero lamp takes over from that table's own pendant.
        const lamps = this.built.lights.lamps
        if (index !== this.heroPod) this.heroPod = index
        if (index >= 0) {
            const pod = this.built.pods[index]
            this.heroLamp.position.set(pod.x, 2.32, TABLE_Z)
            this.heroLamp.target.position.set(pod.x, 0, TABLE_Z)
            this.heroLamp.target.updateMatrixWorld()
            this.heroLamp.intensity = lamps[index].intensity
            lamps[index].intensity = 0
            // The key light sits above and beside your chair, aimed at their face.
            this.keyLight.position.set(pod.x + 0.7, 1.95, TABLE_Z + 1.15)
            this.keyLight.target.position.set(pod.x, 1.15, INTERVIEWER_Z)
            this.keyLight.target.updateMatrixWorld()
            this.keyLight.angle = this.panel.length ? 1.05 : 0.75
            this.keyLight.intensity = 1.6 + (1 - this.sky.daylight) * 2.2
        } else {
            this.heroLamp.intensity = 0
            this.keyLight.intensity = 0
        }
    }

    /** What the interviewer you are with does while you talk, while they think, and in between. */
    private updateHost(t: number) {
        if (!this.focus) return
        const person = this.interviewers.get(this.focus.id)
        if (!person) return
        const h = this.host
        if (h.listening && t > h.nextNod && !person.speaking) {
            person.nod(0.045 + Math.random() * 0.04, 0.55 + Math.random() * 0.2)
            h.nextNod = t + 3.2 + Math.random() * 4.5
        }
    }

    /** Fades out any floating name or chat line that would sit on top of the page's own words. */
    private declutter() {
        const words = Array.from(document.querySelectorAll(KEEP_CLEAR), (e) => e.getBoundingClientRect())
        for (const label of this.labels.domElement.children) {
            const box = label.getBoundingClientRect()
            const covered =
                box.width > 0 &&
                words.some(
                    (w) =>
                        w.width > 0 &&
                        box.left < w.right + 8 &&
                        box.right > w.left - 8 &&
                        box.top < w.bottom + 6 &&
                        box.bottom > w.top - 6,
                )
            label.classList.toggle("covered", covered)
        }
    }

    private loop = () => {
        if (this.disposed) return
        this.frameId = requestAnimationFrame(this.loop)
        const raw = this.clock.getDelta()
        const dt = Math.min(0.05, raw)
        if (document.hidden) return
        const t = this.clock.elapsedTime
        this.governor.sample(raw)
        if (raw > 0 && raw < 0.5) this.stats.fps += (1 / raw - this.stats.fps) * 0.05
        this.built.tick(t)
        this.sky.update(dt, t, this.camera)
        this.renderer.toneMappingExposure = 1.05 + (1 - this.sky.daylight) * 0.4
        this.crowd?.update(dt, t)
        const close = this.mode === "frame" || this.mode === "fly" || this.mode === "met" || this.mode === "seated"
        this.updateHost(t)
        this.screen.update(dt)
        this.interviewers.forEach((person, id) => {
            const atTable = close && (this.focus?.id === id || this.panel.some((p) => p.id === id))
            // Everyone at your table looks at you.
            person.lookAt = atTable ? this.camera.position : null
            person.update(dt, t)
        })
        const showTags = this.tagsOn && (this.mode === "overview" || this.mode === "walk")
        this.tags.forEach((tag) => (tag.visible = showTags))
        this.updateCamera(dt, t)
        this.updateShadows()
        const shift = this.mode === "overview" || this.mode === "frame" ? this.shiftWanted : 0
        if (Math.abs(shift - this.shiftNow) > 0.0005) {
            this.shiftNow += (shift - this.shiftNow) * (1 - Math.exp(-3 * dt))
            this.applyShift()
        }
        this.post.render(dt, t, this.sky.sunDirection, this.sky.daylight)
        if (this.stats.firstFrameMs === null) this.stats.firstFrameMs = Math.round(performance.now())
        this.labels.render(this.scene, this.camera)
        if (++this.labelFrame % 4 === 0) this.declutter()
    }

    dispose() {
        this.disposed = true
        cancelAnimationFrame(this.frameId)
        this.observer.disconnect()
        window.removeEventListener("pointermove", this.onPointer)
        window.removeEventListener("keydown", this.onKey)
        window.removeEventListener("keyup", this.onKeyUp)
        window.removeEventListener("pointerdown", this.onPhotoDown)
        window.removeEventListener("pointerup", this.onPhotoUp)
        window.removeEventListener("wheel", this.onPhotoWheel)
        this.controls.dispose()
        this.post.dispose()
        this.envTarget?.dispose()
        this.renderer.dispose()
        this.renderer.domElement.remove()
        this.labels.domElement.remove()
    }
}
