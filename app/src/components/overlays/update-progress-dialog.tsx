// "Updating VScout" (owner, 2026-10-17): while an update applies, a modal with a progress bar walks
// through Installing → Restarting, so the reload that follows isn't a bare flash of the screen. The
// browser doesn't report install progress, so the bar eases toward 85% while installing and fills
// when the new version takes over. Props in, UI out; the app layer feeds it the update state.
import { Dialog } from "@base-ui/react/dialog"
import { useEffect, useState } from "react"
import { Check, LoaderCircle } from "@/components/icons/icon"
import { useReducedMotion } from "@/hooks/use-reduced-motion"
import { cn } from "@/lib/utils"

export type UpdatePhase = "installing" | "restarting"

export function UpdateProgressDialog({
  phase,
  version,
}: {
  /** null = not updating */
  phase: UpdatePhase | null
  /** the version being installed, when known */
  version?: string | undefined
}) {
  const open = phase !== null
  const label =
    phase === "restarting" ? "Restarting VScout…" : "Installing the update…"

  return (
    <Dialog.Root open={open} modal disablePointerDismissal>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[1000] bg-black/55 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          aria-describedby="update-progress-status"
          className="fixed top-1/2 left-1/2 z-[1000] w-[min(20rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[22px] bg-card p-5 text-card-foreground shadow-xl transition-[opacity,scale] duration-200 outline-none data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0"
          // nothing to do here but wait; Escape does nothing
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation()
          }}
        >
          <Dialog.Title className="font-heading text-title-3">
            Updating VScout
          </Dialog.Title>
          <p className="mt-1 text-subhead text-muted-foreground">
            {version ? `Version ${version}. ` : ""}Your work is saved on this
            device.
          </p>
          {phase ? <ProgressBar phase={phase} /> : null}
          <ol className="mt-4 flex flex-col gap-2 text-subhead">
            <Step done label="Downloaded" />
            <Step
              done={phase === "restarting"}
              active={phase === "installing"}
              label="Installing"
            />
            <Step active={phase === "restarting"} label="Restarting" />
          </ol>
          <p id="update-progress-status" aria-live="polite" className="sr-only">
            {label}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Mounted only while updating, so each update starts the bar from the beginning. */
function ProgressBar({ phase }: { phase: UpdatePhase }) {
  const reduced = useReducedMotion()
  // start low, then (next frame) ease toward 85% so the bar visibly moves
  const [eased, setEased] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setEased(true))
    return () => cancelAnimationFrame(id)
  }, [])
  const pct = phase === "restarting" ? 100 : eased ? 85 : 8
  return (
    <div
      role="progressbar"
      aria-label="Update progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className="mt-4 h-2 overflow-hidden rounded-full bg-muted"
    >
      <div
        className="h-full rounded-full bg-primary"
        style={{
          width: `${pct}%`,
          transition: reduced
            ? undefined
            : phase === "restarting"
              ? "width 300ms ease-out"
              : "width 2.5s cubic-bezier(0.1, 0.7, 0.3, 1)",
        }}
      />
    </div>
  )
}

function Step({
  label,
  done = false,
  active = false,
}: {
  label: string
  done?: boolean
  active?: boolean
}) {
  return (
    <li
      className={cn(
        "flex items-center gap-2",
        !done && !active && "text-muted-foreground"
      )}
    >
      {done ? (
        <Check aria-hidden size={18} className="text-success" />
      ) : active ? (
        <LoaderCircle
          aria-hidden
          size={18}
          className="animate-spin text-primary motion-reduce:animate-none"
        />
      ) : (
        <span aria-hidden className="inline-block size-[18px]" />
      )}
      <span>
        {label}
        <span className="sr-only">
          {done ? ", done" : active ? ", in progress" : ""}
        </span>
      </span>
    </li>
  )
}
