// Where the candidate writes during a coding round, or sketches a design during a system design
// round. It floats over the room like everything else; what is written also appears on the
// interviewer's laptop, as if shared on screen, and is sent with each spoken answer.
//
// Sketches are plain lines such as "Client -> API: HTTPS" or "API -> Queue"; each name becomes a
// box and each arrow a connection, drawn as you type.

import * as React from "react"

export interface Diagram {
    nodes: string[]
    edges: { from: string; to: string; label: string }[]
}

export function parseSketch(text: string): Diagram {
    const nodes: string[] = []
    const edges: Diagram["edges"] = []
    const add = (name: string) => {
        const clean = name.trim()
        if (clean && !nodes.includes(clean)) nodes.push(clean)
        return clean
    }
    for (const line of text.split("\n")) {
        const [path, label = ""] = line.split(":")
        const parts = path.split(/->|→/).map((p) => p.trim()).filter(Boolean)
        if (parts.length === 1) add(parts[0])
        for (let i = 0; i + 1 < parts.length; i++) {
            const from = add(parts[i])
            const to = add(parts[i + 1])
            edges.push({ from, to, label: label.trim() })
        }
    }
    return { nodes: nodes.slice(0, 16), edges: edges.slice(0, 24) }
}

/** Lays the boxes out left to right by how far each is from where the arrows start, and draws them. */
export function drawDiagram(g: CanvasRenderingContext2D, diagram: Diagram, width: number, height: number, ink = "#e8f3f1") {
    g.clearRect(0, 0, width, height)
    if (!diagram.nodes.length) return
    const depth = new Map<string, number>(diagram.nodes.map((n) => [n, 0]))
    for (let pass = 0; pass < diagram.nodes.length; pass++) {
        for (const e of diagram.edges) depth.set(e.to, Math.max(depth.get(e.to)!, Math.min(6, depth.get(e.from)! + 1)))
    }
    const columns = Math.max(...depth.values()) + 1
    const byColumn: string[][] = Array.from({ length: columns }, () => [])
    for (const n of diagram.nodes) byColumn[depth.get(n)!].push(n)
    const at = new Map<string, { x: number; y: number }>()
    byColumn.forEach((column, c) =>
        column.forEach((n, r) => at.set(n, { x: ((c + 0.5) / columns) * width, y: ((r + 0.5) / column.length) * height })),
    )
    const boxW = Math.min(150, (width / columns) * 0.72)
    const boxH = 34
    g.lineWidth = 1.5
    g.font = "13px 'Geist Variable', system-ui, sans-serif"
    g.textAlign = "center"
    g.textBaseline = "middle"
    for (const e of diagram.edges) {
        const a = at.get(e.from)!
        const b = at.get(e.to)!
        const angle = Math.atan2(b.y - a.y, b.x - a.x)
        const from = { x: a.x + Math.cos(angle) * (boxW / 2), y: a.y + Math.sin(angle) * (boxH / 2) }
        const to = { x: b.x - Math.cos(angle) * (boxW / 2 + 4), y: b.y - Math.sin(angle) * (boxH / 2 + 4) }
        g.strokeStyle = "rgba(85,214,194,0.9)"
        g.beginPath()
        g.moveTo(from.x, from.y)
        g.lineTo(to.x, to.y)
        g.stroke()
        g.beginPath()
        g.moveTo(to.x, to.y)
        g.lineTo(to.x - Math.cos(angle - 0.4) * 9, to.y - Math.sin(angle - 0.4) * 9)
        g.lineTo(to.x - Math.cos(angle + 0.4) * 9, to.y - Math.sin(angle + 0.4) * 9)
        g.closePath()
        g.fillStyle = "rgba(85,214,194,0.9)"
        g.fill()
        if (e.label) {
            g.fillStyle = "rgba(232,243,241,0.75)"
            g.fillText(e.label, (from.x + to.x) / 2, (from.y + to.y) / 2 - 10)
        }
    }
    for (const [name, p] of at) {
        g.strokeStyle = ink
        g.strokeRect(p.x - boxW / 2, p.y - boxH / 2, boxW, boxH)
        g.fillStyle = ink
        g.fillText(name.length > 20 ? `${name.slice(0, 19)}…` : name, p.x, p.y)
    }
}

export function SketchPad({
    mode,
    value,
    onChange,
    title,
    note,
    children,
}: {
    mode: "code" | "sketch"
    value: string
    onChange: (value: string) => void
    title?: string
    note?: string
    children?: React.ReactNode
}) {
    const canvas = React.useRef<HTMLCanvasElement>(null)
    React.useEffect(() => {
        if (mode !== "sketch" || !canvas.current) return
        const c = canvas.current
        const g = c.getContext("2d")
        if (g) drawDiagram(g, parseSketch(value), c.width, c.height)
    }, [mode, value])
    return (
        <section className="sketch-pad" aria-label={mode === "code" ? "Your code" : "Your design sketch"}>
            <p className="sketch-title">
                {title ?? (mode === "code" ? "Your code" : "Your sketch")}
                <span>
                    {note ??
                        (mode === "code"
                            ? "Write here and talk it through out loud. It goes with your answer."
                            : "One line per connection, like Client -> API: HTTPS. Talk it through out loud.")}
                </span>
            </p>
            {mode === "sketch" && <canvas ref={canvas} width={520} height={260} className="sketch-canvas" />}
            <textarea
                spellCheck={false}
                value={value}
                onChange={(e) => onChange(e.target.value.slice(0, 8000))}
                onKeyDown={(e) => {
                    // Tab indents instead of leaving the editor.
                    if (e.key !== "Tab") return
                    e.preventDefault()
                    const el = e.currentTarget
                    const start = el.selectionStart
                    const next = `${value.slice(0, start)}    ${value.slice(el.selectionEnd)}`
                    onChange(next)
                    requestAnimationFrame(() => el.setSelectionRange(start + 4, start + 4))
                }}
                placeholder={mode === "code" ? "def solve(...):" : "Client -> API: HTTPS\nAPI -> Queue\nQueue -> Worker -> Database"}
                rows={mode === "code" ? 16 : 7}
            />
            {children}
        </section>
    )
}
