// How the people are shaded. Rocketbox ships plain Phong materials; these replace them with
// physically based ones tuned per part:
//   skin     light that wraps softly past the shadow line with a warm red tint (light scattering
//            under the skin), plus a second, oilier highlight layer
//   hair     alpha-tested strands with smooth edges (alpha to coverage) and a soft rim sheen; long
//            hair can sway (see attachSway)
//   clothes  fabric sheen so suits catch light at grazing angles like wool does
//   glasses  thin, glossy and see-through

import * as THREE from "three"

interface Options {
    name: string
    map: THREE.Texture | null
    normalMap: THREE.Texture | null
    textureScale?: number
}

const SKIN_LIGHT = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
    "reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );",
    `float wrapped = saturate( ( dot( geometryNormal, directLight.direction ) + 0.42 ) / 1.42 );
	vec3 scatter = max( wrapped - dotNL, 0.0 ) * vec3( 0.9, 0.34, 0.24 ) * directLight.color;
	reflectedLight.directDiffuse += ( irradiance + scatter ) * diffuseBRDF * ( 1.0 - F );`,
)

export function skinMaterial({ name, map, normalMap }: Options) {
    const material = new THREE.MeshPhysicalMaterial({
        name,
        map,
        normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.5,
        metalness: 0,
        specularIntensity: 0.55,
        clearcoat: 0.16,
        clearcoatRoughness: 0.4,
        sheen: 0.2,
        sheenRoughness: 0.5,
        sheenColor: new THREE.Color(0xffc9b6),
        envMapIntensity: 0.8,
    })
    if (!SKIN_LIGHT.includes("wrapped")) return material // three changed its shader; plain PBR still looks fine
    material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <lights_physical_pars_fragment>", SKIN_LIGHT)
    }
    material.customProgramCacheKey = () => "evalent-skin"
    return material
}

export function hairMaterial({ name, map, normalMap }: Options) {
    return new THREE.MeshPhysicalMaterial({
        name,
        map,
        normalMap,
        roughness: 0.55,
        metalness: 0,
        specularIntensity: 0.5,
        sheen: 0.45,
        sheenRoughness: 0.35,
        sheenColor: new THREE.Color(0x6a5a50),
        envMapIntensity: 0.6,
        side: THREE.DoubleSide,
        alphaTest: 0.38,
        alphaToCoverage: true,
        transparent: false,
    })
}

export function clothMaterial({ name, map, normalMap }: Options) {
    return new THREE.MeshPhysicalMaterial({
        name,
        map,
        normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.8,
        metalness: 0,
        specularIntensity: 0.4,
        sheen: 0.55,
        sheenRoughness: 0.65,
        sheenColor: new THREE.Color(0x5c5c5c),
        envMapIntensity: 0.7,
    })
}

export function glassesMaterial({ name, map }: Options) {
    return new THREE.MeshPhysicalMaterial({
        name,
        map,
        roughness: 0.3,
        metalness: 0,
        specularIntensity: 0.35,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
        envMapIntensity: 0.35,
    })
}

/**
 * Lets long hair swing: each hair vertex moves by `offset` (in the mesh's own units) times how
 * free it is to move (the "sway" attribute: 0 at the scalp, 1 at the tips).
 */
export function attachSway(material: THREE.MeshPhysicalMaterial) {
    const offset = { value: new THREE.Vector3() }
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uSway = offset
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nattribute float sway;\nuniform vec3 uSway;")
            .replace("#include <skinning_vertex>", "#include <skinning_vertex>\n\ttransformed += uSway * sway * sway;")
    }
    material.customProgramCacheKey = () => "evalent-hair-sway"
    return offset
}

/**
 * A copy of a clothing material whose fabric takes another colour. Rocketbox bodies keep the suit,
 * shirt, tie and hands in one texture, so only dark, plain fabric is recoloured: skin, white
 * shirts and colourful details (a red tie) keep their own colour. Shading in the texture is kept.
 */
export function outfitMaterial(base: THREE.MeshPhysicalMaterial) {
    const material = base.clone()
    const tint = { value: new THREE.Color() }
    material.userData.tint = tint
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uTint = tint
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec3 uTint;").replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            {
                vec3 c = diffuseColor.rgb;
                float lum = dot(c, vec3(0.299, 0.587, 0.114));
                float hi = max(c.r, max(c.g, c.b));
                float sat = hi > 0.002 ? (hi - min(c.r, min(c.g, c.b))) / hi : 0.0;
                float skin = step(c.b + 0.05, c.r) * step(c.g, c.r) * smoothstep(0.08, 0.16, lum);
                float white = smoothstep(0.3, 0.5, lum);
                float colourful = smoothstep(0.45, 0.7, sat) * smoothstep(0.02, 0.06, lum);
                float fabric = 1.0 - max(skin, max(white, colourful));
                diffuseColor.rgb = mix(c, uTint * (0.1 + lum * 2.4), fabric);
            }`,
        )
    }
    material.customProgramCacheKey = () => "evalent-outfit"
    return material
}
