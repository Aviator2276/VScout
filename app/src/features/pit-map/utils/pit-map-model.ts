// The pit map as the app draws it (features/pit-map.md): the server's layout (or, from an older
// server, just its team pits), each pit's status, search and the fit transform. Pure.
import type { WirePitMap } from "@/lib/contracts/pit-map"

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface PitSlot extends Box {
  /** "A12"; empty from a legacy map that didn't send addresses */
  address: string
  teamNumber: number | null
}

export interface PitModel {
  width: number
  height: number
  slots: ReadonlyArray<PitSlot>
  areas: ReadonlyArray<Box & { label: string }>
  labels: ReadonlyArray<Box & { text: string }>
  walls: ReadonlyArray<Box>
  arrows: ReadonlyArray<Box & { angle: number }>
}

export function pitModel(map: WirePitMap): PitModel {
  const layout = map.layout
  const slots: PitSlot[] = layout
    ? layout.slots.map((s) => ({ ...s }))
    : map.pits.map((p) => ({ ...p, address: p.address ?? "" }))
  const shapes: Box[] = [...slots, ...(layout?.areas ?? [])]
  const width = map.width ?? Math.max(1, ...shapes.map((b) => b.x + b.w))
  const height = map.height ?? Math.max(1, ...shapes.map((b) => b.y + b.h))
  return {
    width,
    height,
    slots,
    areas: layout?.areas ?? [],
    labels: layout?.labels ?? [],
    walls: layout?.walls ?? [],
    arrows: layout?.arrows ?? [],
  }
}

// ---- status ---------------------------------------------------------------------------------

export type PitStatus = "done" | "partial" | "todo" | "empty"

export interface PitProgress {
  /** teams with at least one pit-scouting record at this event */
  scouted: ReadonlySet<number>
  /** teams with at least one robot photo at this event */
  photographed: ReadonlySet<number>
}

export function pitStatus(
  teamNumber: number | null,
  progress: PitProgress
): PitStatus {
  if (teamNumber === null) return "empty"
  const n =
    (progress.scouted.has(teamNumber) ? 1 : 0) +
    (progress.photographed.has(teamNumber) ? 1 : 0)
  return n === 2 ? "done" : n === 1 ? "partial" : "todo"
}

export type PitFilter = "all" | "todo" | "done"

/** Is the pit outside the filter (drawn dimmed)? Empty pits are never "to do". */
export function dimmed(status: PitStatus, filter: PitFilter): boolean {
  if (filter === "all") return false
  if (filter === "done") return status !== "done"
  return status !== "todo" && status !== "partial"
}

export function statusCounts(
  slots: ReadonlyArray<PitSlot>,
  progress: PitProgress
): Record<PitStatus, number> {
  const counts: Record<PitStatus, number> = {
    done: 0,
    partial: 0,
    todo: 0,
    empty: 0,
  }
  for (const s of slots) counts[pitStatus(s.teamNumber, progress)]++
  return counts
}

// ---- search ---------------------------------------------------------------------------------

/**
 * Pits matching `query`, best first: an exact team number or pit address, then a team number
 * prefix, then a name or address containing it.
 */
export function searchPits(
  slots: ReadonlyArray<PitSlot>,
  query: string,
  names: ReadonlyMap<number, string>
): PitSlot[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const ranked: Array<[number, PitSlot]> = []
  for (const s of slots) {
    const num = s.teamNumber === null ? "" : String(s.teamNumber)
    const addr = s.address.toLowerCase()
    const name =
      s.teamNumber === null ? "" : (names.get(s.teamNumber) ?? "").toLowerCase()
    const rank =
      num === q || addr === q
        ? 0
        : num.startsWith(q)
          ? 1
          : name.includes(q) || (addr && addr.startsWith(q))
            ? 2
            : -1
    if (rank >= 0) ranked.push([rank, s])
  }
  return ranked
    .sort(
      (a, b) =>
        a[0] - b[0] || (a[1].teamNumber ?? 1e9) - (b[1].teamNumber ?? 1e9)
    )
    .map(([, s]) => s)
}

// ---- view transform -------------------------------------------------------------------------

/** screen = map × k + (x, y) */
export interface ViewTransform {
  k: number
  x: number
  y: number
}

export function bounds(boxes: ReadonlyArray<Box>): Box | null {
  if (!boxes.length) return null
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  }
}

/** Shows `box` centered in the viewport with `margin` px around it. */
export function fitTransform(
  box: Box,
  viewport: { w: number; h: number },
  margin = 12
): ViewTransform {
  const k = Math.max(
    1e-3,
    Math.min(
      (viewport.w - margin * 2) / Math.max(box.w, 1),
      (viewport.h - margin * 2) / Math.max(box.h, 1)
    )
  )
  return {
    k,
    x: viewport.w / 2 - (box.x + box.w / 2) * k,
    y: viewport.h / 2 - (box.y + box.h / 2) * k,
  }
}

/** Scales by `factor` around a screen point, clamped to [min, max]. */
export function zoomAround(
  t: ViewTransform,
  factor: number,
  point: { x: number; y: number },
  limits: { min: number; max: number }
): ViewTransform {
  const k = Math.min(limits.max, Math.max(limits.min, t.k * factor))
  const f = k / t.k
  return {
    k,
    x: point.x - (point.x - t.x) * f,
    y: point.y - (point.y - t.y) * f,
  }
}

/** Centers a box at scale `k`. */
export function centerOn(
  box: Box,
  viewport: { w: number; h: number },
  k: number
): ViewTransform {
  return {
    k,
    x: viewport.w / 2 - (box.x + box.w / 2) * k,
    y: viewport.h / 2 - (box.y + box.h / 2) * k,
  }
}
