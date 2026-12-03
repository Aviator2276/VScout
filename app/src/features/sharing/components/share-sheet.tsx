// Settings → Sharing → Share Data, or an existing share (features/sharing.md): which team, and
// all data or a choice. An existing share can change its data or stop.
import { useState } from "react"
import { Button } from "@/components/controls/button"
import { List } from "@/components/list/list"
import { ConfirmAlert } from "@/components/overlays/confirm-alert"
import { Sheet } from "@/components/overlays/sheet"
import { SHARE_KINDS } from "@/lib/contracts/sharing"
import type { ShareKind, ShareTeam } from "@/lib/contracts/sharing"
import { KIND_LABELS } from "../utils/kinds"

export function ShareSheet({
  open,
  teams,
  editing,
  onShare,
  onStop,
  onClose,
}: {
  open: boolean
  /** teams on this server that have the event and aren't shared with yet */
  teams: ReadonlyArray<ShareTeam>
  /** an existing share: the team is fixed */
  editing: { team: number; kinds: ReadonlyArray<ShareKind> } | null
  onShare: (team: number, kinds: ShareKind[]) => void
  onStop: () => void
  onClose: () => void
}) {
  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <Sheet.Content
        title={editing ? `Team ${editing.team}` : "Share Data"}
        detent="large"
      >
        {open ? (
          <ShareForm
            key={editing?.team ?? "new"}
            teams={teams}
            editing={editing}
            onShare={onShare}
            onStop={onStop}
          />
        ) : null}
      </Sheet.Content>
    </Sheet>
  )
}

function ShareForm({
  teams,
  editing,
  onShare,
  onStop,
}: {
  teams: ReadonlyArray<ShareTeam>
  editing: { team: number; kinds: ReadonlyArray<ShareKind> } | null
  onShare: (team: number, kinds: ShareKind[]) => void
  onStop: () => void
}) {
  const [team, setTeam] = useState<number | null>(editing?.team ?? null)
  const [kinds, setKinds] = useState<ReadonlyArray<ShareKind>>(
    editing?.kinds ?? SHARE_KINDS
  )
  const [confirm, setConfirm] = useState(false)
  const all = SHARE_KINDS.every((k) => kinds.includes(k))
  const changed =
    !editing ||
    kinds.length !== editing.kinds.length ||
    kinds.some((k) => !editing.kinds.includes(k))
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (team !== null && kinds.length > 0 && changed)
          onShare(
            team,
            SHARE_KINDS.filter((k) => kinds.includes(k))
          )
      }}
    >
      {editing ? null : teams.length === 0 ? (
        <List.Section
          title="Team"
          footer="No other teams on this server have this event."
        >
          <List.Row title="No Teams" />
        </List.Section>
      ) : (
        <List.Section title="Team">
          {teams.map((t) => (
            <List.Check
              key={t.number}
              title={`Team ${t.number}`}
              subtitle={t.name || undefined}
              checked={team === t.number}
              onCheckedChange={() => setTeam(t.number)}
            />
          ))}
        </List.Section>
      )}
      <List.Section
        title="Data"
        footer="Private notes are never shared. Names stay on your team."
      >
        <List.Toggle
          title="All Data"
          checked={all}
          onCheckedChange={(on) => setKinds(on ? SHARE_KINDS : [])}
        />
        {all
          ? null
          : SHARE_KINDS.map((k) => (
              <List.Check
                key={k}
                title={KIND_LABELS[k]}
                checked={kinds.includes(k)}
                onCheckedChange={(on) =>
                  setKinds((ks) =>
                    on ? [...ks, k] : ks.filter((x) => !Object.is(x, k))
                  )
                }
              />
            ))}
      </List.Section>
      <Button
        type="submit"
        size="large"
        className="mt-4"
        disabled={team === null || kinds.length === 0 || !changed}
      >
        {editing ? "Save" : "Share"}
      </Button>
      {editing ? (
        <>
          <Button variant="destructive" onClick={() => setConfirm(true)}>
            Stop Sharing
          </Button>
          <ConfirmAlert
            open={confirm}
            onOpenChange={setConfirm}
            title={`Stop sharing with Team ${editing.team}?`}
            description="They keep what’s already shared."
            confirmLabel="Stop Sharing"
            tone="destructive"
            onConfirm={onStop}
          />
        </>
      ) : (
        <p className="px-4 text-footnote text-muted-foreground">
          They see it after they accept.
        </p>
      )}
    </form>
  )
}
