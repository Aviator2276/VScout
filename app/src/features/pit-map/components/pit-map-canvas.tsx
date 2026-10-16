// The pit map drawing (features/pit-map.md): areas, walls, labels and arrows from the layout, and
// each pit colored by its status in the app's theme tokens, so light, dark and increased contrast
// follow the app. Map units scale with zoom; strokes don't (non-scaling), so outlines stay crisp.
import { memo } from "react"
import {
  Camera,
  CameraOff,
  ClipboardCheck,
  ClipboardX,
} from "@/components/icons/icon"
import { cn } from "@/lib/utils"
import { bounds, dimmed, pitStatus } from "../utils/pit-map-model"
import type {
  PitFilter,
  PitModel,
  PitProgress,
  PitSlot,
  PitStatus,
  ViewTransform,
} from "../utils/pit-map-model"

const PIT_CLASS: Record<PitStatus, string> = {
  done: "fill-success/25 stroke-success",
  partial: "fill-warning/25 stroke-warning",
  todo: "fill-card stroke-muted-foreground/60",
  empty: "fill-muted/60 stroke-border",
}

export const STATUS_LABEL: Record<PitStatus, string> = {
  done: "Done",
  partial: "Partly done",
  todo: "To do",
  empty: "Empty",
}

export function pitLabel(
  slot: PitSlot,
  progress: PitProgress,
  names: ReadonlyMap<number, string>
): string {
  const pit = slot.address ? `Pit ${slot.address}` : "Pit"
  if (slot.teamNumber === null) return `${pit}, empty`
  const name = names.get(slot.teamNumber)
  return [
    pit,
    `team ${slot.teamNumber}`,
    ...(name ? [name] : []),
    progress.scouted.has(slot.teamNumber) ? "pit-scouted" : "not pit-scouted",
    progress.photographed.has(slot.teamNumber) ? "photo taken" : "no photo",
  ].join(", ")
}

export interface PitMapCanvasProps {
  model: PitModel
  progress: PitProgress
  names: ReadonlyMap<number, string>
  ourTeam: number | null
  /** the searched team: a thick ring */
  highlight?: number | null
  /** the selected pit's address */
  selected?: string | null
  filter?: PitFilter
  /** pan/zoom; without it the drawing fits its box (the widget) */
  transform?: ViewTransform
  /** one team's pit stands out and the rest dim (the team page) */
  spotlight?: number | null
  /** makes team pits buttons */
  onSelect?: (slot: PitSlot) => void
  className?: string
}

