// Small things people hold and things on the tables, all built in code (no downloads):
// phones, coffee cups, folders, laptops with live screens, notepads, pens, name cards, water.
// Units are metres.

import * as THREE from "three"
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js"

const shared = {
    aluminium: new THREE.MeshPhysicalMaterial({ color: 0xb7bac0, metalness: 0.85, roughness: 0.32 }),
    darkMetal: new THREE.MeshPhysicalMaterial({ color: 0x1c1d21, metalness: 0.6, roughness: 0.35 }),
    ceramic: new THREE.MeshPhysicalMaterial({ color: 0xf4f1ea, roughness: 0.18, clearcoat: 0.6, clearcoatRoughness: 0.15 }),
    coffee: new THREE.MeshPhysicalMaterial({ color: 0x2a160b, roughness: 0.12, clearcoat: 1 }),
    leather: new THREE.MeshPhysicalMaterial({ color: 0x2b211c, roughness: 0.6, sheen: 0.4, sheenColor: new THREE.Color(0x553f33) }),
    paper: new THREE.MeshStandardMaterial({ color: 0xf6f3ec, roughness: 0.9 }),
    penBody: new THREE.MeshPhysicalMaterial({ color: 0x14161c, metalness: 0.4, roughness: 0.25, clearcoat: 1 }),
    glass: new THREE.MeshPhysicalMaterial({
        color: 0xe8f4f6,
        roughness: 0.04,
        metalness: 0,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        envMapIntensity: 1.6,
        side: THREE.DoubleSide,
    }),
    water: new THREE.MeshPhysicalMaterial({ color: 0xcfe9ef, roughness: 0.02, transparent: true, opacity: 0.35, depthWrite: false }),
}

function shadowed<T extends THREE.Object3D>(object: T, cast = true): T {
    object.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
            o.castShadow = cast
            o.receiveShadow = true
        }
    })
    return object
}

function canvas(width: number, height: number, paint: (g: CanvasRenderingContext2D) => void) {
    const c = document.createElement("canvas")
    c.width = width
    c.height = height
    paint(c.getContext("2d")!)
    const texture = new THREE.CanvasTexture(c)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 8
    return { texture, canvas: c }
}

export function phone() {
    const group = new THREE.Group()
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.072, 0.15, 0.008, 3, 0.006), shared.darkMetal)
    const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.066, 0.142),
        new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0x9fc4ff), emissiveIntensity: 0.55, roughness: 0.1 }),
    )
    screen.position.z = 0.0042
    group.add(body, screen)
    return shadowed(group)
}

export function cup(withSaucer = false) {
    const group = new THREE.Group()
    const profile = [
        [0.0, 0.0], [0.03, 0.0], [0.034, 0.004], [0.04, 0.085], [0.041, 0.095], [0.037, 0.095], [0.035, 0.008], [0.0, 0.008],
    ].map(([x, y]) => new THREE.Vector2(x, y))
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 32), shared.ceramic)
    const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.036, 32), shared.coffee)
    coffee.rotation.x = -Math.PI / 2
    coffee.position.y = 0.078
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.005, 10, 20, Math.PI * 1.2), shared.ceramic)
    handle.position.set(0.043, 0.05, 0)
    handle.rotation.z = -Math.PI * 0.6
    group.add(body, coffee, handle)
    if (withSaucer) {
        const saucer = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.055, 0.008, 32), shared.ceramic)
        saucer.position.y = -0.004
        group.add(saucer)
    }
    return shadowed(group)
}

export function folder() {
    const group = new THREE.Group()
    const cover = new THREE.Mesh(new RoundedBoxGeometry(0.235, 0.31, 0.012, 2, 0.004), shared.leather)
    const pages = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.295, 0.008), shared.paper)
    pages.position.z = 0.006
    group.add(cover, pages)
    return shadowed(group)
}

