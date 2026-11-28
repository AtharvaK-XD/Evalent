// Sign-up and sign-in through Supabase Auth's HTTP API (small and dependency-free).

import { CONFIG } from "./config"

export const PATHS = { login: "/login", history: "/history" }

interface Session {
    access_token: string
    refresh_token: string
    /** Unix time in seconds. */
    expires_at: number
}

const SESSION_KEY = "evalent-session"
const VERIFIER_KEY = "evalent-pkce-verifier"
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
        expires_at: data.expires_at ?? now() + (data.expires_in ?? 3600),
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    return session
}

function requireSetup() {
    if (!CONFIG.supabaseUrl || !CONFIG.supabaseAnonKey) {
        throw new Error("Sign-in is not set up yet. Add the Supabase URL and anon key to web/.env.local.")
    }
}

function authUrl(path: string): string {
    return `${CONFIG.supabaseUrl.replace(/\/+$/, "")}/auth/v1/${path}`
}

async function request(path: string, body?: unknown, token?: string): Promise<any> {
    requireSetup()
    let response: Response
    try {
        response = await fetch(authUrl(path), {
            method: "POST",
            headers: {
                apikey: CONFIG.supabaseAnonKey,
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        })
    } catch {
        throw new AuthError(0, "Cannot reach the sign-in service. Check your connection.")
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) {
        const message = data?.msg ?? data?.error_description ?? data?.message
        throw new AuthError(response.status, message ?? "Sign-in failed. Please try again.")
    }
    return data
}

/** Finishes a Google sign-in: swaps the ?code= in the address for a session. */
async function exchangeCode(): Promise<void> {
    const url = new URL(window.location.href)
    const code = url.searchParams.get("code")
    const failure = url.searchParams.get("error_description")
    const verifier = sessionStorage.getItem(VERIFIER_KEY)
    // Without our verifier this browser did not start the sign-in, so ignore it.
    if (!verifier || (!code && !failure)) return
    sessionStorage.removeItem(VERIFIER_KEY)
    for (const name of ["code", "error", "error_code", "error_description"]) url.searchParams.delete(name)
    window.history.replaceState(null, "", url.pathname + url.search)
    if (!code) throw new Error(failure!)
    saveSession(await request("token?grant_type=pkce", { auth_code: code, code_verifier: verifier }))
}

let exchanging: Promise<void> | null = null
let refreshing: Promise<string | null> | null = null

async function refresh(old: Session): Promise<string | null> {
    try {
        const data = await request("token?grant_type=refresh_token", { refresh_token: old.refresh_token })
        return saveSession(data).access_token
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
    requireSetup()
    exchanging ??= exchangeCode().finally(() => (exchanging = null))
    await exchanging
    const session = readSession()
    if (!session) return null
    if (session.expires_at - EXPIRY_MARGIN > now()) return session.access_token
    refreshing ??= refresh(session).finally(() => (refreshing = null))
    return refreshing
}

export async function signIn(email: string, password: string): Promise<void> {
    saveSession(await request("token?grant_type=password", { email, password }))
}

/** Returns true when the user must confirm their email before signing in. */
export async function signUp(email: string, password: string): Promise<boolean> {
    const back = encodeURIComponent(window.location.origin + PATHS.login)
    const data = await request(`signup?redirect_to=${back}`, { email, password })
    if (!data?.access_token) return true
    saveSession(data)
    return false
}

function base64Url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")
}

/** Sends the browser to Google (PKCE flow). It returns to the history page. */
export async function signInWithGoogle(): Promise<void> {
    requireSetup()
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    sessionStorage.setItem(VERIFIER_KEY, verifier)
    const query = new URLSearchParams({
        provider: "google",
        redirect_to: window.location.origin + PATHS.history,
        code_challenge: base64Url(new Uint8Array(digest)),
        code_challenge_method: "s256",
    })
    window.location.assign(authUrl(`authorize?${query}`))
}

export async function signOut(): Promise<void> {
    const session = readSession()
    localStorage.removeItem(SESSION_KEY)
    // Ending the session on the server is best effort; this browser is signed out either way.
    if (session) await request("logout", undefined, session.access_token).catch(() => {})
}
