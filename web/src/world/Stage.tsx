// The interview floor lives once, behind every page, for the whole visit. Pages float on top
// and steer the camera through useStage(): the landing page looks over the floor, setup frames
// the interviewer you pick, and joining a call flies you to their table and sits you down.

import * as React from "react"
import type { World } from "./World"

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
