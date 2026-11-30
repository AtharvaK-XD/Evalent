// Small additions to the floor: a glass screen behind your interviewer that shows the question
// and the time left, a space station that passes now and then, and auroras over Earth's pole at
// night. All drawn here, with no downloads.

import * as THREE from "three"

/** A thin, glowing glass screen on a stand behind the interviewer's table. */
export class WallScreen {
    /** Height of the screen's centre above the floor. */
    static readonly HEIGHT = 1.5
    readonly group = new THREE.Group()
    private canvas = document.createElement("canvas")
    private texture: THREE.CanvasTexture
    private material: THREE.MeshBasicMaterial
    private shown = 0
    private wanted = 0
    private last = ""

    constructor() {
        this.canvas.width = 1024
        this.canvas.height = 576
        this.texture = new THREE.CanvasTexture(this.canvas)
        this.texture.colorSpace = THREE.SRGBColorSpace
        this.texture.anisotropy = 4
        this.material = new THREE.MeshBasicMaterial({
            map: this.texture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            toneMapped: false,
        })
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.36), this.material)
        panel.renderOrder = 2
        const metal = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.35, metalness: 0.85 })
        // The stand reaches the floor from a screen centred at HEIGHT.
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, WallScreen.HEIGHT - 0.18, 12), metal)
        pole.position.y = -(WallScreen.HEIGHT + 0.18) / 2
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.02, 24), metal)
        foot.position.y = -WallScreen.HEIGHT + 0.01
        this.group.add(panel, pole, foot)
        this.group.visible = false
    }

    /** Show these lines, or hide the screen (null). */
    show(lines: { title: string; detail: string; time: string; low: boolean } | null) {
        this.wanted = lines ? 1 : 0
        if (!lines) return
        const key = `${lines.title}|${lines.detail}|${lines.time}|${lines.low}`
        if (key === this.last) return
        this.last = key
        const g = this.canvas.getContext("2d")!
        const { width: w, height: h } = this.canvas
        g.clearRect(0, 0, w, h)
        const bg = g.createLinearGradient(0, 0, 0, h)
        bg.addColorStop(0, "rgba(8,18,26,0.9)")
        bg.addColorStop(1, "rgba(5,10,16,0.82)")
        g.fillStyle = bg
        g.fillRect(0, 0, w, h)
        g.strokeStyle = "rgba(85,214,194,0.55)"
        g.lineWidth = 4
        g.strokeRect(2, 2, w - 4, h - 4)
        g.fillStyle = "rgba(85,214,194,0.9)"
        g.fillRect(56, 100, 72, 5)
        g.font = "500 44px 'Geist Variable', 'Segoe UI', sans-serif"
        g.fillStyle = "rgba(200,228,232,0.95)"
        g.fillText(lines.detail, 56, 80)
        g.font = "400 92px 'Instrument Serif', Georgia, serif"
        g.fillStyle = "#f4f9fa"
        wrap(g, lines.title, 56, 210, w - 112, 96, 2)
        g.font = "500 120px 'Geist Mono Variable', Consolas, monospace"
        g.fillStyle = lines.low ? "#ff8a7a" : "#7fe6d6"
        g.textAlign = "right"
        g.fillText(lines.time, w - 56, h - 52)
        g.textAlign = "left"
        this.texture.needsUpdate = true
    }

    update(dt: number) {
        this.shown += (this.wanted - this.shown) * (1 - Math.exp(-4 * dt))
        this.group.visible = this.shown > 0.01
        this.material.opacity = this.shown
    }
}

function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, lineHeight: number, maxLines: number) {
    const words = text.split(/\s+/)
    let line = ""
    let lines = 0
    for (let i = 0; i < words.length; i++) {
        const next = line ? `${line} ${words[i]}` : words[i]
        if (g.measureText(next).width > width && line) {
            lines++
            if (lines === maxLines) {
                g.fillText(`${line}…`, x, y)
                return
            }
            g.fillText(line, x, y)
            y += lineHeight
            line = words[i]
        } else {
            line = next
        }
    }
    if (line) g.fillText(line, x, y)
}

