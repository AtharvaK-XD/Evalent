// The camera's own look: what happens to the picture after the scene is drawn.
//
//   scene     drawn once into a multisampled HDR target that keeps its depth
//   AO        ground-truth ambient occlusion: soft contact darkening in corners and under things
//             (high quality only)
//   focus     depth of field like a real lens: the person you are talking to is sharp, the room
//             behind softens (in close shots)
//   motion    camera motion blur during drone flights, from depth and last frame's camera
//   bloom     bright things glow
//   output    filmic tone mapping into sRGB
//   lens      vignette, faint film grain, a hint of colour fringing, and flare from the sun when it
//             is in view and not hidden behind something
//
// Every stage can be switched off to fit the machine (see quality.ts).

import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js"
import { CopyShader } from "three/addons/shaders/CopyShader.js"
import type { Tier } from "./quality"

/** Draws the scene into its own target (keeping depth for later passes), then hands the colour on. */
class ScenePass extends Pass {
    readonly target: THREE.WebGLRenderTarget
    private copy = new FullScreenQuad(new THREE.ShaderMaterial(CopyShader))

    constructor(
        private scene: THREE.Scene,
        private camera: THREE.Camera,
        samples: number,
    ) {
        super()
        this.needsSwap = false
        this.target = new THREE.WebGLRenderTarget(1, 1, {
            samples,
            type: THREE.HalfFloatType,
            depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
        })
        this.target.depthTexture!.minFilter = THREE.NearestFilter
        this.target.depthTexture!.magFilter = THREE.NearestFilter
    }

    setSize(width: number, height: number) {
        this.target.setSize(width, height)
    }

    render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
        renderer.setRenderTarget(this.target)
        renderer.clear()
        renderer.render(this.scene, this.camera)
        const material = this.copy.material as THREE.ShaderMaterial
        material.uniforms.tDiffuse.value = this.target.texture
        renderer.setRenderTarget(read)
        this.copy.render(renderer)
    }

    dispose() {
        this.target.dispose()
        this.copy.dispose()
    }
}

const depthHelpers = /* glsl */ `
    #include <packing>
    uniform sampler2D tDepth;
    uniform float cameraNear;
    uniform float cameraFar;
    float viewDepth(vec2 uv) {
        return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, cameraNear, cameraFar);
    }`

const FocusShader = {
    uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        cameraNear: { value: 0.05 },
        cameraFar: { value: 2000 },
        focus: { value: 2 },
        aperture: { value: 12 },
        maxBlur: { value: 10 },
        resolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float focus;
        uniform float aperture;
        uniform float maxBlur;
        uniform vec2 resolution;
        varying vec2 vUv;
        ${depthHelpers}
        float coc(float z) { return min(maxBlur, abs(z - focus) / max(z, 0.001) * aperture); }
        void main() {
            float z = viewDepth(vUv);
            float c = coc(z);
            vec4 center = texture2D(tDiffuse, vUv);
            if (c < 0.6) { gl_FragColor = center; return; }
            vec3 sum = center.rgb;
            float total = 1.0;
            const int N = 28;
            for (int i = 0; i < N; i++) {
                float r = sqrt((float(i) + 0.5) / float(N)) * c;
                float a = float(i) * 2.39996;
                vec2 offset = vec2(cos(a), sin(a)) * r / resolution;
                float zs = viewDepth(vUv + offset);
                // Things in front only spill over if they are blurred enough to reach this far.
                float w = zs >= z - 0.05 ? 1.0 : smoothstep(r - 1.0, r + 1.0, coc(zs));
                sum += texture2D(tDiffuse, vUv + offset).rgb * w;
                total += w;
            }
            gl_FragColor = vec4(sum / total, center.a);
        }`,
}

const MotionShader = {
    uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        cameraNear: { value: 0.05 },
        cameraFar: { value: 2000 },
        inverseViewProjection: { value: new THREE.Matrix4() },
        previousViewProjection: { value: new THREE.Matrix4() },
        strength: { value: 1 },
    },
    vertexShader: FocusShader.vertexShader,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tDepth;
        uniform mat4 inverseViewProjection;
        uniform mat4 previousViewProjection;
        uniform float strength;
        varying vec2 vUv;
        void main() {
            float depth = texture2D(tDepth, vUv).x;
            vec4 clip = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
            vec4 world = inverseViewProjection * clip;
            world /= world.w;
            vec4 before = previousViewProjection * world;
            before /= before.w;
            vec2 velocity = (vUv - (before.xy * 0.5 + 0.5)) * strength;
            float len = length(velocity);
            if (len > 0.035) velocity *= 0.035 / len;
            vec4 sum = vec4(0.0);
            for (int i = 0; i < 9; i++) {
                float k = float(i) / 8.0 - 0.5;
                sum += texture2D(tDiffuse, vUv + velocity * k);
            }
            gl_FragColor = sum / 9.0;
        }`,
}

