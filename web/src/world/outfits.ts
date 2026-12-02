// What each interviewer wears: their own suit, or the same suit in another colour. Kept in this
// browser per interviewer.

export const OUTFITS = [
    ["own", "Their own", null],
    ["navy", "Navy", "#3d5a9e"],
    ["charcoal", "Charcoal", "#5d636b"],
    ["brown", "Brown", "#8a5f3f"],
    ["green", "Forest", "#3f6b52"],
    ["burgundy", "Burgundy", "#7d3340"],
] as const

export type OutfitKey = (typeof OUTFITS)[number][0]

const key = (id: string) => `evalent.outfit.${id}`

export function savedOutfit(id: string): OutfitKey {
    const value = typeof localStorage === "undefined" ? null : localStorage.getItem(key(id))
    return OUTFITS.some(([k]) => k === value) ? (value as OutfitKey) : "own"
}

export function saveOutfit(id: string, outfit: OutfitKey) {
    if (outfit === "own") localStorage.removeItem(key(id))
    else localStorage.setItem(key(id), outfit)
}

export function outfitColor(outfit: OutfitKey): string | null {
    return OUTFITS.find(([k]) => k === outfit)?.[2] ?? null
}
