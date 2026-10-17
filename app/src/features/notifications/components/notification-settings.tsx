// Settings → Notifications (push-notifications.md §2–§4, features/settings.md): this device's push
// state with what to do about it, then the categories (synced per user, ADR-033). Guests get one
// switch for announcements on this device (ADR-066).
import { Button } from "@/components/controls/button"
import { CountStepper } from "@/components/controls/count-stepper"
import { Segmented } from "@/components/controls/segmented"
import { Plus, Trash2 } from "@/components/icons/icon"
import { List } from "@/components/list/list"
import type { UserSettingsDocument } from "@/lib/contracts/user-settings"
import type { PushState } from "@/lib/push/push-state"

type Prefs = UserSettingsDocument["notifications"]

export interface TeamTiming {
  /** null when nobody has changed it */
  averageOffsetMinutes: number | null
  users: number
}

const MAX_EXTRA_REMINDERS = 2

const STATE_COPY: Record<PushState, { title: string; detail: string }> = {
  subscribed: {
    title: "On for this device",
    detail: "You’ll get the notifications chosen below.",
  },
  "can-prompt": {
    title: "Off",
    detail: "Turn them on to hear about messages and announcements.",
  },
  snoozed: {
    title: "Off",
    detail: "Turn them on to hear about messages and announcements.",
  },
  "needs-tap": {
    title: "Almost there",
    detail: "Tap Turn On once more to finish setting up.",
  },
  denied: {
    title: "Blocked",
    detail:
      "iPhone: Settings → Notifications → VScout → Allow Notifications. Android: long-press the app icon → App info → Notifications.",
  },
  "needs-install": {
    title: "Add VScout to your Home Screen first",
    detail:
      "In Safari: Share → Add to Home Screen, then open VScout from the icon. Notifications, offline storage and full screen only work there.",
  },
  unsupported: import.meta.env.DEV
    ? {
        // the dev server has no service worker, which push needs (owner asked why)
        title: "Not available in development builds",
        detail:
          "Push notifications need the installed app from a release build (HTTPS). The bell’s in-app notifications still work.",
      }
    : {
        title: "Not available",
        detail: "This browser can’t show notifications from VScout.",
      },
}

export function NotificationSettings({
  state,
  prefs,
  guest,
  onEnable,
  onDisable,
  onTest,
  onChange,
  teamTiming,
}: {
  state: PushState
  prefs: Prefs
  guest: boolean
  /** GET /match-timing: the team's average correction; null/undefined = unknown (offline) */
  teamTiming?: TeamTiming | null
  onEnable: () => void
  onDisable: () => void
  onTest: () => void
  onChange: (patch: Partial<Prefs>) => void
}) {
  const copy = STATE_COPY[state]
  const on = state === "subscribed"
  return (
    <div className="flex flex-col gap-2">
      <section aria-labelledby="push-state" className="rounded-2xl bg-card p-4">
        <h2 id="push-state" className="text-headline">
          {copy.title}
        </h2>
        <p className="mt-1 text-subhead text-muted-foreground">{copy.detail}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {state === "can-prompt" ||
          state === "snoozed" ||
          state === "needs-tap" ? (
            <Button onClick={onEnable}>Turn On</Button>
          ) : null}
          {on ? (
            <>
              <Button variant="secondary" onClick={onTest}>
                Send a Test
              </Button>
              <Button variant="plain" onClick={onDisable}>
                Turn Off on This Device
              </Button>
            </>
          ) : null}
        </div>
      </section>
      {guest ? null : (
        <>
          <List.Section
            title="Send me"
            footer="In the app’s notification list and as push notifications. These follow you to every device you sign in on."
          >
            <List.Toggle
              title="Announcements"
              checked={prefs.announcements}
              onCheckedChange={(announcements) => onChange({ announcements })}
            />
            <List.Toggle
              title="Direct messages"
              checked={prefs.directMessages}
              onCheckedChange={(directMessages) => onChange({ directMessages })}
            />
            <List.Toggle
              title="Our match is coming up"
              checked={prefs.ourMatchQueue}
              onCheckedChange={(ourMatchQueue) => onChange({ ourMatchQueue })}
            />
            <List.Toggle
              title="A watched team’s match is coming up"
              checked={prefs.watchedMatchQueue}
              onCheckedChange={(watchedMatchQueue) =>
                onChange({ watchedMatchQueue })
              }
            />
            <List.Toggle
              title="Our match results"
              checked={prefs.matchResults}
              onCheckedChange={(matchResults) => onChange({ matchResults })}
            />
          </List.Section>
          <section className="mt-4 flex flex-col gap-2">
            <h3 className="px-4 text-footnote text-muted-foreground uppercase">
              Event chat
            </h3>
            <Segmented
              label="Event chat"
              value={prefs.eventChat}
              onValueChange={(eventChat) => onChange({ eventChat })}
              options={[
                { value: "all", label: "Every Message" },
                { value: "mentions", label: "Mentions" },
                { value: "off", label: "Off" },
              ]}
            />
          </section>
          <MatchReminders prefs={prefs} onChange={onChange} />
          <MatchTiming
            offset={prefs.matchOffsetMinutes}
            team={teamTiming ?? null}
            onChange={(matchOffsetMinutes) => onChange({ matchOffsetMinutes })}
          />
          <p className="px-4 text-footnote text-muted-foreground">
            Urgent announcements always come through while notifications are on.
          </p>
        </>
      )}
    </div>
  )
}

