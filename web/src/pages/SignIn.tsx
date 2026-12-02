import * as React from "react"
import { useNavigate } from "react-router-dom"
import { getAccessToken, signIn, signInWithGoogle, signUp } from "../lib/auth"
import { errorMessage, Masthead, Notice } from "../ui"

export default function SignIn() {
    const navigate = useNavigate()
    const [mode, setMode] = React.useState<"signin" | "signup">("signin")
    const [email, setEmail] = React.useState("")
    const [password, setPassword] = React.useState("")
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    const [info, setInfo] = React.useState<string | null>(null)

    React.useEffect(() => {
        // Already signed in, for example after returning from Google.
        getAccessToken()
            .then((token) => token && navigate("/history", { replace: true }))
            .catch((reason) => setError(errorMessage(reason)))
    }, [navigate])

    async function attempt(action: () => Promise<void>) {
        setBusy(true)
        setError(null)
        setInfo(null)
        try {
            await action()
        } catch (reason) {
            setError(errorMessage(reason))
        } finally {
            setBusy(false)
        }
    }

    function submit(event: React.FormEvent) {
        event.preventDefault()
        attempt(async () => {
            if (mode === "signup" && (await signUp(email, password))) {
                setInfo("Check your email to confirm your account, then sign in.")
                setMode("signin")
                return
            }
            if (mode === "signin") await signIn(email, password)
            navigate("/history")
        })
    }

    const signingUp = mode === "signup"
    return (
        <div className="floating">
            <Masthead />
            <div className="veil" aria-hidden="true" />
            <main id="main" className="split">
                <section className="statement">
                    <p className="serif">
                        Practise the interview <em>you are worried about.</em>
                    </p>
                    <p className="lede">
                        An account keeps your past interviews and what you said in them, so you can read
                        them back before the real one.
                    </p>
                </section>
                <section className="form-side">
                    <form className="form" onSubmit={submit}>
                        <h1>{signingUp ? "Create an account" : "Sign in"}</h1>
                        <div className="field">
                            <label htmlFor="email">Email</label>
                            <input
                                id="email"
                                type="email"
                                autoComplete="email"
                                required
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="password">Password</label>
                            <input
                                id="password"
                                type="password"
                                autoComplete={signingUp ? "new-password" : "current-password"}
                                required
                                minLength={signingUp ? 8 : undefined}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />
                        </div>
                        <button className="button solid" type="submit" disabled={busy}>
                            {signingUp ? "Create account" : "Sign in"}
                        </button>
                        <div className="or">or</div>
                        <button type="button" className="button" disabled={busy} onClick={() => attempt(signInWithGoogle)}>
                            Continue with Google
                        </button>
                        {error && <Notice kind="error">{error}</Notice>}
                        {info && <Notice>{info}</Notice>}
                        <p className="hint">
                            {signingUp ? "Already have an account? " : "New to Evalent? "}
                            <button type="button" className="textlink" onClick={() => setMode(signingUp ? "signin" : "signup")}>
                                {signingUp ? "Sign in" : "Create an account"}
                            </button>
                        </p>
                    </form>
                </section>
            </main>
        </div>
    )
}
