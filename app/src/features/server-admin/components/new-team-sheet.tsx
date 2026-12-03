// Server admin → Add Team (MT-7): the team number, a name and, optionally, its first admin. Without
// a password the server makes a passphrase and shows it here once.
import { useState } from "react"
import { Button } from "@/components/controls/button"
import { TextField } from "@/components/form/text-field"
import { Sheet } from "@/components/overlays/sheet"
import type { CreateTeamRequest } from "@/lib/contracts/platform"

export interface CreatedTeam {
  label: string
  admin: { username: string; passphrase: string | null } | null
}

export function NewTeamSheet({
  open,
  onClose,
  onCreate,
}: {
  open: boolean
  onClose: () => void
  /** resolves with what to show, or rejects with the message */
  onCreate: (body: CreateTeamRequest) => Promise<CreatedTeam>
}) {
  const [number, setNumber] = useState("")
  const [name, setName] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedTeam | null>(null)

  const n = /^\d{1,5}$/.test(number) ? Number(number) : null
  const badUsername = username !== "" && !/^[a-z0-9._-]{2,40}$/.test(username)
  const shortPassword = password !== "" && password.length < 8
  const ready = !busy && n !== null && !badUsername && !shortPassword

  const close = () => {
    setNumber("")
    setName("")
    setUsername("")
    setPassword("")
    setError(null)
    setCreated(null)
    setBusy(false)
    onClose()
  }

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      setCreated(
        await onCreate({
          number: n,
          name: name.trim(),
          ...(username
            ? { admin: { username, ...(password ? { password } : {}) } }
            : {}),
        })
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setBusy(false)
  }

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : close())}>
      <Sheet.Content
        title={created ? "Team Added" : "Add Team"}
        detent="large"
        closeLabel={created ? "Done" : "Close"}
      >
        {created ? (
          <div role="status" className="flex flex-col gap-3">
            <p className="text-body">{created.label} can sign in now.</p>
            {created.admin?.passphrase ? (
              <>
                <p className="text-body">
                  Give this passphrase to{" "}
                  <strong>@{created.admin.username}</strong>. It’s shown only
                  once.
                </p>
                <p className="rounded-xl bg-muted px-4 py-3 text-center font-heading text-title-2 select-all">
                  {created.admin.passphrase}
                </p>
              </>
            ) : created.admin ? (
              <p className="text-body">
                <strong>@{created.admin.username}</strong> signs in with the
                password you set.
              </p>
            ) : (
              <p className="text-footnote text-muted-foreground">
                The team has no accounts yet. Run create-admin with --team {n}{" "}
                on the server, or add the team again with an admin.
              </p>
            )}
            <Button size="large" onClick={close}>
              Done
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <TextField
              label="Team Number"
              value={number}
              onValueChange={(v) => setNumber(v.replace(/\D/g, "").slice(0, 5))}
              inputMode="numeric"
              autoComplete="off"
            />
            <TextField
              label="Team Name"
              value={name}
              onValueChange={setName}
              placeholder={n === null ? "Robo Rams" : `Team ${n}`}
              maxLength={80}
              autoComplete="off"
            />
            <TextField
              label="First Admin (Optional)"
              value={username}
              onValueChange={(v) =>
                setUsername(v.toLowerCase().replace(/[^a-z0-9._-]/g, ""))
              }
              placeholder="Username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              description="The team’s first admin account. They add everyone else."
              {...(badUsername
                ? { errors: ["Use 2–40 letters, digits, . _ or -."] }
                : {})}
            />
            {username ? (
              <TextField
                label="Admin Password (Optional)"
                type="password"
                value={password}
                onValueChange={setPassword}
                autoComplete="new-password"
                description="Leave it empty to get a passphrase to hand over."
                {...(shortPassword
                  ? { errors: ["Use at least 8 characters."] }
                  : {})}
              />
            ) : null}
            {error ? (
              <p role="alert" className="text-footnote text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" size="large" disabled={!ready}>
              {busy ? "Adding…" : "Add Team"}
            </Button>
          </form>
        )}
      </Sheet.Content>
    </Sheet>
  )
}