export const PitMapCanvas = memo(function Canvas({
  model,
  progress,
  names,
  ourTeam,
  highlight = null,
  selected = null,
  filter = "all",
  transform,
  spotlight = null,
  onSelect,
  className,
}: PitMapCanvasProps) {
  const all = bounds([
    ...model.slots,
    ...model.areas,
    ...model.walls,
    ...model.labels.filter((l) => l.w > 0),
  ]) ?? { x: 0, y: 0, w: model.width, h: model.height }
  // fit mode: keep pits clear of the box's rounded corners
  const pad = Math.max(8, Math.max(all.w, all.h) * 0.03)
  const interactive = !!onSelect
  const counts = { done: 0, partial: 0, todo: 0 }
  for (const s of model.slots) {
    const st = pitStatus(s.teamNumber, progress)
    if (st !== "empty") counts[st]++
  }
  return (
    <svg
      className={cn("block size-full select-none", className)}
      viewBox={
        transform
          ? undefined
          : `${all.x - pad} ${all.y - pad} ${all.w + pad * 2} ${all.h + pad * 2}`
      }
      preserveAspectRatio="xMidYMid meet"
      role={interactive ? "group" : "img"}
      aria-label={
        interactive
          ? "Pit map"
          : spotlight !== null
            ? `Pit map with team ${spotlight}’s pit highlighted`
            : `Pit map: ${counts.done} done, ${counts.partial} partly done, ${counts.todo} to do${ourTeam && model.slots.some((s) => s.teamNumber === ourTeam) ? ". Our pit is highlighted." : ""}`
      }
    >
      {/* the SVG attribute, not a CSS transform: Safari clips and blurs CSS-transformed SVG groups */}
      <g
        transform={
          transform
            ? `translate(${transform.x} ${transform.y}) scale(${transform.k})`
            : undefined
        }
      >
        <g aria-hidden>
          {model.areas.map((a, i) => (
            <g key={`a${i}`}>
              <rect
                x={a.x}
                y={a.y}
                width={a.w}
                height={a.h}
                rx={4}
                className="fill-tile-blue/15 stroke-tile-blue/50"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={a.x + a.w / 2}
                y={a.y + a.h / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={Math.max(10, Math.min(a.w, a.h) * 0.18)}
                className="fill-foreground/75 font-medium"
              >
                {a.label}
              </text>
            </g>
          ))}
          {model.walls.map((w, i) => (
            <rect
              key={`w${i}`}
              x={w.x}
              y={w.y}
              width={Math.max(w.w, 2)}
              height={Math.max(w.h, 2)}
              className="fill-muted-foreground/50"
            />
          ))}
        </g>

        {model.slots.map((s) => (
          <Pit
            key={s.address || `t${s.teamNumber}`}
            slot={s}
            status={pitStatus(s.teamNumber, progress)}
            scouted={
              s.teamNumber !== null && progress.scouted.has(s.teamNumber)
            }
            photographed={
              s.teamNumber !== null && progress.photographed.has(s.teamNumber)
            }
            ours={s.teamNumber !== null && s.teamNumber === ourTeam}
            highlighted={
              s.teamNumber !== null &&
              (s.teamNumber === highlight || s.teamNumber === spotlight)
            }
            selected={!!s.address && s.address === selected}
            dim={
              spotlight !== null
                ? s.teamNumber !== spotlight
                : dimmed(pitStatus(s.teamNumber, progress), filter)
            }
            label={pitLabel(s, progress, names)}
            onSelect={onSelect}
          />
        ))}

        <g aria-hidden className="pointer-events-none">
          {model.labels.map((l, i) => (
            <text
              key={`l${i}`}
              x={l.w ? l.x + l.w / 2 : l.x}
              y={l.h ? l.y + l.h / 2 : l.y}
              textAnchor={l.w ? "middle" : "start"}
              dominantBaseline={l.h ? "central" : "auto"}
              fontSize={l.w ? Math.max(12, Math.min(l.w, l.h) * 0.12) : 14}
              className="fill-muted-foreground font-heading font-semibold tracking-wide uppercase"
            >
              {l.text}
            </text>
          ))}
          {model.arrows.map((a, i) => (
            <text
              key={`r${i}`}
              x={a.x + a.w / 2}
              y={a.y + a.h / 2}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={Math.min(a.w, a.h) * 0.8}
              transform={`rotate(${a.angle} ${a.x + a.w / 2} ${a.y + a.h / 2})`}
              className="fill-muted-foreground"
            >
              →
            </text>
          ))}
        </g>
      </g>
    </svg>
  )
})

function Pit({
  slot: s,
  status,
  scouted,
  photographed,
  ours,
  highlighted,
  selected,
  dim,
  label,
  onSelect,
}: {
  slot: PitSlot
  status: PitStatus
  scouted: boolean
  photographed: boolean
  ours: boolean
  highlighted: boolean
  selected: boolean
  dim: boolean
  label: string
  onSelect: ((slot: PitSlot) => void) | undefined
}) {
  const side = Math.min(s.w, s.h)
  const font = side * 0.27
  const icon = side * 0.2
  const cx = s.x + s.w / 2
  const hasTeam = s.teamNumber !== null
  const button = hasTeam && !!onSelect
  const ring = selected || highlighted || ours
  return (
    <g
      role={button ? "button" : undefined}
      tabIndex={button ? 0 : undefined}
      aria-label={button ? label : undefined}
      aria-pressed={button ? selected : undefined}
      aria-hidden={button ? undefined : true}
      onClick={button ? () => onSelect(s) : undefined}
      onKeyDown={
        button
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                onSelect(s)
              }
            }
          : undefined
      }
      className={cn(
        "transition-opacity duration-200 outline-none",
        button &&
          "cursor-pointer [&:focus-visible>rect:first-child]:stroke-ring",
        dim && "opacity-25"
      )}
    >
      <rect
        x={s.x}
        y={s.y}
        width={s.w}
        height={s.h}
        rx={side * 0.08}
        className={cn(
          PIT_CLASS[status],
          status === "empty" && "[stroke-dasharray:4_3]"
        )}
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
      />
      {ring ? (
        <rect
          x={s.x + 1}
          y={s.y + 1}
          width={s.w - 2}
          height={s.h - 2}
          rx={side * 0.08}
          className={cn(
            "fill-none",
            selected || highlighted ? "stroke-primary" : "stroke-primary/70"
          )}
          strokeWidth={selected || highlighted ? 4 : 2.5}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      <text
        x={cx}
        y={hasTeam ? s.y + s.h * 0.4 : s.y + s.h / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={hasTeam ? font : font * 0.7}
        className={cn(
          "font-heading tabular-nums",
          hasTeam ? "fill-foreground font-semibold" : "fill-muted-foreground"
        )}
      >
        {hasTeam ? s.teamNumber : s.address}
      </text>
      {hasTeam ? (
        <g aria-hidden>
          {s.address ? (
            <text
              x={s.x + side * 0.08}
              y={s.y + side * 0.08}
              dominantBaseline="hanging"
              fontSize={font * 0.5}
              className="fill-muted-foreground"
            >
              {s.address}
            </text>
          ) : null}
          {scouted ? (
            <ClipboardCheck
              x={cx - icon * 1.15}
              y={s.y + s.h * 0.62}
              width={icon}
              height={icon}
              className="text-success"
            />
          ) : (
            <ClipboardX
              x={cx - icon * 1.15}
              y={s.y + s.h * 0.62}
              width={icon}
              height={icon}
              className="text-destructive"
            />
          )}
          {photographed ? (
            <Camera
              x={cx + icon * 0.15}
              y={s.y + s.h * 0.62}
              width={icon}
              height={icon}
              className="text-success"
            />
          ) : (
            <CameraOff
              x={cx + icon * 0.15}
              y={s.y + s.h * 0.62}
              width={icon}
              height={icon}
              className="text-destructive"
            />
          )}
        </g>
      ) : null}
    </g>
  )
}
