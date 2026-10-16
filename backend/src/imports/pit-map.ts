// Pit map from FRC Nexus (REQUIREMENTS §6.3): Nexus describes the pit area as shapes, so the server
// draws it as an SVG and serves `{ rev, imageUrl, pits: [{ teamNumber, x, y, w, h }] }` in the
// SVG's pixel space. The parser accepts the shapes Nexus is known to use and ignores anything else.

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface ParsedMap {
  width: number
  height: number
  pits: Map<string, Rect>
  /** the team Nexus printed in a pit, by address (the pits endpoint wins where both exist) */
  pitTeams: Map<string, number>
  areas: Array<Rect & { label?: string }>
  /** text in a box (w/h 0 = anchored at a point, as older shapes give) */
  labels: Array<Rect & { text: string }>
  walls: Rect[]
  arrows: Array<Rect & { angle: number }>
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

function rectOf(v: unknown): Rect | null {
  if (!v || typeof v !== "object") return null
  const o = v as Record<string, unknown>
  const pos = (o.position ?? o.pos ?? o) as Record<string, unknown>
  const size = (o.size ?? o.dimensions ?? o) as Record<string, unknown>
  let x = num(pos.x) ?? num(pos.left)
  let y = num(pos.y) ?? num(pos.top)
  const w = num(size.width) ?? num(size.w) ?? (o.size ? num(size.x) : undefined)
  const h = num(size.height) ?? num(size.h) ?? (o.size ? num(size.y) : undefined)
  if (x === undefined || y === undefined || !w || !h || w <= 0 || h <= 0) return null
  // Nexus's `{ position, size }` shapes are centered on `position` (a 1700×1037 map holds pits
  // whose positions run 50…1650 with a size of 100); flat `{ x, y, width, height }` is top-left
  if (o.position && o.size) {
    x -= w / 2
    y -= h / 2
  }
  return { x, y, w, h }
}

function entries(container: unknown, keyFields: string[]): Array<[string, unknown]> {
  if (Array.isArray(container)) {
    return container.flatMap((item, i) => {
      if (!item || typeof item !== "object") return []
      const o = item as Record<string, unknown>
      const key = keyFields.map((k) => o[k]).find((v) => typeof v === "string" || typeof v === "number")
      return [[String(key ?? i), item] as [string, unknown]]
    })
  }
  if (container && typeof container === "object") return Object.entries(container as Record<string, unknown>)
  return []
}

export function parseNexusMap(body: unknown): ParsedMap | null {
  if (!body || typeof body !== "object") return null
  const b = body as Record<string, unknown>
  const pits = new Map<string, Rect>()
  const pitTeams = new Map<string, number>()
  for (const [addr, v] of entries(b.pits, ["address", "label", "name", "id"])) {
    const r = rectOf(v)
    if (!r) continue
    pits.set(addr, r)
    const team = Number((v as Record<string, unknown>).team)
    if (Number.isInteger(team) && team > 0) pitTeams.set(addr, team)
  }
  if (!pits.size) return null
  const areas: ParsedMap["areas"] = []
  for (const [name, v] of entries(b.areas, ["label", "name", "id"])) {
    const r = rectOf(v)
    const label = (v as Record<string, unknown>)?.label
    if (r) areas.push({ ...r, label: typeof label === "string" ? label : name })
  }
  const labels: ParsedMap["labels"] = []
  for (const [text, v] of entries(b.labels, ["text", "label", "name"])) {
    const o = v as Record<string, unknown>
    const t = typeof o?.text === "string" ? o.text : typeof o?.label === "string" ? o.label : text
    const r = rectOf(v)
    if (r) {
      labels.push({ ...r, text: t })
      continue
    }
    const pos = (o?.position ?? o) as Record<string, unknown>
    const x = num(pos?.x)
    const y = num(pos?.y)
    if (x !== undefined && y !== undefined) labels.push({ x, y, w: 0, h: 0, text: t })
  }
  const walls: Rect[] = []
  for (const [, v] of entries(b.walls, ["id"])) {
    const r = rectOf(v)
    if (r) walls.push(r)
  }
  const arrows: ParsedMap["arrows"] = []
  for (const [, v] of entries(b.arrows, ["id"])) {
    const r = rectOf(v)
    if (r) arrows.push({ ...r, angle: num((v as Record<string, unknown>).angle) ?? 0 })
  }

  // normalize into a positive coordinate space with a margin
  const all: Rect[] = [...pits.values(), ...areas, ...labels, ...walls, ...arrows]
  const minX = Math.min(...all.map((r) => r.x))
  const minY = Math.min(...all.map((r) => r.y))
  const margin = 20
  const dx = margin - minX
  const dy = margin - minY
  for (const r of all) {
    r.x += dx
    r.y += dy
  }
  // a point label needs room for its text
  const right = (r: Rect) => r.x + (r.w || 40)
  const bottom = (r: Rect) => r.y + (r.h || 20)
  const width = Math.ceil(Math.max(...all.map(right)) + margin)
  const height = Math.ceil(Math.max(...all.map(bottom)) + margin)
  return { width, height, pits, pitTeams, areas, labels, walls, arrows }
}

/** The structured layout the app draws itself (themed, per-pit status); same space as the SVG. */
export interface PitMapLayout {
  slots: Array<Rect & { address: string; teamNumber: number | null }>
  areas: Array<Rect & { label: string }>
  labels: Array<Rect & { text: string }>
  walls: Rect[]
  arrows: Array<Rect & { angle: number }>
}

const rr = (r: Rect): Rect => ({ x: r2(r.x), y: r2(r.y), w: r2(r.w), h: r2(r.h) })

export function layoutOf(map: ParsedMap, teamsByPit: Map<string, number>): PitMapLayout {
  return {
    slots: [...map.pits].map(([address, r]) => ({ address, ...rr(r), teamNumber: teamsByPit.get(address) ?? null })),
    areas: map.areas.map((a) => ({ ...rr(a), label: a.label ?? "" })),
    labels: map.labels.map((l) => ({ ...rr(l), text: l.text })),
    walls: map.walls.map(rr),
    arrows: map.arrows.map((a) => ({ ...rr(a), angle: a.angle })),
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const r2 = (n: number) => Math.round(n * 100) / 100

export function renderSvg(map: ParsedMap, teamsByPit: Map<string, number>): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${map.width} ${map.height}" width="${map.width}" height="${map.height}" font-family="system-ui, sans-serif">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ]
  for (const a of map.areas) {
    parts.push(`<rect x="${r2(a.x)}" y="${r2(a.y)}" width="${r2(a.w)}" height="${r2(a.h)}" fill="#eef1f5" stroke="#c5ccd6"/>`)
    if (a.label)
      parts.push(
        `<text x="${r2(a.x + a.w / 2)}" y="${r2(a.y + 14)}" font-size="12" text-anchor="middle" fill="#5b6573">${esc(a.label)}</text>`
      )
  }
  for (const [addr, p] of map.pits) {
    const team = teamsByPit.get(addr)
    parts.push(
      `<rect x="${r2(p.x)}" y="${r2(p.y)}" width="${r2(p.w)}" height="${r2(p.h)}" rx="2" fill="${team ? "#dbeafe" : "#f8fafc"}" stroke="#64748b"/>`
    )
    const size = Math.max(6, Math.min(p.h * 0.4, p.w * 0.3, 16))
    parts.push(
      `<text x="${r2(p.x + p.w / 2)}" y="${r2(p.y + p.h / 2)}" font-size="${r2(size)}" text-anchor="middle" dominant-baseline="central" fill="#0f172a">${esc(team ? String(team) : addr)}</text>`
    )
  }
  for (const w of map.walls)
    parts.push(`<rect x="${r2(w.x)}" y="${r2(w.y)}" width="${r2(w.w)}" height="${r2(w.h)}" fill="#94a3b8"/>`)
  for (const l of map.labels)
    parts.push(
      l.w
        ? `<text x="${r2(l.x + l.w / 2)}" y="${r2(l.y + l.h / 2)}" font-size="${r2(Math.max(10, Math.min(l.w, l.h) * 0.15))}" text-anchor="middle" dominant-baseline="central" fill="#334155">${esc(l.text)}</text>`
        : `<text x="${r2(l.x)}" y="${r2(l.y)}" font-size="14" fill="#334155">${esc(l.text)}</text>`
    )
  parts.push("</svg>")
  return parts.join("")
}
