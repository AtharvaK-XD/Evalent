// The interview floor lives once, behind every page, for the whole visit. Pages float on top
// and steer the camera through useStage(): the landing page looks over the floor, setup frames
// the interviewer you pick, and joining a call flies you to their table and sits you down.

import * as React from "react"
import { useLocation } from "react-router-dom"
import type { Lighting } from "./sky"
import type { World } from "./World"

/** Times of day the room can be held at. "live" lets the station's orbit run. */
export const LIGHTING: readonly (readonly [Lighting, string])[] = [
    ["live", "Orbit"],
    ["sunrise", "Sunrise"],
    ["day", "Midday"],
    ["sunset", "Sunset"],
    ["night", "Night"],
]

export function savedLighting(): Lighting {
    const value = localStorage.getItem("evalent.lighting")
    return LIGHTING.some(([key]) => key === value) ? (value as Lighting) : "live"
}

export function saveLighting(kind: Lighting) {
    localStorage.setItem("evalent.lighting", kind)
}

interface StageValue {
    world: World | null
    /** The people have loaded and the floor is on screen. */
    ready: boolean
    failed: boolean
}

const StageContext = React.createContext<StageValue>({ world: null, ready: false, failed: false })

export function StageProvider({ children }: { children: React.ReactNode }) {
    const host = React.useRef<HTMLDivElement>(null)
    const [value, setValue] = React.useState<StageValue>({ world: null, ready: false, failed: false })

    React.useEffect(() => {
        let created: World | null = null
        let cancelled = false
        import("./World")
            .then(({ World }) => {
                if (cancelled) return
                created = new World(host.current!)
                created.setLighting(savedLighting())
                setValue({ world: created, ready: false, failed: false })
                return created.ready.then(() => !cancelled && setValue({ world: created, ready: true, failed: false }))
            })
            .catch((error) => {
                console.error("The interview floor could not load", error)
                if (!cancelled) setValue((current) => ({ ...current, failed: true }))
            })
        return () => {
            cancelled = true
            created?.dispose()
        }
    }, [])

    return (
        <StageContext.Provider value={value}>
            <div ref={host} className={`stage-world ${value.ready ? "ready" : ""}`} aria-hidden="true">
                {!value.ready && !value.failed && <span className="world-wait">Opening the floor…</span>}
            </div>
            {children}
            <PhotoMode world={value.ready ? value.world : null} />
        </StageContext.Provider>
    )
}

export function useStage(): StageValue {
    return React.useContext(StageContext)
}

/** Runs a camera command once the floor exists (again whenever the deps change). */
export function useStageEffect(command: (world: World) => void | (() => void), deps: React.DependencyList) {
    const { world } = useStage()
    React.useEffect(() => {
        if (!world) return
        return command(world) ?? undefined
        // The command is re-created each render; deps decide when it runs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [world, ...deps])
}

/**
 * Photo mode: press P (or the link at the foot of a page) to hide the page, move the camera
 * freely around the floor, and save a picture. Not available during a live interview.
 */
function PhotoMode({ world }: { world: World | null }) {
    const location = useLocation()
    const [on, setOn] = React.useState(false)
    const [saved, setSaved] = React.useState(false)
    const allowed = !!world && !/^\/interview\/[^/]+$/.test(location.pathname)

    const toggle = React.useCallback(
        (next: boolean) => {
            if (!world) return
            if (next) world.startPhoto()
            else world.stopPhoto()
            document.body.classList.toggle("photo-mode", next)
            setOn(next)
            setSaved(false)
        },
        [world],
    )

    React.useEffect(() => {
        if (!allowed) {
            if (on) toggle(false)
            return
        }
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement
            if (target.closest("input, textarea, select, [contenteditable]") || event.ctrlKey || event.metaKey || event.altKey) return
            if (event.key === "p" || event.key === "P") toggle(!on)
            else if (on && event.key === "Escape") toggle(false)
        }
        const onAsk = () => toggle(true)
        window.addEventListener("keydown", onKey)
        window.addEventListener("evalent:photo", onAsk)
        return () => {
            window.removeEventListener("keydown", onKey)
            window.removeEventListener("evalent:photo", onAsk)
        }
    }, [allowed, on, toggle])

    // Leaving the page by a link ends photo mode.
    React.useEffect(() => () => document.body.classList.remove("photo-mode"), [])

    if (!on || !world) return null
    return (
        <div className="photo-bar" role="toolbar" aria-label="Photo mode">
            <span>Drag to turn, scroll to move closer.</span>
            <button
                type="button"
                className="link-strong"
                onClick={() => {
                    const link = document.createElement("a")
                    link.href = world.capture()
                    link.download = `evalent-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`
                    link.click()
                    setSaved(true)
                }}
            >
                {saved ? "Saved. Another?" : "Save picture"}
            </button>
            <button type="button" className="link-soft" onClick={() => toggle(false)}>
                Back to the page (P)
            </button>
        </div>
    )
}
