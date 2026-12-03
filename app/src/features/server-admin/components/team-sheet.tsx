// Server admin → a team (MT-7, MT-14): rename, pause or resume, export, delete. Deleting locks the
// team out now and removes its data after the export window; resuming cancels that.
import { useState } from "react"
import { Button } from "@/components/controls/button"
import { TextField } from "@/components/form/text-field"
import { ConfirmAlert } from "@/components/overlays/confirm-alert"
import { Sheet } from "@/components/overlays/sheet"
import { teamLabel } from "@/lib/team/team"
import type { PlatformTeam } from "../api/platform-api"

export interface TeamSheetActions {
  rename: (name: string) => Promise<void>
  setStatus: (status: "active" | "suspended") => Promise<void>
  exportData: () => Promise<void>
  /** opens the bulk accounts sheet for this team */
  addAccounts: () => void
  remove: () => Promise<void>
}

export function TeamSheet({
  team,
  graceDays,
  onClose,
  actions,
}: {
  team: PlatformTeam | null
  graceDays: number
  onClose: () => void
  /** each rejects with the message to show */
  actions: TeamSheetActions
}) {
  return (
    <Sheet
      open={team !== null}
      onOpenChange={(o) => (o ? undefined : onClose())}
    >
      <Sheet.Content
        title={team ? teamLabel(team) : "Team"}
        detent="large"
        closeLabel="Done"
      >
        {team ? (
          <TeamActions
            key={`${team.number}:${team.name}:${team.status}`}
            team={team}
            graceDays={graceDays}
            actions={actions}
          />
        ) : null}
      </Sheet.Content>
    </Sheet>
  )
}

function TeamActions({
  team,
  graceDays,
  actions,
}: {
  team: PlatformTeam
  graceDays: number
  actions: TeamSheetActions
}) {
  const [name, setName] = useState(team.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await f()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setBusy(false)
  }
  const deleting = team.status === "deleting"
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && name.trim() !== team.name)
            void run(() => actions.rename(name.trim()))
        }}
      >
        <TextField
          label="Team Name"
          value={name}
          onValueChange={setName}
          maxLength={80}
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={busy || !name.trim() || name.trim() === team.name}
        >
          Save Name
        </Button>
      </form>

      {deleting ? (
        <p className="text-footnote text-muted-foreground">
          This team is locked out and will be deleted at the end of its export
          window. Resuming it cancels the deletion.
        </p>
      ) : null}
      {team.isDefault ? null : (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(() =>
              actions.setStatus(
                team.status === "active" ? "suspended" : "active"
              )
            )
          }
        >
          {team.status === "active" ? "Pause Team" : "Resume Team"}
        </Button>
      )}
      {deleting ? null : (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={actions.addAccounts}
        >
          Add Accounts…
        </Button>
      )}
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => void run(actions.exportData)}
      >
        Export Data
      </Button>
      {team.isDefault || deleting ? null : (
        <Button
          variant="destructive"
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          Delete Team…
        </Button>
      )}
      {team.isDefault ? (
        <p className="text-footnote text-muted-foreground">
          This is the server’s default team. It can’t be paused or deleted.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-footnote text-destructive">
          {error}
        </p>
      ) : null}
      <ConfirmAlert
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete ${teamLabel(team)}?`}
        description={`Its members are signed out now. You can still export its data for ${graceDays} days; after that it’s deleted for good.`}
        confirmLabel="Delete Team"
        tone="destructive"
        onConfirm={() => void run(actions.remove)}
      />
    </div>
  )
}
