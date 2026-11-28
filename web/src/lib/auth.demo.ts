// Demo replacement for ./auth.ts. The token comes from the local demo
// server (backend/scripts/dev_demo.py), which uses no real accounts.

import { CONFIG } from "./config"

export const PATHS = { login: "/login", history: "/history" }

const SIGNED_OUT = "evalent-demo-signed-out"

export async function getAccessToken(): Promise<string | null> {
    if (sessionStorage.getItem(SIGNED_OUT)) return null
    try {
        const response = await fetch(`${CONFIG.apiUrl}/demo/token`)
        return (await response.json()).access_token
    } catch {
        throw new Error("The demo server is not running.")
    }
}

export async function signIn(_email: string, _password: string): Promise<void> {
    sessionStorage.removeItem(SIGNED_OUT)
}

export async function signUp(_email: string, _password: string): Promise<boolean> {
    sessionStorage.removeItem(SIGNED_OUT)
    return false
}

export async function signInWithGoogle(): Promise<void> {
    sessionStorage.removeItem(SIGNED_OUT)
    window.location.assign(PATHS.history)
}

export async function signOut(): Promise<void> {
    sessionStorage.setItem(SIGNED_OUT, "1")
}
