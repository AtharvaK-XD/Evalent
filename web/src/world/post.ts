// The camera's own look: what happens to the picture after the scene is drawn.
//
//   scene     drawn once into a multisampled HDR target that keeps its depth
//   AO        ground-truth ambient occlusion: soft contact darkening in corners and under things
//             (high quality only)
//   bloom     bright things glow
//   output    filmic tone mapping into sRGB
//   lens      vignette, faint film grain, and flare from the sun when it is in view and not hidden
//             behind something
//
// Nothing here blurs the picture: no depth of field and no motion blur.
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

const fullScreenVertex = /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`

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
    vertexShader: fullScreenVertex,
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
            vec3 color = texture2D(tDiffuse, vUv).rgb;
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
    private bloom: UnrealBloomPass
    private lens: ShaderPass
    private sunScreen = new THREE.Vector3()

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
        this.lens.uniforms.aspect.value = w / h
    }

    render(dt: number, t: number, sunDirection: THREE.Vector3, daylight: number) {
        const camera = this.camera
        camera.updateMatrixWorld()
        if (this.ao) this.ao.enabled = this.tier.ao
        this.bloom.enabled = this.tier.bloom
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
