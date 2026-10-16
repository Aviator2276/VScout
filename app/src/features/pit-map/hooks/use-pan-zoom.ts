// Zoom and pan for the pit map (features/pit-map.md "Interaction"): one pointer drags, two pinch,
// the wheel zooms at the cursor, a double tap zooms in at that point, and the keyboard pans (arrows)
// and zooms (+ / −). Moves listen on window, not pointer capture, so a tap still reaches the pit
// under it; `consumeDrag()` tells a click whether it ended a drag.
import { useCallback, useEffect, useRef, useState } from "react"
import { useReducedMotion } from "@/hooks/use-reduced-motion"
import { zoomAround } from "../utils/pit-map-model"
import type { ViewTransform } from "../utils/pit-map-model"

const DRAG_SLOP = 6
const DOUBLE_TAP_MS = 300
const ANIMATION_MS = 250

interface Point {
  x: number
  y: number
}

export interface PanZoom {
  /** the viewport element's ref callback */
  attach: (el: HTMLElement | null) => void
  t: ViewTransform
  /** the viewport's size; 0×0 until measured */
  size: { w: number; h: number }
  set: (t: ViewTransform, animate?: boolean) => void
  /** zoom by `factor` around the viewport center */
  zoomBy: (factor: number) => void
  /** true once if the last pointer gesture moved: skip the click it produces */
  consumeDrag: () => boolean
}

export function usePanZoom(
  /** zoom limits for a viewport size (relative to the fitted map) */
  limitsFor: (size: { w: number; h: number }) => { min: number; max: number }
): PanZoom {
  const reduced = useReducedMotion()
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [t, setT] = useState<ViewTransform>({ k: 1, x: 0, y: 0 })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const tRef = useRef(t)
  const limitsRef = useRef(limitsFor({ w: 0, h: 0 }))
  useEffect(() => {
    tRef.current = t
  }, [t])
  useEffect(() => {
    limitsRef.current = limitsFor(size)
  }, [limitsFor, size])
  const dragged = useRef(false)
  const frame = useRef(0)

  // programmatic moves tween in script (a CSS transition on an SVG group clips in Safari)
  const set = useCallback(
    (next: ViewTransform, animate = false) => {
      cancelAnimationFrame(frame.current)
      if (!animate || reduced) {
        setT(next)
        return
      }
      const from = tRef.current
      const start = performance.now()
      const step = (now: number) => {
        const p = Math.min(1, (now - start) / ANIMATION_MS)
        const e = 1 - (1 - p) ** 3
        // scale eases geometrically so zooming feels even
        const k = from.k * (next.k / from.k) ** e
        setT({
          k,
          x: from.x + (next.x - from.x) * e,
          y: from.y + (next.y - from.y) * e,
        })
        if (p < 1) frame.current = requestAnimationFrame(step)
      }
      frame.current = requestAnimationFrame(step)
    },
    [reduced]
  )
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const zoomBy = useCallback(
    (factor: number) =>
      set(
        zoomAround(
          tRef.current,
          factor,
          { x: size.w / 2, y: size.h / 2 },
          limitsRef.current
        ),
        true
      ),
    [set, size.w, size.h]
  )

  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      if (entry)
        setSize({ w: entry.contentRect.width, h: entry.contentRect.height })
    })
    ro.observe(el)

    const local = (e: { clientX: number; clientY: number }): Point => {
      const r = el.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    const pointers = new Map<number, Point>()
    let start: {
      t: ViewTransform
      points: Point[]
    } | null = null
    let lastTap: { at: number; p: Point } | null = null
    let travel = 0

    const begin = () => {
      start = { t: tRef.current, points: [...pointers.values()] }
    }
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return
      cancelAnimationFrame(frame.current)
      if (pointers.size === 0) {
        dragged.current = false
        travel = 0
        window.addEventListener("pointermove", onMove)
        window.addEventListener("pointerup", onUp)
        window.addEventListener("pointercancel", onUp)
      }
      pointers.set(e.pointerId, local(e))
      begin()
    }
    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId) || !start) return
      pointers.set(e.pointerId, local(e))
      const now = [...pointers.values()]
      const [a0, b0] = start.points
      const [a1, b1] = now
      if (!a0 || !a1) return
      if (b0 && b1) {
        // pinch: keep the map point under the start midpoint under the current midpoint
        const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y) || 1
        const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y)
        const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 }
        const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 }
        const z = zoomAround(start.t, d1 / d0, m0, limitsRef.current)
        dragged.current = true
        setT({ k: z.k, x: z.x + m1.x - m0.x, y: z.y + m1.y - m0.y })
        return
      }
      const dx = a1.x - a0.x
      const dy = a1.y - a0.y
      travel = Math.max(travel, Math.hypot(dx, dy))
      if (travel > DRAG_SLOP) dragged.current = true
      if (dragged.current)
        setT({ k: start.t.k, x: start.t.x + dx, y: start.t.y + dy })
    }
    const onUp = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return
      const p = local(e)
      pointers.delete(e.pointerId)
      if (pointers.size) {
        begin()
        return
      }
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      start = null
      if (dragged.current || e.type === "pointercancel") return
      const now = performance.now()
      if (
        lastTap &&
        now - lastTap.at < DOUBLE_TAP_MS &&
        Math.hypot(p.x - lastTap.p.x, p.y - lastTap.p.y) < 30
      ) {
        lastTap = null
        set(zoomAround(tRef.current, 2, p, limitsRef.current), true)
      } else lastTap = { at: now, p }
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      cancelAnimationFrame(frame.current)
      // trackpad pinch arrives as ctrl+wheel with small deltas
      const speed = e.ctrlKey ? 0.01 : 0.002
      const unit = e.deltaMode === 1 ? 16 : 1
      setT(
        zoomAround(
          tRef.current,
          Math.exp(-e.deltaY * unit * speed),
          local(e),
          limitsRef.current
        )
      )
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.target !== el) return
      const step = 60
      const move: Record<string, Point> = {
        ArrowLeft: { x: step, y: 0 },
        ArrowRight: { x: -step, y: 0 },
        ArrowUp: { x: 0, y: step },
        ArrowDown: { x: 0, y: -step },
      }
      const m = move[e.key]
      const cur = tRef.current
      if (m) set({ ...cur, x: cur.x + m.x, y: cur.y + m.y }, true)
      else if (e.key === "+" || e.key === "=")
        set(zoomAround(cur, 1.5, center(el), limitsRef.current), true)
      else if (e.key === "-" || e.key === "_")
        set(zoomAround(cur, 1 / 1.5, center(el), limitsRef.current), true)
      else return
      e.preventDefault()
    }

    el.addEventListener("pointerdown", onDown)
    el.addEventListener("wheel", onWheel, { passive: false })
    el.addEventListener("keydown", onKey)
    return () => {
      ro.disconnect()
      el.removeEventListener("pointerdown", onDown)
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("keydown", onKey)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
    }
  }, [el, set])

  const consumeDrag = useCallback(() => {
    const was = dragged.current
    dragged.current = false
    return was
  }, [])

  return { attach: setEl, t, size, set, zoomBy, consumeDrag }
}

function center(el: HTMLElement): Point {
  return { x: el.clientWidth / 2, y: el.clientHeight / 2 }
}
