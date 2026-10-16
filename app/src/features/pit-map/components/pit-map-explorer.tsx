// The full Pit Map (features/pit-map.md): search, a status filter, zoom and pan, a legend with
// counts, and a card for the selected pit. Props in, UI out; the route supplies data and navigation.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ReactNode } from "react"
import { Button } from "@/components/controls/button"
import { Segmented } from "@/components/controls/segmented"
import { SearchField } from "@/components/form/search-field"
import {
  Camera,
  CameraOff,
  ClipboardCheck,
  ClipboardX,
  Scan,
  ZoomIn,
  ZoomOut,
} from "@/components/icons/icon"
import { cn } from "@/lib/utils"
import type { WirePitMap } from "@/lib/contracts/pit-map"
import { usePanZoom } from "../hooks/use-pan-zoom"
import {
  bounds,
  centerOn,
  fitTransform,
  pitModel,
  pitStatus,
  searchPits,
  statusCounts,
} from "../utils/pit-map-model"
import type { PitFilter, PitProgress, PitSlot } from "../utils/pit-map-model"
import { PitMapCanvas, STATUS_LABEL } from "./pit-map-canvas"

const FILTERS = [
  { value: "all", label: "All" },
  { value: "todo", label: "To Do" },
  { value: "done", label: "Done" },
] as const satisfies ReadonlyArray<{ value: PitFilter; label: string }>

/** how far a search or deep link zooms in, relative to the fitted map */
const FOCUS_ZOOM = 3

export interface PitMapExplorerProps {
  map: WirePitMap
  progress: PitProgress
  names: ReadonlyMap<number, string>
  ourTeam: number | null
  filter: PitFilter
  onFilterChange: (filter: PitFilter) => void
  /** a team to select and center on first show (`?team=`) */
  focusTeam?: number | null
  onOpenTeam: (teamNumber: number) => void
  /** shown for roles that can pit-scout */
  onPitScout?: ((teamNumber: number) => void) | undefined
}

