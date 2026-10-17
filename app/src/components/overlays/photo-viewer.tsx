// Full-screen photo viewer (robot photos): swipe or use the arrows between photos, double-tap or the
// zoom button to look closer (then drag around), a counter and a thumbnail strip. A Base UI Dialog:
// focus trap, Escape, portal. The open index is the caller's (a URL search param), so Back closes it.
import { Dialog } from "@base-ui/react/dialog"
import { useEffect, useRef, useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  X,
  ZoomIn,
  ZoomOut,
} from "@/components/icons/icon"
import { cn } from "@/lib/utils"

export interface ViewerPhoto {
  id: string
  url: string
  thumbUrl?: string | null | undefined
  alt: string
}

const ZOOM = 2.5

export function PhotoViewer({
  photos,
  index,
  onIndexChange,
  title,
}: {
  photos: ReadonlyArray<ViewerPhoto>
  /** the open photo; null = closed */
  index: number | null
  onIndexChange: (index: number | null) => void
  /** the dialog's name ("Team 254 robot photos") */
  title: string
}) {
  const open = index !== null && photos.length > 0
  const current = open ? Math.min(Math.max(index, 0), photos.length - 1) : 0
  const track = useRef<HTMLDivElement>(null)
  const [zoomed, setZoomed] = useState(false)

  // keep the swipe track on the current photo (open, arrows, thumbnails, Back/forward)
  useEffect(() => {
    const el = track.current
    if (!open || !el) return
    const left = current * el.clientWidth
    if (Math.abs(el.scrollLeft - left) > 1) el.scrollLeft = left
  }, [open, current])

  const go = (i: number) => {
    if (i < 0 || i >= photos.length) return
    setZoomed(false)
    onIndexChange(i)
  }

  // a swipe settles on a photo: report it (the URL follows)
  const onScroll = () => {
    const el = track.current
    if (!el || !el.clientWidth) return
    const i = Math.round(el.scrollLeft / el.clientWidth)
    if (i !== current && Math.abs(el.scrollLeft - i * el.clientWidth) < 2) {
      setZoomed(false)
      onIndexChange(i)
    }
  }

  // arrow keys on the window: an arrow that just became disabled drops focus out of the dialog
  const count = photos.length
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const next =
        e.key === "ArrowLeft"
          ? current - 1
          : e.key === "ArrowRight"
            ? current + 1
            : null
      if (next === null) return
      e.preventDefault()
      if (next < 0 || next >= count) return
      setZoomed(false)
      onIndexChange(next)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, current, count, onIndexChange])

  const many = photos.length > 1

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setZoomed(false)
          onIndexChange(null)
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/95 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          aria-label={title}
          className="fixed inset-0 z-50 flex flex-col bg-black text-white transition-opacity duration-200 outline-none data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <header className="flex items-center justify-between gap-2 px-2 pt-[max(env(safe-area-inset-top),0.5rem)]">
            <Dialog.Close
              aria-label="Close"
              className="inline-flex size-11 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
            >
              <X aria-hidden size={22} />
            </Dialog.Close>
            <p aria-live="polite" className="text-subhead tabular-nums">
              {many ? `${current + 1} of ${photos.length}` : ""}
            </p>
            <button
              type="button"
              aria-label={zoomed ? "Zoom Out" : "Zoom In"}
              aria-pressed={zoomed}
              onClick={() => setZoomed((z) => !z)}
              className="inline-flex size-11 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
            >
              {zoomed ? (
                <ZoomOut aria-hidden size={22} />
              ) : (
                <ZoomIn aria-hidden size={22} />
              )}
            </button>
          </header>

          <div className="relative min-h-0 flex-1">
            <div
              ref={track}
              onScroll={onScroll}
              className={cn(
                "flex size-full snap-x snap-mandatory [scrollbar-width:none] overscroll-contain [&::-webkit-scrollbar]:hidden",
                // zoomed: the photo pans, the track holds still
                zoomed ? "overflow-hidden" : "overflow-x-auto"
              )}
            >
              {photos.map((p, i) => (
                <Slide
                  key={p.id}
                  photo={p}
                  zoomed={zoomed && i === current}
                  onToggleZoom={() => setZoomed((z) => !z)}
                  label={
                    many ? `${p.alt}, ${i + 1} of ${photos.length}` : p.alt
                  }
                  hidden={i !== current}
                />
              ))}
            </div>
            {many && !zoomed ? (
              <>
                <StepButton
                  side="start"
                  label="Previous Photo"
                  disabled={current === 0}
                  onPress={() => go(current - 1)}
                />
                <StepButton
                  side="end"
                  label="Next Photo"
                  disabled={current === photos.length - 1}
                  onPress={() => go(current + 1)}
                />
              </>
            ) : null}
          </div>

          {many ? (
            <ul
              aria-label="All photos"
              className="flex justify-center gap-2 overflow-x-auto px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]"
            >
              {photos.map((p, i) => (
                <li key={p.id} className="shrink-0">
                  <button
                    type="button"
                    aria-label={`Photo ${i + 1}`}
                    aria-current={i === current ? "true" : undefined}
                    onClick={() => go(i)}
                    className={cn(
                      "block size-12 overflow-hidden rounded-lg ring-2 transition-opacity",
                      i === current
                        ? "opacity-100 ring-white"
                        : "opacity-50 ring-transparent"
                    )}
                  >
                    <img
                      src={p.thumbUrl ?? p.url}
                      alt=""
                      className="size-full object-cover"
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="pb-[max(env(safe-area-inset-bottom),0.75rem)]" />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Slide({
  photo,
  zoomed,
  onToggleZoom,
  label,
  hidden,
}: {
  photo: ViewerPhoto
  zoomed: boolean
  onToggleZoom: () => void
  label: string
  hidden: boolean
}) {
  const pane = useRef<HTMLDivElement>(null)
  const lastTap = useRef(0)
  // zooming in centers the photo; the user drags (scrolls) from there
  useEffect(() => {
    const el = pane.current
    if (!zoomed || !el) return
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
  }, [zoomed])
  return (
    <div
      ref={pane}
      aria-hidden={hidden || undefined}
      className={cn(
        "size-full shrink-0 snap-center",
        zoomed
          ? "overflow-auto"
          : "flex items-center justify-center overflow-hidden"
      )}
      onPointerUp={(e) => {
        // double tap (or double click) toggles zoom
        if (e.pointerType === "mouse") return
        const now = performance.now()
        if (now - lastTap.current < 300) {
          lastTap.current = 0
          onToggleZoom()
        } else lastTap.current = now
      }}
      onDoubleClick={onToggleZoom}
    >
      <img
        src={photo.url}
        alt={label}
        draggable={false}
        style={{
          // the thumbnail shows while the full photo loads
          ...(photo.thumbUrl
            ? {
                backgroundImage: `url("${photo.thumbUrl}")`,
                backgroundSize: "cover",
              }
            : {}),
          // zoomed: wider than the screen, so it pans in both directions
          ...(zoomed ? { width: `${ZOOM * 100}%` } : {}),
        }}
        className={cn(
          "select-none",
          zoomed ? "h-auto max-w-none" : "max-h-full max-w-full object-contain"
        )}
      />
    </div>
  )
}

function StepButton({
  side,
  label,
  disabled,
  onPress,
}: {
  side: "start" | "end"
  label: string
  disabled: boolean
  onPress: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
      className={cn(
        "absolute top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-opacity active:bg-black/60 disabled:opacity-0",
        side === "start" ? "start-2" : "end-2"
      )}
    >
      {side === "start" ? (
        <ChevronLeft aria-hidden size={24} />
      ) : (
        <ChevronRight aria-hidden size={24} />
      )}
    </button>
  )
}
