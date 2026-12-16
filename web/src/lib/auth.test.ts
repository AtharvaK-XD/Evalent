// The sign-in client against a stand-in backend (no network, no real accounts).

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
let auth: typeof import("./auth")
let CONFIG: typeof import("./config").CONFIG

const soon = () => Math.floor(Date.now() / 1000) + 3600
const session = (name: string, expires_at = soon()) => ({
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    expires_at,
})

beforeEach(async () => {
    calls = []
    replies = []
    vi.stubGlobal("localStorage", new Store())
    vi.stubGlobal("sessionStorage", new Store())
    vi.stubGlobal("fetch", async (url: string, init: any) => {
        calls.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) })
        const reply = replies.shift() ?? {}
        return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 })
    })
    // Fresh modules for each test, so no shared promises carry over.
    vi.resetModules()
    CONFIG = (await import("./config")).CONFIG
    CONFIG.apiUrl = "https://site.test/api/"
    auth = await import("./auth")
})

describe("sign in", () => {
    test("a password sign-in stores the session", async () => {
        replies.push({ body: { ...session("a"), user: {} } })
        await auth.signIn("a@example.com", "pw")
        expect(calls[0].url).toBe("https://site.test/api/auth/signin")
        expect(calls[0].body).toEqual({ email: "a@example.com", password: "pw" })
        expect(await auth.getAccessToken()).toBe("access-a")
        expect(calls).toHaveLength(1)
    })

    test("the server's message is shown when it fails", async () => {
        replies.push({ status: 401, body: { detail: "That email and password do not match." } })
        await expect(auth.signIn("a@example.com", "no")).rejects.toThrow("do not match")
        expect(await auth.getAccessToken()).toBeNull()
    })

    test("sign-up signs straight in", async () => {
        replies.push({ body: session("new") })
        await auth.signUp("a@example.com", "password1")
        expect(calls[0].url).toBe("https://site.test/api/auth/signup")
        expect(await auth.getAccessToken()).toBe("access-new")
    })
})

describe("forgotten password", () => {
    test("a code is asked for, then used to set a new password and sign in", async () => {
        replies.push({ body: { sent: true } }, { body: session("reset") })
        await auth.sendResetCode("a@example.com")
        await auth.resetPassword("a@example.com", "123456", "new password")
        expect(calls.map((c) => c.url.split("/").at(-1))).toEqual(["forgot", "reset"])
        expect(calls[1].body).toEqual({ email: "a@example.com", code: "123456", password: "new password" })
        expect(await auth.getAccessToken()).toBe("access-reset")
    })

    test("a wrong code is explained", async () => {
        replies.push({ status: 400, body: { detail: "That code is wrong or has expired. Ask for a new one." } })
        await expect(auth.resetPassword("a@example.com", "000000", "new password")).rejects.toThrow("wrong")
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

test("sign out forgets the session and tells the server", async () => {
    localStorage.setItem("evalent-session", JSON.stringify(session("a")))
    await auth.signOut()
    expect(localStorage.getItem("evalent-session")).toBeNull()
    expect(calls[0].url).toBe("https://site.test/api/auth/signout")
    expect(calls[0].body).toEqual({ refresh_token: "refresh-a" })
})