/** "3 minutes" / "1 minute" */
const minutes = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`

/** The main reminder plus up to two more, each its own time (owner, 2026-10-17). */
function MatchReminders({
  prefs,
  onChange,
}: {
  prefs: Prefs
  onChange: (patch: Partial<Prefs>) => void
}) {
  const extras = prefs.extraMatchLeadMinutes
  const setExtra = (i: number, value: number) =>
    onChange({
      extraMatchLeadMinutes: extras.map((m, j) => (j === i ? value : m)),
    })
  const add = () => {
    const used = new Set([prefs.matchLeadMinutes, ...extras])
    const next = [5, 2, 15, 1, 3, 20].find((m) => !used.has(m)) ?? 1
    onChange({ extraMatchLeadMinutes: [...extras, next] })
  }
  return (
    <section
      aria-labelledby="match-reminders"
      className="mt-4 flex flex-col gap-2"
    >
      <h3
        id="match-reminders"
        className="px-4 text-footnote text-muted-foreground uppercase"
      >
        Match reminders
      </h3>
      <div className="flex flex-col divide-y divide-border rounded-2xl bg-card">
        <ReminderRow
          label="First reminder"
          value={prefs.matchLeadMinutes}
          min={2}
          onValueChange={(matchLeadMinutes) => onChange({ matchLeadMinutes })}
        />
        {extras.map((m, i) => (
          <ReminderRow
            key={i}
            label={`Reminder ${i + 2}`}
            value={m}
            min={1}
            onValueChange={(v) => setExtra(i, v)}
            onRemove={() =>
              onChange({
                extraMatchLeadMinutes: extras.filter((_, j) => j !== i),
              })
            }
          />
        ))}
        {extras.length < MAX_EXTRA_REMINDERS ? (
          <button
            type="button"
            onClick={add}
            className="flex min-h-11 items-center gap-2 px-4 py-2 text-body text-primary active:bg-muted"
          >
            <Plus aria-hidden size={18} />
            Add Reminder
          </button>
        ) : null}
      </div>
      <p className="px-4 text-footnote text-muted-foreground">
        Minutes before the match starts. Each reminder comes once per match,
        from the live match estimate.
      </p>
    </section>
  )
}

function ReminderRow({
  label,
  value,
  min,
  onValueChange,
  onRemove,
}: {
  label: string
  value: number
  min: number
  onValueChange: (value: number) => void
  onRemove?: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-2">
      <span className="flex items-center gap-1 text-body whitespace-nowrap">
        {onRemove ? (
          <button
            type="button"
            aria-label={`Remove ${label}`}
            onClick={onRemove}
            className="-ms-3 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-destructive active:bg-muted"
          >
            <Trash2 aria-hidden size={18} />
          </button>
        ) : null}
        {label}
      </span>
      <CountStepper
        label={`${label}, minutes before`}
        value={value}
        min={min}
        max={30}
        onValueChange={onValueChange}
      />
    </div>
  )
}

function describeOffset(offset: number): string {
  if (offset === 0) return "Matches start when predicted."
  return `Matches start ${minutes(Math.abs(offset))} ${offset > 0 ? "later" : "earlier"} than predicted.`
}

function describeAverage(team: TeamTiming): string {
  if (team.averageOffsetMinutes === null || team.users === 0)
    return "No one on the team has adjusted this yet."
  const avg = team.averageOffsetMinutes
  const people = `${team.users} ${team.users === 1 ? "person" : "people"}`
  if (avg === 0) return `Team average: on time (${people}).`
  return `Team average: ${Math.abs(avg)} min ${avg > 0 ? "later" : "earlier"} (${people}).`
}

/** The user's correction to the live estimate, with the team's average beside it (owner). */
function MatchTiming({
  offset,
  team,
  onChange,
}: {
  offset: number
  team: TeamTiming | null
  onChange: (offset: number) => void
}) {
  const suggested =
    team?.averageOffsetMinutes !== null &&
    team?.averageOffsetMinutes !== undefined
      ? Math.round(team.averageOffsetMinutes)
      : null
  return (
    <section
      aria-labelledby="match-timing"
      className="mt-4 flex flex-col gap-2"
    >
      <h3
        id="match-timing"
        className="px-4 text-footnote text-muted-foreground uppercase"
      >
        Match timing
      </h3>
      <div className="flex flex-col gap-2 rounded-2xl bg-card px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-body">Adjust by</span>
          <CountStepper
            label="Match timing adjustment, minutes"
            value={offset}
            min={-15}
            max={15}
            onValueChange={onChange}
          />
        </div>
        <p aria-live="polite" className="text-subhead">
          {describeOffset(offset)}
        </p>
        {team ? (
          <p className="text-footnote text-muted-foreground">
            {describeAverage(team)}
          </p>
        ) : null}
        {suggested !== null && suggested !== offset ? (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => onChange(suggested)}
          >
            Use Team Average ({suggested > 0 ? "+" : ""}
            {suggested} min)
          </Button>
        ) : null}
      </div>
      <p className="px-4 text-footnote text-muted-foreground">
        If reminders arrive too early or too late compared with when matches
        really start, move this until they line up. Later (+) delays your
        reminders; earlier (−) sends them sooner.
      </p>
    </section>
  )
}
