// Server admin sign-in (features/multi-team.md MT-4). A separate account from every team; it
// manages teams and can't open any team's data.
import { useState } from "react"
import type { FormEvent } from "react"
import { Button } from "@/components/controls/button"
import { TextField } from "@/components/form/text-field"

export function ServerAdminSignIn({
  online,
  onSignIn,
}: {
  online: boolean
  /** resolves, or rejects with the message to show */
  onSignIn: (username: string, password: string) => Promise<void>
}) {
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = online && !busy && username.trim() !== "" && password !== ""

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      await onSignIn(username.trim(), password)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <p className="text-subhead text-muted-foreground">
        Sign in with the server admin account from the server’s settings. It
        manages teams and can’t see any team’s scouting data.
      </p>
      <TextField
        label="Username"
        value={username}
        onValueChange={setUsername}
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
      />
      <TextField
        label="Password"
        type="password"
        value={password}
        onValueChange={setPassword}
        autoComplete="current-password"
        enterKeyHint="go"
      />
      {error ? (
        <p role="alert" className="text-footnote text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="large" disabled={!ready}>
        {busy ? "Signing In…" : "Sign In"}
      </Button>
      {online ? null : (
        <p className="text-center text-footnote text-muted-foreground">
          Signing in needs a connection.
        </p>
      )}
    </form>
  )
}