/** Steam rising from a hot drink: a few soft, drifting wisps. */
export function steam() {
    const material = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { time: { value: 0 } },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
                mv.xy += position.xy;
                gl_Position = projectionMatrix * mv;
            }`,
        fragmentShader: /* glsl */ `
            uniform float time;
            varying vec2 vUv;
            float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            float noise(vec2 p) {
                vec2 i = floor(p), f = fract(p);
                vec2 u = f * f * (3.0 - 2.0 * f);
                return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
            }
            void main() {
                vec2 p = vUv;
                float rise = time * 0.35;
                float sway = (noise(vec2(p.y * 3.0 - rise, 1.7)) - 0.5) * 0.35 * p.y;
                float x = (p.x - 0.5 - sway) * 2.0;
                float wisp = noise(vec2(x * 3.0, p.y * 4.0 - rise * 3.0)) * noise(vec2(x * 6.0 + 3.0, p.y * 7.0 - rise * 4.0));
                float body = smoothstep(1.0, 0.0, abs(x) * (1.6 - p.y)) * smoothstep(0.0, 0.15, p.y) * smoothstep(1.0, 0.45, p.y);
                gl_FragColor = vec4(vec3(0.95), wisp * body * 0.25);
            }`,
    })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 0.14).translate(0, 0.07, 0), material)
    mesh.renderOrder = 5
    return { mesh, tick: (t: number) => (material.uniforms.time.value = t) }
}

export function waterGlass() {
    const group = new THREE.Group()
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.03, 0.12, 28, 1, true), shared.glass)
    glass.position.y = 0.06
    const bottom = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.01, 28), shared.glass)
    bottom.position.y = 0.005
    const water = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.029, 0.07, 28), shared.water)
    water.position.y = 0.045
    group.add(bottom, water, glass)
    return group
}

/** A pad with a few lines of handwritten notes on it, and a pen. */
export function notepad(seed = 1) {
    const group = new THREE.Group()
    let s = seed
    const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
    const { texture } = canvas(256, 360, (g) => {
        g.fillStyle = "#f8f6ef"
        g.fillRect(0, 0, 256, 360)
        g.strokeStyle = "rgba(90,130,190,0.35)"
        g.lineWidth = 1
        for (let y = 40; y < 360; y += 18) {
            g.beginPath()
            g.moveTo(0, y)
            g.lineTo(256, y)
            g.stroke()
        }
        g.strokeStyle = "rgba(220,90,90,0.4)"
        g.beginPath()
        g.moveTo(30, 0)
        g.lineTo(30, 360)
        g.stroke()
        g.strokeStyle = "rgba(25,35,70,0.75)"
        g.lineWidth = 1.4
        for (let line = 0; line < 9; line++) {
            const y = 36 + line * 18
            let x = 38
            const end = 90 + r() * 150
            g.beginPath()
            g.moveTo(x, y)
            while (x < end) {
                const w = 5 + r() * 9
                g.bezierCurveTo(x + w * 0.3, y - 6 * r(), x + w * 0.6, y + 3 * r(), x + w, y - 2 * r())
                x += w + (r() < 0.2 ? 6 : 0)
                if (r() < 0.2) g.moveTo(x, y)
            }
            g.stroke()
        }
    })
    const page = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.008, 0.21), [
        shared.paper,
        shared.paper,
        new THREE.MeshStandardMaterial({ map: texture, roughness: 0.92 }),
        shared.paper,
        shared.paper,
        shared.paper,
    ])
    page.position.y = 0.004
    const pen = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.004, 0.14, 12), shared.penBody)
    pen.rotation.z = Math.PI / 2
    pen.rotation.y = 0.5
    pen.position.set(0.1, 0.006, 0.02)
    group.add(page, pen)
    return shadowed(group)
}

/** A folded card that faces the candidate with the interviewer's name. */
export function nameCard(name: string, title: string) {
    const { texture } = canvas(512, 160, (g) => {
        g.fillStyle = "#f4f1ea"
        g.fillRect(0, 0, 512, 160)
        g.fillStyle = "#1d2128"
        g.font = "400 64px 'Instrument Serif', Georgia, serif"
        g.textAlign = "center"
        g.fillText(name, 256, 82)
        g.font = "500 24px 'Geist Variable', system-ui, sans-serif"
        g.fillStyle = "#4b5563"
        g.fillText(title, 256, 124)
    })
    const card = new THREE.Group()
    const face = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.85 })
    for (const side of [1, -1]) {
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.05), side > 0 ? face : shared.paper)
        panel.position.set(0, 0.023, side * 0.008)
        panel.rotation.x = side * -0.33
        if (side < 0) panel.rotation.y = Math.PI
        card.add(panel)
    }
    return shadowed(card)
}

export interface Laptop {
    group: THREE.Group
    /** Draws onto the screen; call update() afterwards. */
    canvas: HTMLCanvasElement
    update: () => void
    setOpen: (amount: number) => void
}

/** A laptop whose screen is a live canvas (notes for the interviewer, code in a coding round). */
export function laptop(open = 1): Laptop {
    const group = new THREE.Group()
    const base = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.016, 0.22, 2, 0.006), shared.aluminium)
    base.position.y = 0.008
    const keys = new THREE.Mesh(
        new THREE.PlaneGeometry(0.27, 0.1),
        new THREE.MeshStandardMaterial({ color: 0x23252a, roughness: 0.7 }),
    )
    keys.rotation.x = -Math.PI / 2
    keys.position.set(0, 0.0165, -0.025)
    const hinge = new THREE.Group()
    hinge.position.set(0, 0.016, -0.108)
    const lid = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.21, 0.008, 2, 0.005), shared.aluminium)
    lid.position.set(0, 0.105, -0.004)
    const { texture, canvas: screenCanvas } = canvas(640, 400, (g) => {
        g.fillStyle = "#0f1217"
        g.fillRect(0, 0, 640, 400)
    })
    const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.296, 0.185),
        new THREE.MeshStandardMaterial({ map: texture, emissiveMap: texture, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.15 }),
    )
    screen.position.set(0, 0.106, 0.0005)
    hinge.add(lid, screen)
    group.add(base, keys, hinge)
    const setOpen = (amount: number) => {
        hinge.rotation.x = -THREE.MathUtils.lerp(Math.PI / 2 - 0.02, -0.32, amount)
        screen.visible = amount > 0.3
    }
    setOpen(open)
    return {
        group: shadowed(group),
        canvas: screenCanvas,
        update: () => (texture.needsUpdate = true),
        setOpen,
    }
}

/** Fills a laptop screen with a quiet notes app, as an interviewer would have open. */
export function drawNotes(target: HTMLCanvasElement, title: string, seed = 3) {
    const g = target.getContext("2d")!
    let s = seed
    const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
    g.fillStyle = "#f5f4f0"
    g.fillRect(0, 0, target.width, target.height)
    g.fillStyle = "#e7e4dc"
    g.fillRect(0, 0, 170, target.height)
    g.fillStyle = "#1d2128"
    g.font = "600 22px system-ui, sans-serif"
    g.fillText(title, 196, 52)
    g.fillStyle = "#9aa0a8"
    for (let i = 0; i < 9; i++) g.fillRect(18, 30 + i * 34, 100 + r() * 40, 10)
    g.fillStyle = "#4b5563"
    for (let i = 0; i < 10; i++) g.fillRect(196, 84 + i * 28, 140 + r() * 260, 9)
}
