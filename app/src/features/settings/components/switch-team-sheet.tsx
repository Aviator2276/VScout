// Settings → Team → Switch Team (features/multi-team.md MT-15). Each team has its own database and
// sign-in on this device, so switching keeps both: unsynced changes stay with their team and sync
// when you switch back. A list with a checkmark on the current team (HIG: a short list of choices).
import { Check } from "@/components/icons/icon"
import { List } from "@/components/list/list"
import { Sheet } from "@/components/overlays/sheet"
import type { TeamOption } from "@/lib/api/adapters/team-adapter"
import { teamLabel } from "@/lib/team/team"

export function SwitchTeamSheet({
  open,
  teams,
  current,
  onPick,
  onClose,
}: {
  open: boolean
  teams: ReadonlyArray<TeamOption>
  current: number
  onPick: (team: number) => void
  onClose: () => void
}) {
  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <Sheet.Content title="Switch Team" detent="medium" closeLabel="Done">
        <List.Section footer="Each team keeps its own data and sign-in on this device. Changes you haven’t synced stay with their team.">
          {teams.map((t) => (
            <List.Row
              key={t.number}
              title={teamLabel(t)}
              detail={
                t.number === current ? (
                  <Check
                    aria-label="Current team"
                    size={20}
                    className="text-primary"
                  />
                ) : undefined
              }
              onSelect={() =>
                t.number === current ? onClose() : onPick(t.number)
              }
            />
          ))}
        </List.Section>
      </Sheet.Content>
    </Sheet>
  )
}
