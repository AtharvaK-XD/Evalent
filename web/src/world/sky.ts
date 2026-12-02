// Everything outside the windows, and the light it sends in.
//
// The floor is a station in orbit. As it goes round, the sun sweeps across the sky: shadows move
// across the floor, the light warms near the horizon, and when the station passes into Earth's
// shadow it is night: the sun is gone, the pendant lamps take over and the cities glow on Earth.
//   - sky: ESO's Milky Way panorama (S. Brunier, CC BY 4.0)
//   - moon: NASA-derived colour and height maps (via the three.js examples)
//   - Earth: drawn by a shader (continents, oceans that catch the sun, clouds, atmosphere, city
//     lights), so it needs no downloads
//   - shooting stars now and then, drifting dust near the room

import * as THREE from "three"
import { aurora, PassingStation } from "./extras"
import type { Space } from "./assets"

export interface Lights {
    sun: THREE.DirectionalLight
    fill: THREE.HemisphereLight
    lamps: THREE.SpotLight[]
    bulbs: THREE.MeshBasicMaterial[]
}

const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
float fbm(vec3 p) {
    float sum = 0.0, amp = 0.5;
    for (int i = 0; i < 6; i++) { sum += amp * snoise(p); p *= 2.03; amp *= 0.5; }
    return sum;
}`

function earth(radius: number) {
    const uniforms = {
        sunDirection: { value: new THREE.Vector3(1, 0.3, 0.2).normalize() },
        time: { value: 0 },
    }
    const surface = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: /* glsl */ `
            varying vec3 vDir;
            varying vec3 vNormalW;
            varying vec3 vPositionW;
            void main() {
                vDir = normalize(position);
                vNormalW = normalize(mat3(modelMatrix) * normal);
                vec4 world = modelMatrix * vec4(position, 1.0);
                vPositionW = world.xyz;
                gl_Position = projectionMatrix * viewMatrix * world;
            }`,
        fragmentShader: /* glsl */ `
            uniform vec3 sunDirection;
            uniform float time;
            varying vec3 vDir;
            varying vec3 vNormalW;
            varying vec3 vPositionW;
            ${NOISE}
            void main() {
                vec3 p = vDir;
                float h = fbm(p * 1.7 + vec3(3.1, 1.2, 7.4)) + 0.18 * snoise(p * 9.0);
                float land = smoothstep(0.04, 0.08, h);
                float coast = smoothstep(-0.06, 0.04, h);
                float lat = abs(p.y);
                float ice = smoothstep(0.8, 0.88, lat + 0.06 * snoise(p * 6.0));
                float dry = smoothstep(0.15, 0.4, 1.0 - abs(lat - 0.3) * 4.0) * smoothstep(0.0, 0.3, snoise(p * 3.0 + 9.0) + 0.2);
                vec3 deep = vec3(0.015, 0.06, 0.14);
                vec3 shallow = vec3(0.03, 0.17, 0.27);
                vec3 ocean = mix(deep, shallow, coast * (1.0 - land));
                vec3 green = mix(vec3(0.09, 0.16, 0.06), vec3(0.17, 0.22, 0.09), smoothstep(0.1, 0.5, h));
                vec3 desert = vec3(0.5, 0.41, 0.27);
                vec3 rock = vec3(0.32, 0.29, 0.26);
                vec3 ground = mix(green, desert, dry);
                ground = mix(ground, rock, smoothstep(0.35, 0.55, h));
                vec3 albedo = mix(ocean, ground, land);
                albedo = mix(albedo, vec3(0.9, 0.93, 0.96), ice);

                vec3 n = normalize(vNormalW);
                vec3 view = normalize(cameraPosition - vPositionW);
                vec3 sun = normalize(sunDirection);
                float ndl = dot(n, sun);
                float day = smoothstep(-0.12, 0.2, ndl);

                // Clouds drift; their shadows darken the ground a touch.
                vec3 q = p + vec3(time * 0.004, 0.0, time * 0.002);
                float cloud = smoothstep(0.08, 0.6, fbm(q * 3.2) + 0.25 * snoise(q * 11.0));
                vec3 color = albedo * (max(ndl, 0.0) * 1.35 + 0.015) * (1.0 - cloud * 0.35);
                float spec = pow(max(dot(reflect(-sun, n), view), 0.0), 70.0) * (1.0 - land) * (1.0 - ice) * (1.0 - cloud);
                color += vec3(1.0, 0.92, 0.78) * spec * 1.6 * day;
                color = mix(color, vec3(1.0) * (max(ndl, 0.0) * 1.15 + 0.02), cloud * 0.92);

                // Cities on the night side.
                float cities = smoothstep(0.55, 0.85, snoise(p * 48.0) * 0.6 + snoise(p * 14.0) * 0.6) * land * (1.0 - ice) * (1.0 - dry * 0.7);
                color += vec3(1.0, 0.62, 0.28) * cities * (1.0 - day) * (1.0 - cloud * 0.8) * 0.9;

                // The thin blue atmosphere at the edge, brightest on the sunlit side.
                float rim = pow(1.0 - max(dot(n, view), 0.0), 2.6);
                color += vec3(0.28, 0.55, 1.0) * rim * (smoothstep(-0.3, 0.4, ndl) * 1.4 + 0.04);
                gl_FragColor = vec4(color, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }`,
    })
    const halo = new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
            varying vec3 vNormalW;
            varying vec3 vPositionW;
            void main() {
                vNormalW = normalize(mat3(modelMatrix) * normal);
                vec4 world = modelMatrix * vec4(position, 1.0);
                vPositionW = world.xyz;
                gl_Position = projectionMatrix * viewMatrix * world;
            }`,
        fragmentShader: /* glsl */ `
            uniform vec3 sunDirection;
            varying vec3 vNormalW;
            varying vec3 vPositionW;
            void main() {
                vec3 n = normalize(vNormalW);
                vec3 view = normalize(cameraPosition - vPositionW);
                float edge = pow(max(dot(-n, view), 0.0), 5.0);
                float lit = smoothstep(-0.35, 0.5, dot(-n, normalize(sunDirection)));
                gl_FragColor = vec4(vec3(0.3, 0.58, 1.0) * edge * (lit * 1.3 + 0.05), 1.0);
            }`,
    })
    const group = new THREE.Group()
    const ball = new THREE.Mesh(new THREE.SphereGeometry(radius, 128, 96), surface)
    const glow = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.035, 96, 64), halo)
    group.add(ball, glow)
    return { group, ball, uniforms }
}

