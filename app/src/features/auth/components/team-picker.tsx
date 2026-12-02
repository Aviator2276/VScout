// The team row on the sign-in screen (features/multi-team.md MT-6). A pop-up button: one choice
// that changes what the form signs in to, with the current team shown (HIG pop-up buttons).
// Hidden when the address names the team (team2276.vscout.app) or the server has one team.
import { useId } from "react"
import { Dropdown } from "@/components/controls/dropdown"
import type { TeamOption } from "@/lib/api/adapters/team-adapter"

export function teamLabel(t: TeamOption): string {
  return t.name && t.name !== `Team ${t.number}`
    ? `${t.number} · ${t.name}`
    : `Team ${t.number}`
}

export function TeamPicker({
  teams,
  value,
  onChange,
}: {
  teams: ReadonlyArray<TeamOption>
  value: number
  onChange: (team: number) => void
}) {
  const hint = useId()
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden className="text-sm leading-snug font-medium">
        Team
      </span>
      <Dropdown
        label="Team"
        options={teams.map((t) => ({
          value: String(t.number),
          label: teamLabel(t),
        }))}
        value={String(value)}
        onValueChange={(v) => onChange(Number(v))}
        describedBy={hint}
      />
      <p id={hint} className="text-footnote text-muted-foreground">
        Your account belongs to one team. Ask your team admin if you're not
        sure.
      </p>
    </div>
  )
}
