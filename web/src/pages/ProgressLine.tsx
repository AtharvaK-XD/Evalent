// Your scores over time, as one glowing line floating over the room (no axes boxes, no grid).

import { avatarById } from "../call/avatars"
import type { Interview } from "../lib/api"

export function ProgressLine({ interviews }: { interviews: Interview[] }) {
    const scored = interviews.filter((i) => i.score !== null).sort((a, b) => a.created_at.localeCompare(b.created_at))
    if (scored.length < 2) {
        return scored.length === 1 ? (
            <p className="progress-note">One scored interview so far ({scored[0].score}/100). Do another to see your progress.</p>
        ) : null
    }
    const width = 720
    const height = 170
    const pad = 18
    const x = (i: number) => pad + (i / (scored.length - 1)) * (width - pad * 2)
    const y = (score: number) => height - pad - (score / 100) * (height - pad * 2)
    const points = scored.map((item, i) => [x(i), y(item.score!)] as const)
    const path = points.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ")
    const change = scored[scored.length - 1].score! - scored[0].score!
    const best = Math.max(...scored.map((s) => s.score!))
    return (
        <section className="progress" aria-label="Your scores over time">
            <p className="progress-note">
                {change > 0 ? `Up ${change} points since your first scored interview.` : change < 0 ? `Down ${-change} points since your first; the last one was harder.` : "Holding steady."}{" "}
                Best so far: {best}.
            </p>
            <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Scores: ${scored.map((s) => s.score).join(", ")}`}>
                <defs>
                    <linearGradient id="progress-fill" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0" stopColor="rgb(85 214 194 / 0.28)" />
                        <stop offset="1" stopColor="rgb(85 214 194 / 0)" />
                    </linearGradient>
                </defs>
                <line x1={pad} x2={width - pad} y1={y(75)} y2={y(75)} className="progress-ready" />
                <text x={width - pad} y={y(75) - 6} textAnchor="end" className="progress-label">
                    ready
                </text>
                <path d={`${path} L${x(scored.length - 1)},${height - pad} L${pad},${height - pad} Z`} fill="url(#progress-fill)" />
                <path d={path} className="progress-line" />
                {points.map(([px, py], i) => (
                    <g key={scored[i].id}>
                        <circle cx={px} cy={py} r={4.5} className="progress-dot" />
                        <text x={px} y={py - 11} textAnchor="middle" className="progress-label">
                            {scored[i].score}
                        </text>
                        <text x={px} y={height - 2} textAnchor="middle" className="progress-who">
                            {avatarById(scored[i].interviewer).name[0]}
                        </text>
                    </g>
                ))}
            </svg>
        </section>
    )
}