function rand(seed: number) {
    let s = seed
    return () => {
        s = (s * 16807) % 2147483647
        return (s - 1) / 2147483646
    }
}

export type Lighting = "live" | "sunrise" | "day" | "sunset" | "night"

const LIGHTING_PHASES: Record<Exclude<Lighting, "live">, number> = {
    sunrise: 0.93,
    day: 0.25,
    sunset: 0.57,
    night: 0.75,
}

export class Sky {
    readonly group = new THREE.Group()
    /** 0 at night (the station in Earth's shadow), 1 in full sunlight. */
    daylight = 1
    /** Where the sun is, as a direction from the floor. */
    readonly sunDirection = new THREE.Vector3()
    private skyMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide, depthWrite: false })
    // The moon is lit by the sun itself, not by the room's light (which fades when the station is
    // in Earth's shadow): a lunar surface model with its craters from the height map.
    private moonMaterial = new THREE.ShaderMaterial({
        uniforms: {
            map: { value: null as THREE.Texture | null },
            height: { value: null as THREE.Texture | null },
            sunDirection: { value: new THREE.Vector3(1, 0.3, 0.2) },
            ready: { value: 0 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            varying vec3 vNormalW;
            varying vec3 vTangentW;
            void main() {
                vUv = uv;
                vNormalW = normalize(mat3(modelMatrix) * normal);
                vTangentW = normalize(mat3(modelMatrix) * vec3(-position.z, 0.0, position.x));
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }`,
        fragmentShader: /* glsl */ `
            uniform sampler2D map;
            uniform sampler2D height;
            uniform vec3 sunDirection;
            uniform float ready;
            varying vec2 vUv;
            varying vec3 vNormalW;
            varying vec3 vTangentW;
            void main() {
                vec3 n = normalize(vNormalW);
                vec3 t = normalize(vTangentW - n * dot(vTangentW, n));
                vec3 b = cross(n, t);
                vec2 texel = vec2(1.0 / 2048.0, 1.0 / 1024.0);
                float h = texture2D(height, vUv).r;
                float hx = texture2D(height, vUv + vec2(texel.x, 0.0)).r - h;
                float hy = texture2D(height, vUv + vec2(0.0, texel.y)).r - h;
                vec3 bumped = normalize(n - (t * hx + b * hy) * 6.0);
                vec3 albedo = ready > 0.5 ? texture2D(map, vUv).rgb : vec3(0.25);
                float light = max(dot(bumped, normalize(sunDirection)), 0.0);
                vec3 color = albedo * (light * 1.45 + 0.012);
                gl_FragColor = vec4(color, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }`,
    })
    private moon: THREE.Mesh
    private earth: ReturnType<typeof earth>
    private sunDisc: THREE.Sprite
    private motes: THREE.Points
    private streaks: { line: THREE.Line; start: number; length: number; from: THREE.Vector3; dir: THREE.Vector3 }[] = []
    private nextStreak = 6
    private phase = 0.12
    private period = 480
    private wanted = new THREE.Quaternion()
    private random = rand(23)
    private moonHome: THREE.Vector3
    private station: PassingStation
    private aurora: ReturnType<typeof aurora>
    /** A chosen time of day holds the sun there; null lets the orbit run. */
    private pinned: number | null = null
    /** How long the chosen time of day has held, so sunrise and sunset light can creep on. */
    private pinnedFor = 0
    private drifts = false

    constructor(private lights: Lights) {
        const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 64, 40), this.skyMaterial)
        // The galactic centre sits behind the floor and the band crosses the view diagonally.
        sky.quaternion.set(-0.2413, -0.3553, 0.8329, -0.349)
        sky.renderOrder = -10
        this.group.add(sky)

        this.moon = new THREE.Mesh(new THREE.SphereGeometry(70, 128, 96), this.moonMaterial)
        this.moonHome = new THREE.Vector3(-150, -70, -320)
        this.moon.position.copy(this.moonHome)
        this.moon.rotation.set(0.1, -1.9, 0.05)
        this.group.add(this.moon)

        // Far below the station, so it fills the lower sky on the way in and from above the floor.
        this.earth = earth(200)
        this.earth.group.position.set(-20, -300, -560)
        this.earth.group.rotation.set(0.35, 0, 0.2)
        this.group.add(this.earth.group)
        this.aurora = aurora(200)
        this.earth.group.add(this.aurora.mesh)
        this.station = new PassingStation(rand(41))
        this.group.add(this.station.group)

        // The sun itself: a bright disc (bloom turns it into glare).
        const c = document.createElement("canvas")
        c.width = c.height = 128
        const g = c.getContext("2d")!
        const gradient = g.createRadialGradient(64, 64, 0, 64, 64, 64)
        gradient.addColorStop(0, "rgba(255,255,255,1)")
        gradient.addColorStop(0.12, "rgba(255,250,235,1)")
        gradient.addColorStop(0.2, "rgba(255,225,180,0.35)")
        gradient.addColorStop(1, "rgba(255,200,150,0)")
        g.fillStyle = gradient
        g.fillRect(0, 0, 128, 128)
        const sunTexture = new THREE.CanvasTexture(c)
        sunTexture.colorSpace = THREE.SRGBColorSpace
        this.sunDisc = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: sunTexture, color: new THREE.Color(6, 5.6, 5), transparent: true, depthWrite: false, fog: false }),
        )
        this.sunDisc.scale.setScalar(70)
        this.sunDisc.renderOrder = -5

        // Dust near the room, catching light as it drifts.
        const r = rand(11)
        const dust = new Float32Array(600 * 3)
        for (let i = 0; i < 600; i++) dust.set([(r() - 0.5) * 70, (r() - 0.5) * 30, (r() - 0.5) * 60], i * 3)
        const dustGeometry = new THREE.BufferGeometry()
        dustGeometry.setAttribute("position", new THREE.BufferAttribute(dust, 3))
        this.motes = new THREE.Points(
            dustGeometry,
            new THREE.PointsMaterial({ size: 0.05, color: 0x9fc9d6, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending }),
        )

        for (let i = 0; i < 2; i++) {
            const geometry = new THREE.BufferGeometry()
            geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3))
            geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array([4, 4, 4.4, 0, 0, 0]), 3))
            const line = new THREE.Line(
                geometry,
                new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
            )
            line.visible = false
            line.frustumCulled = false
            this.group.add(line)
            this.streaks.push({ line, start: -10, length: 0, from: new THREE.Vector3(), dir: new THREE.Vector3() })
        }
    }

    /** Things that stay with the room rather than turning with the sky. */
    get near(): THREE.Object3D[] {
        return [this.motes, this.sunDisc]
    }

    apply(textures: Space) {
        this.skyMaterial.map = textures.sky
        this.skyMaterial.color.setRGB(0.85, 0.85, 0.9)
        this.skyMaterial.needsUpdate = true
        this.moonMaterial.uniforms.map.value = textures.moon
        this.moonMaterial.uniforms.height.value = textures.moonBump
        this.moonMaterial.uniforms.ready.value = 1
    }

    /** How long a full orbit takes, in seconds (slower during an interview). */
    setPeriod(seconds: number) {
        this.period = seconds
    }

    /**
     * Turn the sky so the moon shows through the window behind the interviewer you sit with
     * (null: back to where it hangs over the floor).
     */
    frameMoonFor(seated: boolean) {
        if (!seated) {
            this.wanted.identity()
            return
        }
        const home = this.moonHome.clone().normalize()
        const target = new THREE.Vector3(0.34, 0.2, -1).normalize()
        this.wanted.setFromUnitVectors(home, target)
    }

    /**
     * Hold the light at a time of day, or let the orbit run ("live"). Phases follow the sun's path
     * in update(): sunrise low on one horizon, midday overhead, sunset low on the other, night
     * in Earth's shadow.
     */
    setLighting(kind: Lighting) {
        this.pinned = kind === "live" ? null : LIGHTING_PHASES[kind]
        this.pinnedFor = 0
        this.drifts = kind === "sunrise" || kind === "sunset"
    }

    update(dt: number, t: number, camera: THREE.Camera) {
        if (this.pinned === null) {
            this.phase = (this.phase + dt / this.period) % 1
        } else {
            // Ease the long way round as the sun would, never jumping.
            // At sunrise and sunset the light moves across the table over a long interview.
            this.pinnedFor += dt
            const drift = this.drifts ? Math.min(0.035, (this.pinnedFor / 2400) * 0.035) : 0
            let delta = (this.pinned + drift - this.phase + 1) % 1
            if (delta > 0.5) delta -= 1
            this.phase = (this.phase + delta * (1 - Math.exp(-0.8 * dt)) + 1) % 1
        }
        // The sun's path: up from one horizon, over, and down behind Earth for a shorter night.
        const angle = this.phase * Math.PI * 2
        const elevation = Math.sin(angle) * 0.85 + 0.42
        const sun = this.sunDirection.set(Math.cos(angle) * 0.82, elevation, -0.45 + Math.cos(angle) * 0.25).normalize()
        this.daylight = THREE.MathUtils.smoothstep(sun.y, -0.06, 0.16)

        const { sun: light, fill, lamps, bulbs } = this.lights
        light.position.copy(light.target.position).addScaledVector(sun, 40)
        const low = 1 - THREE.MathUtils.smoothstep(sun.y, 0.05, 0.5)
        light.color.setRGB(1, 0.94 - low * 0.26, 0.86 - low * 0.42)
        // (Its shadow stays on even at night: switching it would recompile every material.)
        light.intensity = 2.3 * this.daylight
        fill.intensity = 0.3 + 0.14 * this.daylight
        fill.color.setRGB(0.42 + 0.2 * this.daylight, 0.52 + 0.2 * this.daylight, 0.8)
        const lamp = 1.2 + (1 - this.daylight) * 2.2
        for (const l of lamps) l.intensity = lamp
        for (const b of bulbs) b.color.setRGB(1, 0.84, 0.63).multiplyScalar(1.2 + (1 - this.daylight) * 1.6)

        // The sky's own slow turning (and the moon moving into a window during a call).
        this.group.quaternion.slerp(this.wanted, 1 - Math.exp(-0.35 * dt))
        this.earth.uniforms.sunDirection.value.copy(sun)
        this.moonMaterial.uniforms.sunDirection.value.copy(sun)
        this.earth.uniforms.time.value = t
        this.earth.ball.rotation.y = t * 0.004
        this.moon.rotation.y = -1.9 + t * 0.004
        this.station.update(t)
        this.aurora.uniforms.time.value = t
        this.aurora.uniforms.strength.value = 1 - this.daylight
        this.sunDisc.position.copy(camera.position).addScaledVector(sun, 820)
        this.sunDisc.material.opacity = this.daylight
        this.motes.rotation.y = t * 0.006
        this.motes.position.y = Math.sin(t * 0.1) * 0.4
        this.updateStreaks(t)
    }

    private updateStreaks(t: number) {
        if (t > this.nextStreak) {
            const free = this.streaks.find((s) => t - s.start > s.length)
            if (free) {
                const a = this.random() * Math.PI * 2
                const e = 0.15 + this.random() * 0.6
                free.from.set(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)).multiplyScalar(780)
                free.dir.set(this.random() - 0.5, -0.4 - this.random() * 0.4, this.random() - 0.5).normalize()
                free.start = t
                free.length = 0.6 + this.random() * 0.5
            }
            this.nextStreak = t + 7 + this.random() * 14
        }
        for (const s of this.streaks) {
            const k = (t - s.start) / s.length
            s.line.visible = k >= 0 && k <= 1
            if (!s.line.visible) continue
            const head = s.from.clone().addScaledVector(s.dir, k * 160)
            const tail = head.clone().addScaledVector(s.dir, -40 * Math.sin(k * Math.PI))
            const positions = s.line.geometry.getAttribute("position") as THREE.BufferAttribute
            positions.setXYZ(0, head.x, head.y, head.z)
            positions.setXYZ(1, tail.x, tail.y, tail.z)
            positions.needsUpdate = true
            ;(s.line.material as THREE.LineBasicMaterial).opacity = Math.sin(k * Math.PI)
        }
    }
}
