// The sign-in client against a stand-in Supabase (no network, no real accounts).

import { beforeEach, describe, expect, test, vi } from "vitest"

class Store {
    items = new Map<string, string>()
    getItem = (key: string) => this.items.get(key) ?? null
    setItem = (key: string, value: string) => void this.items.set(key, value)
    removeItem = (key: string) => void this.items.delete(key)
}

type Reply = { status?: number; body?: unknown }

let calls: { url: string; headers: Record<string, string>; body: any }[]
let replies: Reply[]
let visited: string[]
let auth: typeof import("./auth")
let CONFIG: typeof import("./config").CONFIG

const soon = () => Math.floor(Date.now() / 1000) + 3600
const session = (name: string, expires_at = soon()) => ({
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    expires_at,
})

function visit(href: string) {
    const url = new URL(href)
    vi.stubGlobal("window", {
        location: { href, origin: url.origin, assign: (to: string) => visited.push(to) },
        history: { replaceState: (_: unknown, __: string, to: string) => visited.push(to) },
    })
}

beforeEach(async () => {
    calls = []
    replies = []
    visited = []
    vi.stubGlobal("localStorage", new Store())
    vi.stubGlobal("sessionStorage", new Store())
    visit("https://site.test/history")
    vi.stubGlobal("fetch", async (url: string, init: any) => {
        calls.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) })
        const reply = replies.shift() ?? {}
        return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 })
    })
    // Fresh modules for each test, so no shared promises carry over.
    vi.resetModules()
    CONFIG = (await import("./config")).CONFIG
    Object.assign(CONFIG, { supabaseUrl: "https://proj.supabase.co/", supabaseAnonKey: "public-key" })
    auth = await import("./auth")
})

describe("sign in", () => {
    test("a password sign-in stores the session", async () => {
        replies.push({ body: { ...session("a"), user: {} } })
        await auth.signIn("a@example.com", "pw")
        expect(calls[0].url).toBe("https://proj.supabase.co/auth/v1/token?grant_type=password")
        expect(calls[0].headers.apikey).toBe("public-key")
        expect(await auth.getAccessToken()).toBe("access-a")
        expect(calls).toHaveLength(1)
    })

    test("the server's message is shown when it fails", async () => {
        replies.push({ status: 400, body: { msg: "Invalid login credentials" } })
        await expect(auth.signIn("a@example.com", "no")).rejects.toThrow("Invalid login credentials")
        expect(await auth.getAccessToken()).toBeNull()
    })

    test("sign-up waits for email confirmation when no session comes back", async () => {
        replies.push({ body: { id: "user" } })
        expect(await auth.signUp("a@example.com", "password1")).toBe(true)
        expect(calls[0].url).toContain("signup?redirect_to=https%3A%2F%2Fsite.test%2Flogin")
    })

    test("missing settings are explained", async () => {
        CONFIG.supabaseAnonKey = ""
        await expect(auth.getAccessToken()).rejects.toThrow("not set up")
    })
})

describe("expired sessions", () => {
    beforeEach(() => localStorage.setItem("evalent-session", JSON.stringify(session("old", 1))))

    test("are refreshed once even when asked twice at once", async () => {
        replies.push({ body: session("new") })
        const tokens = await Promise.all([auth.getAccessToken(), auth.getAccessToken()])
        expect(tokens).toEqual(["access-new", "access-new"])
        expect(calls).toHaveLength(1)
        expect(calls[0].body).toEqual({ refresh_token: "refresh-old" })
    })

    test("sign the user out when the refresh token is rejected", async () => {
        replies.push({ status: 400, body: { msg: "Invalid Refresh Token" } })
        expect(await auth.getAccessToken()).toBeNull()
        expect(localStorage.getItem("evalent-session")).toBeNull()
    })

    test("are kept when the service is only temporarily down", async () => {
        replies.push({ status: 503 })
        await expect(auth.getAccessToken()).rejects.toThrow()
        expect(localStorage.getItem("evalent-session")).not.toBeNull()
    })
})

describe("Google", () => {
    test("the code is exchanged using the verifier that started the sign-in", async () => {
        await auth.signInWithGoogle()
        const start = new URL(visited[0])
        expect(start.pathname).toBe("/auth/v1/authorize")
        expect(start.searchParams.get("code_challenge_method")).toBe("s256")
        const verifier = sessionStorage.getItem("evalent-pkce-verifier")!
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
        expect(start.searchParams.get("code_challenge")).toBe(Buffer.from(digest).toString("base64url"))

        visit("https://site.test/history?code=abc")
        replies.push({ body: session("g") })
        expect(await auth.getAccessToken()).toBe("access-g")
        expect(calls[0].body).toEqual({ auth_code: "abc", code_verifier: verifier })
        expect(visited.at(-1)).toBe("/history")
    })

    test("a code this browser did not ask for is ignored", async () => {
        visit("https://site.test/history?code=planted")
        expect(await auth.getAccessToken()).toBeNull()
        expect(calls).toHaveLength(0)
    })
})

test("sign out forgets the session and tells the server", async () => {
    localStorage.setItem("evalent-session", JSON.stringify(session("a")))
    await auth.signOut()
    expect(localStorage.getItem("evalent-session")).toBeNull()
    expect(calls[0].headers.Authorization).toBe("Bearer access-a")
})
