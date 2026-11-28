// npm run dev    real sign-in and backend (settings in web/.env.local)
// npm run demo   demo backend, no accounts (backend/scripts/dev_demo.py)

import react from "@vitejs/plugin-react"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig(({ mode }) => ({
    plugins: [react()],
    server: { host: "localhost", port: 5173, strictPort: true },
    resolve: {
        alias:
            mode === "demo"
                ? // "./auth" from src/lib, "../lib/auth" from src/pages and src/ui.
                  [{ find: /^(\.\.\/lib|\.\/lib|\.)\/auth$/, replacement: local("./src/lib/auth.demo.ts") }]
                : [],
    },
    test: { environment: "node", include: ["src/**/*.test.ts"] },
}))
