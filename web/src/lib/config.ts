// Public settings, read from web/.env.local at build time.
// On Vercel the backend is served by the same site under /api, so nothing needs setting.

export const CONFIG = {
    apiUrl:
        (import.meta.env.VITE_API_URL as string | undefined) ??
        (import.meta.env.PROD ? "/api" : "http://localhost:8000"),
    demo: import.meta.env.MODE === "demo",
}
