import "@fontsource/instrument-serif/400.css"
import "@fontsource/instrument-serif/400-italic.css"
import "@fontsource-variable/geist"
import "@fontsource-variable/geist-mono"
import "./styles.css"

import { lazy, StrictMode, Suspense } from "react"
import { createRoot, type Root } from "react-dom/client"
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom"
import History from "./pages/History"
import Landing from "./pages/Landing"
import { StageProvider } from "./world/Stage"
import { Loading } from "./ui"

// The call room carries the video SDK, so it loads only when someone joins.
const Interview = lazy(() => import("./pages/Interview"))
const ReportPage = lazy(() => import("./pages/Report"))
const Admin = lazy(() => import("./pages/Admin"))
const Practice = lazy(() => import("./pages/Practice"))
const Replay = lazy(() => import("./pages/Replay"))
import Setup from "./pages/Setup"
import SignIn from "./pages/SignIn"

const container = document.getElementById("root") as HTMLElement & { evalentRoot?: Root }
container.evalentRoot ??= createRoot(container)

container.evalentRoot.render(
    <StrictMode>
        <BrowserRouter>
            <StageProvider>
            <Routes>
                <Route path="/" element={<Landing />} />
                <Route path="/login" element={<SignIn />} />
                <Route path="/setup" element={<Setup />} />
                <Route path="/history" element={<History />} />
                <Route
                    path="/practice"
                    element={
                        <Suspense fallback={<Loading />}>
                            <Practice />
                        </Suspense>
                    }
                />
                <Route
                    path="/admin"
                    element={
                        <Suspense fallback={<Loading />}>
                            <Admin />
                        </Suspense>
                    }
                />
                <Route
                    path="/interview/:id/report"
                    element={
                        <Suspense fallback={<Loading />}>
                            <ReportPage />
                        </Suspense>
                    }
                />
                <Route
                    path="/interview/:id/replay"
                    element={
                        <Suspense fallback={<Loading />}>
                            <Replay />
                        </Suspense>
                    }
                />
                <Route
                    path="/interview/:id"
                    element={
                        <Suspense fallback={<Loading />}>
                            <Interview />
                        </Suspense>
                    }
                />
                {/* Older links used ?id= */}
                <Route path="/interview" element={<Navigate to="/history" replace />} />
                <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </StageProvider>
        </BrowserRouter>
    </StrictMode>,
)
