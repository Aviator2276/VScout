// Widgets owned by home itself (features/home.md H5): the Clock. The Pit Map lives in features/pit-map.
import { WidgetCard } from "@/components/grid/widget-card"
import { useNow } from "@/hooks/use-now"
import { settingOn } from "@/config/widget-catalog"
import type { WidgetProps } from "@/types/widget"

const clocks = new Map<string, Intl.DateTimeFormat>()
function clockFormat(seconds: boolean, hour24: boolean): Intl.DateTimeFormat {
  const key = `${seconds}-${hour24}`
  let f = clocks.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, {
      hour: hour24 ? "2-digit" : "numeric",
      minute: "2-digit",
      ...(seconds ? { second: "2-digit" } : {}),
      hourCycle: hour24 ? "h23" : "h12",
    })
    clocks.set(key, f)
  }
  return f
}
const day = new Intl.DateTimeFormat(undefined, { weekday: "long" })

export function ClockWidget({ w, h, config }: WidgetProps) {
  const seconds = settingOn("clock", config, "seconds")
  const hour24 = settingOn("clock", config, "hour24")
  const showDay = settingOn("clock", config, "showDay")
  const now = useNow(seconds ? 1000 : 15_000)
  const tiny = w === 1
  return (
    <WidgetCard title="Clock" compact={h === 1}>
      <p className="flex h-full flex-col justify-center" aria-live="off">
        <time
          dateTime={new Date(now).toISOString()}
          className={
            tiny
              ? "font-heading text-headline tabular-nums"
              : "font-heading text-title-1 tabular-nums"
          }
        >
          {clockFormat(seconds, hour24).format(now)}
        </time>
        {tiny || !showDay ? null : (
          <span className="text-footnote text-muted-foreground">
            {day.format(now)}
          </span>
        )}
        {h >= 2 ? (
          <span className="text-footnote text-muted-foreground">
            Delay unknown
          </span>
        ) : null}
      </p>
    </WidgetCard>
  )
}
