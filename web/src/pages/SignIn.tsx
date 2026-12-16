import * as React from "react"
import { useNavigate } from "react-router-dom"
import { getAccessToken, resetPassword, sendResetCode, signIn, signUp } from "../lib/auth"
import { errorMessage, Masthead, Notice } from "../ui"

type Mode = "signin" | "signup" | "forgot" | "reset"

const TITLES: Record<Mode, string> = {
    signin: "Sign in",
    signup: "Create an account",
    forgot: "Reset your password",
    reset: "Choose a new password",
}

const BUTTONS: Record<Mode, string> = {
    signin: "Sign in",
    signup: "Create account",
    forgot: "Email me a code",
    reset: "Save and sign in",
}

export default function SignIn() {
    const navigate = useNavigate()
    const [mode, setMode] = React.useState<Mode>("signin")
    const [email, setEmail] = React.useState("")
    const [password, setPassword] = React.useState("")
    const [code, setCode] = React.useState("")
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    const [info, setInfo] = React.useState<string | null>(null)

    React.useEffect(() => {
        getAccessToken()
            .then((token) => token && navigate("/history", { replace: true }))
            .catch(() => {})
    }, [navigate])

    function go(next: Mode, message: string | null = null) {
        setMode(next)
        setError(null)
        setInfo(message)
        if (next !== "reset") setCode("")
        setPassword("")
    }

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
            if (mode === "forgot") {
                await sendResetCode(email)
                go("reset", `If ${email.trim()} has an account, a six-digit code is on its way. It lasts 15 minutes.`)
                return
            }
            if (mode === "signin") await signIn(email, password)
            else if (mode === "signup") await signUp(email, password)
            else await resetPassword(email, code, password)
            navigate("/history")
        })
    }

    const wantsPassword = mode !== "forgot"
    const newPassword = mode === "signup" || mode === "reset"
    return (
        <div className="floating">
            <Masthead />
            <div className="veil" aria-hidden="true" />
            <main id="main" className="split">
                <section className="statement" data-keep-clear>
                    <p className="serif">
                        Practise the interview <em>you are worried about.</em>
                    </p>
                    <p className="lede">
                        An account keeps your past interviews and what you said in them, so you can read
                        them back before the real one.
                    </p>
                </section>
                <section className="form-side">
                    <form className="form" onSubmit={submit} data-keep-clear>
                        <h1>{TITLES[mode]}</h1>
                        {mode === "forgot" && (
                            <p className="hint">Enter the email you signed up with and we'll send you a code.</p>
                        )}
                        <div className="field">
                            <label htmlFor="email">Email</label>
                            <input
                                id="email"
                                type="email"
                                autoComplete="email"
                                required
                                readOnly={mode === "reset"}
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                            />
                        </div>
                        {mode === "reset" && (
                            <div className="field">
                                <label htmlFor="code">Code from the email</label>
                                <input
                                    id="code"
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    pattern="[0-9 ]{6,7}"
                                    maxLength={7}
                                    required
                                    value={code}
                                    onChange={(e) => setCode(e.target.value)}
                                />
                            </div>
                        )}
                        {wantsPassword && (
                            <div className="field">
                                <label htmlFor="password">{mode === "reset" ? "New password" : "Password"}</label>
                                <input
                                    id="password"
                                    type="password"
                                    autoComplete={newPassword ? "new-password" : "current-password"}
                                    required
                                    minLength={newPassword ? 8 : undefined}
                                    maxLength={128}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                />
                            </div>
                        )}
                        <button className="button solid" type="submit" disabled={busy}>
                            {BUTTONS[mode]}
                        </button>
                        {error && <Notice kind="error">{error}</Notice>}
                        {info && <Notice>{info}</Notice>}
                        <p className="hint">
                            {mode === "signin" && (
                                <>
                                    <button type="button" className="textlink" onClick={() => go("forgot")}>
                                        Forgot your password?
                                    </button>
                                    <br />
                                    New to Evalent?{" "}
                                    <button type="button" className="textlink" onClick={() => go("signup")}>
                                        Create an account
                                    </button>
                                </>
                            )}
                            {mode === "signup" && (
                                <>
                                    Already have an account?{" "}
                                    <button type="button" className="textlink" onClick={() => go("signin")}>
                                        Sign in
                                    </button>
                                </>
                            )}
                            {mode === "forgot" && (
                                <button type="button" className="textlink" onClick={() => go("signin")}>
                                    Back to sign in
                                </button>
                            )}
                            {mode === "reset" && (
                                <>
                                    No email?{" "}
                                    <button type="button" className="textlink" onClick={() => go("forgot")}>
                                        Send another code
                                    </button>
                                </>
                            )}
                        </p>
                    </form>
                </section>
            </main>
        </div>
    )
}