export function PitMapExplorer({
  map,
  progress,
  names,
  ourTeam,
  filter,
  onFilterChange,
  focusTeam = null,
  onOpenTeam,
  onPitScout,
}: PitMapExplorerProps) {
  const model = useMemo(() => pitModel(map), [map])
  const box = useMemo(
    () =>
      bounds([...model.slots, ...model.areas, ...model.walls]) ?? {
        x: 0,
        y: 0,
        w: model.width,
        h: model.height,
      },
    [model]
  )
  const [query, setQuery] = useState("")
  /** a pit the user tapped or picked; cleared by a new search */
  const [picked, setPicked] = useState<string | null>(null)

  const { attach, t, size, set, zoomBy, consumeDrag } = usePanZoom(
    useCallback(
      (vp: { w: number; h: number }) => {
        const k = vp.w ? fitTransform(box, vp).k : 1
        return { min: k * 0.25, max: k * 8 }
      },
      [box]
    )
  )
  const fit = useMemo(
    () => (size.w ? fitTransform(box, size) : null),
    [box, size]
  )
  const fitK = fit?.k ?? 1

  const matches = useMemo(
    () => searchPits(model.slots, query, names),
    [model.slots, query, names]
  )
  const best = matches[0] ?? null
  const counts = statusCounts(model.slots, progress)
  const focusSlot =
    focusTeam !== null
      ? (model.slots.find((s) => s.teamNumber === focusTeam) ?? null)
      : null
  const selected =
    picked ??
    (query.trim() ? best && slotKey(best) : focusSlot && slotKey(focusSlot)) ??
    null
  const selectedSlot = selected
    ? (model.slots.find((s) => slotKey(s) === selected) ?? null)
    : null

  const centerSlot = (slot: PitSlot) => {
    if (size.w) set(centerOn(slot, size, fitK * FOCUS_ZOOM), true)
  }
  const focus = (slot: PitSlot) => {
    setPicked(slotKey(slot))
    centerSlot(slot)
  }
  const search = (q: string) => {
    setQuery(q)
    setPicked(null)
    const top = searchPits(model.slots, q, names)[0]
    if (top && (!best || slotKey(top) !== slotKey(best))) centerSlot(top)
  }

  // first measure: fit, or center on the deep-linked team
  const placed = useRef(false)
  useEffect(() => {
    if (placed.current || !fit) return
    placed.current = true
    set(focusSlot ? centerOn(focusSlot, size, fit.k * FOCUS_ZOOM) : fit)
  }, [fit, focusSlot, size, set])

  const percent = Math.round((t.k / fitK) * 100)
  const footnote = query.trim()
    ? best
      ? `${best.address ? `Pit ${best.address}` : "Pit"}${best.teamNumber !== null ? ` · ${best.teamNumber}${names.get(best.teamNumber) ? ` ${names.get(best.teamNumber)}` : ""}` : " · empty"}`
      : `No pit for “${query.trim()}”`
    : undefined

  return (
    <div className="flex flex-col gap-3">
      <SearchField
        label="Search pits"
        landmark="Pit map"
        value={query}
        onValueChange={search}
        placeholder="Team, name or pit"
        footnote={footnote}
      />
      {matches.length > 1 ? (
        <ul aria-label="Other matches" className="-mt-2 flex flex-wrap gap-2">
          {matches.slice(1, 6).map((s) => (
            <li key={slotKey(s)}>
              <button
                type="button"
                onClick={() => focus(s)}
                className="hit-44 rounded-full bg-muted px-3 py-1.5 text-subhead"
              >
                {s.teamNumber ?? s.address}
                {s.address && s.teamNumber !== null ? (
                  <span className="text-muted-foreground"> · {s.address}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <Segmented
        label="Show pits"
        options={FILTERS}
        value={filter}
        onValueChange={onFilterChange}
      />

      {/* the map's own shape, between 320 px and 60% of the screen tall */}
      <div
        className="relative max-h-[60dvh] min-h-80 w-full overflow-hidden rounded-[22px] border border-border bg-surface-grouped"
        style={{ aspectRatio: `${box.w + 48} / ${box.h + 48}` }}
      >
        <div
          ref={attach}
          tabIndex={0}
          role="application"
          aria-roledescription="map"
          aria-label="Pit map. Drag to pan, pinch or use plus and minus to zoom."
          // absolute, not size-full: Safari resolves a percentage height against the box's
          // aspect-ratio height and ignores its min-height, which cut the map off part way down
          className="absolute inset-0 cursor-grab touch-none outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          onClickCapture={(e) => {
            // a drag ends in a click on whatever is under the pointer: don't select it
            if (consumeDrag()) e.stopPropagation()
          }}
        >
          <PitMapCanvas
            model={model}
            progress={progress}
            names={names}
            ourTeam={ourTeam}
            highlight={query.trim() ? (best?.teamNumber ?? null) : null}
            selected={selected}
            filter={filter}
            transform={fit ? t : undefined}
            onSelect={(s) => setPicked(slotKey(s))}
          />
        </div>
      </div>

      {/* under the map, never over it: floating controls covered the bottom pits on phones */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <Legend counts={counts} />
        <div
          role="toolbar"
          aria-label="Map zoom"
          className="ms-auto flex items-center gap-0.5 rounded-full bg-muted p-0.5"
        >
          <MapButton label="Zoom Out" onPress={() => zoomBy(1 / 1.5)}>
            <ZoomOut aria-hidden size={20} />
          </MapButton>
          <output
            aria-live="polite"
            aria-label="Zoom"
            className="min-w-12 text-center text-footnote tabular-nums"
          >
            {percent}%
          </output>
          <MapButton label="Zoom In" onPress={() => zoomBy(1.5)}>
            <ZoomIn aria-hidden size={20} />
          </MapButton>
          <MapButton
            label="Show All Pits"
            onPress={() => fit && set(fit, true)}
          >
            <Scan aria-hidden size={20} />
          </MapButton>
        </div>
      </div>

      {selectedSlot && selectedSlot.teamNumber !== null ? (
        <SelectedPit
          slot={selectedSlot}
          teamNumber={selectedSlot.teamNumber}
          name={names.get(selectedSlot.teamNumber) ?? null}
          progress={progress}
          ours={selectedSlot.teamNumber === ourTeam}
          onOpenTeam={onOpenTeam}
          onPitScout={onPitScout}
        />
      ) : null}
    </div>
  )
}

const slotKey = (s: PitSlot) => s.address || `team-${s.teamNumber}`

function MapButton({
  label,
  onPress,
  children,
}: {
  label: string
  onPress: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onPress}
      className="inline-flex size-11 items-center justify-center rounded-full text-primary active:bg-foreground/10"
    >
      {children}
    </button>
  )
}

function Legend({ counts }: { counts: ReturnType<typeof statusCounts> }) {
  const items = [
    { key: "done", swatch: "bg-success/25 border-success" },
    { key: "partial", swatch: "bg-warning/25 border-warning" },
    { key: "todo", swatch: "bg-card border-muted-foreground/60" },
  ] as const
  return (
    <ul
      aria-label="Legend"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-footnote text-muted-foreground"
    >
      {items.map((i) => (
        <li key={i.key} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn("size-3.5 rounded-[4px] border-[1.5px]", i.swatch)}
          />
          {STATUS_LABEL[i.key]}
          <span className="font-medium text-foreground tabular-nums">
            {counts[i.key]}
          </span>
        </li>
      ))}
      <li className="flex items-center gap-3">
        <span className="flex items-center gap-1">
          <ClipboardCheck aria-hidden size={14} className="text-success" />
          Pit-scouted
        </span>
        <span className="flex items-center gap-1">
          <Camera aria-hidden size={14} className="text-success" />
          Photo
        </span>
      </li>
    </ul>
  )
}

function SelectedPit({
  slot,
  teamNumber,
  name,
  progress,
  ours,
  onOpenTeam,
  onPitScout,
}: {
  slot: PitSlot
  teamNumber: number
  name: string | null
  progress: PitProgress
  ours: boolean
  onOpenTeam: (teamNumber: number) => void
  onPitScout: ((teamNumber: number) => void) | undefined
}) {
  const scouted = progress.scouted.has(teamNumber)
  const photo = progress.photographed.has(teamNumber)
  const status = pitStatus(teamNumber, progress)
  return (
    <section
      aria-label={`Pit ${slot.address || ""} selected`.replace("  ", " ")}
      className="flex flex-col gap-3 rounded-[22px] bg-card p-4 shadow-xs"
    >
      <header className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <p className="font-heading text-title-3 tabular-nums">
            {teamNumber}
            {ours ? (
              <span className="ms-2 align-middle text-footnote font-semibold text-primary">
                Our pit
              </span>
            ) : null}
          </p>
          {name ? (
            <p className="truncate text-subhead text-muted-foreground">
              {name}
            </p>
          ) : null}
        </div>
        <p className="shrink-0 text-footnote text-muted-foreground">
          {slot.address ? `Pit ${slot.address} · ` : ""}
          {STATUS_LABEL[status]}
        </p>
      </header>
      <ul className="flex flex-col gap-1.5 text-subhead">
        <li className="flex items-center gap-2">
          {scouted ? (
            <ClipboardCheck aria-hidden size={18} className="text-success" />
          ) : (
            <ClipboardX aria-hidden size={18} className="text-destructive" />
          )}
          {scouted ? "Pit-scouted" : "Not pit-scouted yet"}
        </li>
        <li className="flex items-center gap-2">
          {photo ? (
            <Camera aria-hidden size={18} className="text-success" />
          ) : (
            <CameraOff aria-hidden size={18} className="text-destructive" />
          )}
          {photo ? "Robot photo taken" : "No robot photo yet"}
        </li>
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button className="flex-1" onClick={() => onOpenTeam(teamNumber)}>
          Open Team
        </Button>
        {onPitScout ? (
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => onPitScout(teamNumber)}
          >
            {scouted ? "Edit Pit Scouting" : "Pit Scout"}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
