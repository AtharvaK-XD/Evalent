// Public settings, read from web/.env.local at build time.

export const CONFIG = {
    apiUrl: (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8000",
    supabaseUrl: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "",
    supabaseAnonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? "",
    demo: import.meta.env.MODE === "demo",
}
