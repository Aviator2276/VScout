// Settings → Admin → Users & Roles → Add Several Accounts (features/multi-team.md MT-12). Creates
// many scouter or admin accounts with one common password; each person may change it after signing
// in. Taken usernames are skipped and listed, never failing the rest.
import { useState } from "react"
import { Button } from "@/components/controls/button"
import { ChoiceChips } from "@/components/controls/choice-chips"
import { TextArea, TextField } from "@/components/form/text-field"
import { List } from "@/components/list/list"
import { Sheet } from "@/components/overlays/sheet"
import type { BulkUsersRequest } from "@/lib/contracts/team"
import type { BulkUsersResult } from "@/lib/sync/admin-actions"
import {
  MAX_ACCOUNTS,
  parseAccountLines,
  problemMessage,
  skippedMessage,
} from "../utils/bulk-accounts"

const MIN_PASSWORD = 8

export function BulkAccountsSheet({
  open,
  online,
  onClose,
  onCreate,
  teamName,
  tagOptions = [],
}: {
  open: boolean
  online: boolean
  onClose: () => void
  /** a team admin: POST /admin/users/bulk; the server admin: POST /platform/teams/:n/accounts */
  onCreate: (
    input: BulkUsersRequest
  ) => Promise<
    | ({ kind: "ok" } & BulkUsersResult)
    | { kind: "offline" }
    | { kind: "error"; message?: string }
  >
  /** shown in the title when the server admin adds accounts to a team */
  teamName?: string
  /** the team's tag names (features/tags.md) */
  tagOptions?: ReadonlyArray<string>
}) {
  const [lines, setLines] = useState("")
  const [password, setPassword] = useState("")
  const [tags, setTags] = useState<ReadonlyArray<string>>([])
  const [role, setRole] = useState<"scouter" | "admin">("scouter")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BulkUsersResult | null>(null)

  const parsed = parseAccountLines(lines)
  const count = parsed.accounts.length
  const tooMany = count > MAX_ACCOUNTS
  const shortPassword = password.length > 0 && password.length < MIN_PASSWORD
  const ready =
    online &&
    !busy &&
    count > 0 &&
    !tooMany &&
    parsed.problems.length === 0 &&
    password.length >= MIN_PASSWORD

  const close = () => {
    setLines("")
    setPassword("")
    setTags([])
    setRole("scouter")
    setError(null)
    setResult(null)
    setBusy(false)
    onClose()
  }

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    const r = await onCreate({
      role,
      password,
      ...(tags.length ? { tags: [...tags] } : {}),
      accounts: parsed.accounts.map((a) =>
        a.displayName ? a : { username: a.username }
      ),
    })
    setBusy(false)
    if (r.kind === "ok") setResult({ created: r.created, skipped: r.skipped })
    else
      setError(
        r.kind === "offline"
          ? "You’re offline. Try again when connected."
          : (r.message ?? "Couldn’t create the accounts. Try again.")
      )
  }

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : close())}>
      <Sheet.Content
        title={
          result
            ? "Accounts Created"
            : teamName
              ? `Add Accounts to ${teamName}`
              : "Add Several Accounts"
        }
        detent="large"
        closeLabel={result ? "Done" : "Close"}
      >
        {result ? (
          <div className="flex flex-col gap-3" role="status">
            <p className="text-body">
              {result.created.length === 0
                ? "No accounts were created."
                : `Created ${result.created.length} ${result.created.length === 1 ? "account" : "accounts"}. Everyone can change the password in Settings.`}
            </p>
            {result.skipped.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="text-footnote text-muted-foreground">
                  Skipped {result.skipped.length}:
                </p>
                <ul className="flex flex-col gap-1 text-footnote">
                  {result.skipped.map((s) => (
                    <li key={s.username}>{skippedMessage(s)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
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
            <TextArea
              label="Accounts"
              value={lines}
              onValueChange={(v) => {
                setLines(v)
                setError(null)
              }}
              rows={6}
              description="One username per line. To add a name, type a comma and the name."
              placeholder={"alex\nsam, Sam Rivera"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              {...(parsed.problems.length > 0 || tooMany
                ? {
                    errors: [
                      ...parsed.problems.slice(0, 3).map(problemMessage),
                      ...(parsed.problems.length > 3
                        ? [
                            `${parsed.problems.length - 3} more lines need fixing.`,
                          ]
                        : []),
                      ...(tooMany
                        ? [`Add at most ${MAX_ACCOUNTS} accounts at a time.`]
                        : []),
                    ],
                  }
                : {})}
            />
            <TextField
              label="Common Password"
              type="password"
              value={password}
              onValueChange={setPassword}
              autoComplete="new-password"
              description="Everyone starts with this password."
              {...(shortPassword
                ? { errors: [`Use at least ${MIN_PASSWORD} characters.`] }
                : {})}
            />
            <ChoiceChips
              label="Role"
              options={[
                { value: "scouter", label: "Scouter" },
                { value: "admin", label: "Admin" },
              ]}
              value={role}
              onValueChange={setRole}
            />
            {tagOptions.length > 0 ? (
              <List.Section title="Tags">
                {tagOptions.map((name) => (
                  <List.Check
                    key={name}
                    title={name}
                    checked={tags.includes(name)}
                    onCheckedChange={(on) =>
                      setTags((ts) =>
                        on ? [...ts, name] : ts.filter((t) => t !== name)
                      )
                    }
                  />
                ))}
              </List.Section>
            ) : null}
            {error ? (
              <p role="alert" className="text-footnote text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" size="large" disabled={!ready}>
              {busy
                ? "Creating…"
                : count > 0
                  ? `Create ${count} ${count === 1 ? "Account" : "Accounts"}`
                  : "Create Accounts"}
            </Button>
            {online ? null : (
              <p className="text-center text-footnote text-muted-foreground">
                Needs connection
              </p>
            )}
          </form>
        )}
      </Sheet.Content>
    </Sheet>
  )
}
