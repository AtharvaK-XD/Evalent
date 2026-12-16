// Email and password accounts, kept by the Evalent backend (/auth/...).

import { CONFIG } from "./config"

export const PATHS = { login: "/login", history: "/history" }

interface Session {
    access_token: string
    refresh_token: string
    /** Unix time in seconds. */
    expires_at: number
}

const SESSION_KEY = "evalent-session"
/** Refresh a little before the token runs out. */
const EXPIRY_MARGIN = 60

class AuthError extends Error {
    status: number

    constructor(status: number, message: string) {
        super(message)
        this.status = status
    }
}

const now = () => Math.floor(Date.now() / 1000)

function readSession(): Session | null {
    try {
        const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null")
        return session?.access_token && session?.refresh_token ? session : null
    } catch {
        return null
    }
}

function saveSession(data: any): Session {
    const session: Session = {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: data.expires_at ?? now() + 3600,
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    return session
}

async function request(path: string, body: unknown): Promise<any> {
    let response: Response
    try {
        response = await fetch(`${CONFIG.apiUrl.replace(/\/+$/, "")}/auth/${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        })
    } catch {
        throw new AuthError(0, "Cannot reach Evalent. Check your connection.")
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) {
        const detail = typeof data?.detail === "string" ? data.detail : null
        throw new AuthError(response.status, detail ?? "Something went wrong. Please try again.")
    }
    return data
}

let refreshing: Promise<string | null> | null = null

async function refresh(old: Session): Promise<string | null> {
    try {
        return saveSession(await request("refresh", { refresh_token: old.refresh_token })).access_token
    } catch (error) {
        // Another tab may have refreshed first; its session is then the good one.
        const latest = readSession()
        if (latest && latest.refresh_token !== old.refresh_token) return latest.access_token
        if (error instanceof AuthError && [400, 401, 403].includes(error.status)) {
            localStorage.removeItem(SESSION_KEY)
            return null
        }
        throw error
    }
}

export async function getAccessToken(): Promise<string | null> {
    const session = readSession()
    if (!session) return null
    if (session.expires_at - EXPIRY_MARGIN > now()) return session.access_token
    refreshing ??= refresh(session).finally(() => (refreshing = null))
    return refreshing
}

export async function signIn(email: string, password: string): Promise<void> {
    saveSession(await request("signin", { email, password }))
}

export async function signUp(email: string, password: string): Promise<void> {
    saveSession(await request("signup", { email, password }))
}

/** Emails a six-digit code if the address has an account. */
export async function sendResetCode(email: string): Promise<void> {
    await request("forgot", { email })
}

/** Sets a new password with the emailed code, and signs in. */
export async function resetPassword(email: string, code: string, password: string): Promise<void> {
    saveSession(await request("reset", { email, code, password }))
}

export async function signOut(): Promise<void> {
    const session = readSession()
    localStorage.removeItem(SESSION_KEY)
    // Ending the session on the server is best effort; this browser is signed out either way.
    if (session) await request("signout", { refresh_token: session.refresh_token }).catch(() => {})
}
