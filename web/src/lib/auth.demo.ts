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

export async function signUp(_email: string, _password: string): Promise<void> {
    sessionStorage.removeItem(SIGNED_OUT)
}

/** The demo sends no email; any six digits are accepted as the code. */
export async function sendResetCode(_email: string): Promise<void> {}

export async function resetPassword(_email: string, code: string, _password: string): Promise<void> {
    if (!/^\d{6}$/.test(code.replace(/\D/g, ""))) throw new Error("Enter the six-digit code.")
    sessionStorage.removeItem(SIGNED_OUT)
}

export async function signOut(): Promise<void> {
    sessionStorage.setItem(SIGNED_OUT, "1")
}