/** A space station that drifts across the sky every few minutes, catching the sun. */
export class PassingStation {
    readonly group = new THREE.Group()
    private start = 40
    private duration = 110
    private from = new THREE.Vector3()
    private to = new THREE.Vector3()

    constructor(private random: () => number) {
        const hull = new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.45, metalness: 0.7 })
        const panelMaterial = new THREE.MeshStandardMaterial({
            color: 0x1d3a6e,
            roughness: 0.25,
            metalness: 0.9,
            emissive: new THREE.Color(0x0a1830),
        })
        const core = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 9, 16), hull)
        core.rotation.z = Math.PI / 2
        const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.35, 10, 40), hull)
        ring.rotation.y = Math.PI / 2
        const truss = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 26), hull)
        this.group.add(core, ring, truss)
        for (const side of [-1, 1]) {
            for (const offset of [-4.5, 4.5]) {
                const panel = new THREE.Mesh(new THREE.BoxGeometry(7, 0.08, 3.2), panelMaterial)
                panel.position.set(offset * 0.9, 0, side * 10.5)
                this.group.add(panel)
            }
        }
        // A blinking light, as real stations have.
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 1.2, 1) }))
        beacon.position.set(4.6, 1.3, 0)
        beacon.name = "beacon"
        this.group.add(beacon)
        this.group.visible = false
        this.plan(this.start)
    }

    private plan(start: number) {
        this.start = start
        const r = this.random
        const height = 40 + r() * 70
        const side = r() < 0.5 ? -1 : 1
        this.from.set(-side * 520, height, -260 - r() * 240)
        this.to.set(side * 520, height + (r() - 0.5) * 60, -220 - r() * 260)
        this.duration = 90 + r() * 50
    }

    update(t: number) {
        const k = (t - this.start) / this.duration
        if (k > 1) {
            this.plan(t + 160 + this.random() * 200)
            this.group.visible = false
            return
        }
        this.group.visible = k >= 0
        if (k < 0) return
        this.group.position.lerpVectors(this.from, this.to, k)
        this.group.rotation.set(0.25, t * 0.02, 0.15)
        const beacon = this.group.getObjectByName("beacon")
        if (beacon) beacon.visible = Math.sin(t * 5) > 0.6
    }
}

/** Soft green and violet light circling Earth's pole, visible when the station is in shadow. */
export function aurora(earthRadius: number) {
    // A ring around the pole, on the curve of the planet at about 67 degrees north.
    const latitude = THREE.MathUtils.degToRad(67)
    const inner = earthRadius * Math.cos(latitude + 0.09)
    const outer = earthRadius * Math.cos(latitude - 0.09)
    const uniforms = {
        time: { value: 0 },
        strength: { value: 0 },
        inner: { value: inner },
        outer: { value: outer },
    }
    const material = new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
            varying vec2 vLocal;
            void main() {
                vLocal = position.xy;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }`,
        // Angle and radius come from the position itself, so the ring has no seam.
        fragmentShader: /* glsl */ `
            uniform float time;
            uniform float strength;
            uniform float inner;
            uniform float outer;
            varying vec2 vLocal;
            void main() {
                float a = atan(vLocal.y, vLocal.x);
                float across = clamp((length(vLocal) - inner) / (outer - inner), 0.0, 1.0);
                float band = sin(a * 7.0 + time * 0.25) * 0.5 + sin(a * 13.0 - time * 0.4) * 0.3 + sin(a * 3.0 + time * 0.1) * 0.2;
                float shape = smoothstep(0.0, 0.5, across) * (1.0 - smoothstep(0.5, 1.0, across));
                float glow = shape * shape * (0.4 + 0.6 * max(band, 0.0));
                vec3 color = mix(vec3(0.15, 1.0, 0.55), vec3(0.6, 0.3, 1.0), smoothstep(0.45, 1.0, across));
                gl_FragColor = vec4(color * glow * strength * 0.7, glow * strength * 0.5);
            }`,
    })
    const mesh = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 160, 1), material)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = earthRadius * Math.sin(latitude) + 3
    mesh.renderOrder = 1
    return { mesh, uniforms }
}
