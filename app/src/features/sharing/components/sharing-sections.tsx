// Settings → Sharing (features/sharing.md): requests to accept, teams we share with, and teams that
// share with us (each with a Show to Team switch).
import { Button } from "@/components/controls/button"
import { List } from "@/components/list/list"
import type { Share, SharingOverview } from "@/lib/contracts/sharing"
import { kindsLabel } from "../utils/kinds"

export function SharingSections({
  overview,
  online,
  onAnswer,
  onOpen,
  onShowTeam,
}: {
  overview: SharingOverview
  online: boolean
  onAnswer: (share: Share, accept: boolean) => void
  /** open one of our shares to change it or stop */
  onOpen: (share: Share) => void
  onShowTeam: (team: number, show: boolean) => void
}) {
  const ours = overview.team
  const requests = overview.shares.filter(
    (s) => s.status === "offered" && s.toTeam.number === ours
  )
  const outgoing = overview.shares.filter((s) => s.fromTeam.number === ours)
  const incoming = overview.shares.filter(
    (s) => s.status === "active" && s.toTeam.number === ours
  )
  const hidden = new Set(overview.hiddenTeams)
  return (
    <>
      {requests.length ? (
        <section aria-label="Requests" className="flex flex-col gap-2">
          <h2 className="px-4 text-footnote text-muted-foreground uppercase">
            Requests
          </h2>
          {requests.map((s) => (
            <div
              key={s.id}
              className="flex flex-col gap-3 rounded-2xl bg-card p-4"
            >
              <p className="text-body">
                <strong>Team {s.fromTeam.number}</strong> wants to share{" "}
                {kindsLabel(s.kinds) === "All Data"
                  ? "all their data"
                  : kindsLabel(s.kinds)}
                .
              </p>
              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  disabled={!online}
                  onClick={() => onAnswer(s, true)}
                >
                  Accept
                </Button>
                <Button
                  className="flex-1"
                  variant="secondary"
                  disabled={!online}
                  onClick={() => onAnswer(s, false)}
                >
                  Decline
                </Button>
              </div>
            </div>
          ))}
        </section>
      ) : null}
      <List.Section title="Sharing With">
        {outgoing.map((s) => (
          <List.Row
            key={s.id}
            title={`Team ${s.toTeam.number}`}
            subtitle={kindsLabel(s.kinds)}
            detail={s.status === "offered" ? "Waiting" : undefined}
            onSelect={() => onOpen(s)}
          />
        ))}
        {outgoing.length ? null : <List.Row title="None" />}
      </List.Section>
      <List.Section
        title="Shared With Us"
        footer={
          incoming.length
            ? "Turn off to hide a team’s data from your team."
            : undefined
        }
      >
        {incoming.map((s) => (
          <List.Toggle
            key={s.id}
            title={`Team ${s.fromTeam.number} · ${kindsLabel(s.kinds)}`}
            checked={!hidden.has(s.fromTeam.number)}
            disabled={!online}
            onCheckedChange={(show) => onShowTeam(s.fromTeam.number, show)}
          />
        ))}
        {incoming.length ? null : <List.Row title="None" />}
      </List.Section>
    </>
  )
}