const LensShader = {
    uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        time: { value: 0 },
        sun: { value: new THREE.Vector2(-10, -10) },
        sunStrength: { value: 0 },
        aspect: { value: 1 },
        grain: { value: 0.022 },
    },
    vertexShader: FocusShader.vertexShader,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tDepth;
        uniform float time;
        uniform vec2 sun;
        uniform float sunStrength;
        uniform float aspect;
        uniform float grain;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        vec3 ghost(vec2 uv, vec2 at, float size, vec3 tint) {
            vec2 d = (uv - at) * vec2(aspect, 1.0);
            return tint * smoothstep(size, size * 0.55, length(d));
        }
        void main() {
            vec2 fromCenter = vUv - 0.5;
            float edge = dot(fromCenter, fromCenter);
            // A little colour fringing towards the edges, as cheap lenses do.
            vec2 shift = fromCenter * edge * 0.012;
            vec3 color;
            color.r = texture2D(tDiffuse, vUv + shift).r;
            color.g = texture2D(tDiffuse, vUv).g;
            color.b = texture2D(tDiffuse, vUv - shift).b;
            // Sun flare, only if the sun is not hidden behind something.
            if (sunStrength > 0.0) {
                float open = 0.0;
                for (int i = 0; i < 9; i++) {
                    vec2 o = vec2(float(i % 3) - 1.0, float(i / 3) - 1.0) * 0.006;
                    open += step(0.99999, texture2D(tDepth, sun + o).x);
                }
                open /= 9.0;
                float s = sunStrength * open;
                if (s > 0.0) {
                    vec2 axis = vec2(0.5) - sun;
                    vec2 d = (vUv - sun) * vec2(aspect, 1.0);
                    color += vec3(1.0, 0.9, 0.75) * exp(-dot(d, d) * 60.0) * 0.35 * s;
                    color += vec3(1.0, 0.85, 0.7) * exp(-abs(d.y) * 260.0) * exp(-abs(d.x) * 5.0) * 0.12 * s;
                    color += ghost(vUv, sun + axis * 0.7, 0.035, vec3(0.08, 0.12, 0.2)) * s;
                    color += ghost(vUv, sun + axis * 1.25, 0.07, vec3(0.1, 0.06, 0.03)) * s;
                    color += ghost(vUv, sun + axis * 1.6, 0.022, vec3(0.05, 0.12, 0.08)) * s;
                    color += ghost(vUv, sun + axis * 2.0, 0.11, vec3(0.04, 0.05, 0.09)) * s;
                }
            }
            color *= 1.0 - smoothstep(0.18, 0.62, edge) * 0.42;
            color += (hash(vUv * 1000.0 + fract(time * 13.7)) - 0.5) * grain;
            gl_FragColor = vec4(color, 1.0);
        }`,
}

export class Post {
    readonly composer: EffectComposer
    private scenePass: ScenePass
    private ao: GTAOPass | null = null
    private focusPass: ShaderPass
    private motionPass: ShaderPass
    private bloom: UnrealBloomPass
    private lens: ShaderPass
    private previous = new THREE.Matrix4()
    private viewProjection = new THREE.Matrix4()
    private sunScreen = new THREE.Vector3()
    /** Distance to keep sharp, in metres; null turns depth of field off. */
    focus: number | null = null
    /** 0..1: how much camera motion blur to show. */
    motion = 0

    constructor(
        private renderer: THREE.WebGLRenderer,
        private scene: THREE.Scene,
        private camera: THREE.PerspectiveCamera,
        private tier: Tier,
    ) {
        this.composer = new EffectComposer(renderer)
        this.scenePass = new ScenePass(scene, camera, tier.msaa)
        this.composer.addPass(this.scenePass)
        if (tier.ao) {
            this.ao = new GTAOPass(scene, camera, 1, 1)
            this.ao.blendIntensity = 0.85
            this.ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12 })
            this.ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 })
            this.composer.addPass(this.ao)
        }
        const depth = this.scenePass.target.depthTexture
        this.focusPass = new ShaderPass(FocusShader)
        this.focusPass.uniforms.tDepth.value = depth
        this.focusPass.enabled = false
        this.composer.addPass(this.focusPass)
        this.motionPass = new ShaderPass(MotionShader)
        this.motionPass.uniforms.tDepth.value = depth
        this.motionPass.enabled = false
        this.composer.addPass(this.motionPass)
        this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.55, 0.96)
        this.bloom.enabled = tier.bloom
        this.composer.addPass(this.bloom)
        this.composer.addPass(new OutputPass())
        this.lens = new ShaderPass(LensShader)
        this.lens.uniforms.tDepth.value = depth
        this.composer.addPass(this.lens)
    }

    setSize(width: number, height: number, pixelRatio: number) {
        this.composer.setPixelRatio(pixelRatio)
        this.composer.setSize(width, height)
        const w = Math.max(1, Math.floor(width * pixelRatio))
        const h = Math.max(1, Math.floor(height * pixelRatio))
        this.scenePass.setSize(w, h)
        this.ao?.setSize(w, h)
        this.focusPass.uniforms.resolution.value.set(w, h)
        // Blur sizes are in pixels; keep the look the same at any resolution.
        this.focusPass.uniforms.aperture.value = 13 * (h / 1080)
        this.focusPass.uniforms.maxBlur.value = Math.max(4, 11 * (h / 1080))
        this.lens.uniforms.aspect.value = w / h
    }

    render(dt: number, t: number, sunDirection: THREE.Vector3, daylight: number) {
        const camera = this.camera
        camera.updateMatrixWorld()
        this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        for (const pass of [this.focusPass, this.motionPass]) {
            pass.uniforms.cameraNear.value = camera.near
            pass.uniforms.cameraFar.value = camera.far
        }
        if (this.ao) this.ao.enabled = this.tier.ao
        this.bloom.enabled = this.tier.bloom
        this.focusPass.enabled = this.tier.dof && this.focus !== null
        if (this.focus !== null) this.focusPass.uniforms.focus.value = this.focus
        this.motionPass.enabled = this.tier.motionBlur && this.motion > 0.01 && dt > 0
        if (this.motionPass.enabled) {
            this.motionPass.uniforms.inverseViewProjection.value.copy(this.viewProjection).invert()
            this.motionPass.uniforms.previousViewProjection.value.copy(this.previous)
            // As if the shutter were open for half of a 60th of a second, whatever the frame rate.
            this.motionPass.uniforms.strength.value = this.motion * Math.min(1.5, 1 / 120 / dt)
        }
        this.previous.copy(this.viewProjection)
        // Where the sun is on screen, for the flare.
        this.sunScreen.copy(camera.position).addScaledVector(sunDirection, 500).project(camera)
        const inFront = this.sunScreen.z < 1 && Math.abs(this.sunScreen.x) < 1.3 && Math.abs(this.sunScreen.y) < 1.3
        this.lens.uniforms.sun.value.set(this.sunScreen.x * 0.5 + 0.5, this.sunScreen.y * 0.5 + 0.5)
        this.lens.uniforms.sunStrength.value = inFront ? daylight : 0
        this.lens.uniforms.time.value = t
        this.composer.render(dt)
    }

    dispose() {
        this.composer.dispose()
        this.scenePass.dispose()
        this.ao?.dispose()
    }
}
