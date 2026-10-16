// The pit map's non-success states (features/pit-map.md "States"), shared by the widget and page.
import { DataView } from "@/components/data-view/data-view"
import type { PitMapState } from "../api/get-pit-map"

export function PitMapStates({
  state,
  size,
}: {
  state: Exclude<PitMapState, { status: "success" }>
  size: "inline" | "page"
}) {
  return (
    <DataView
      state={
        state.status === "missing"
          ? { status: "missing", reason: "not-found" }
          : state.status === "error"
            ? {
                status: "error",
                error: {
                  code: "unknown",
                  message: "Couldn’t load the pit map.",
                },
                retry: state.retry,
              }
            : { status: "loading" }
      }
      size={size}
    >
      <DataView.Loading label="Loading pit map…" />
      <DataView.Missing
        not-found={{ title: "Pit map isn’t published for this event yet" }}
      />
      <DataView.Error title="Couldn’t load the pit map." />
    </DataView>
  )
}
