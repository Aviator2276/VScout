// GET /events/{eventKey}/pit-map (http-api-contract §5.3): an image and each team's pit rectangle,
// in image pixels, plus the optional `layout` the app draws itself (every pit, areas, labels).
import { z } from "zod"
import { teamNumber } from "./primitives"

const box = {
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
}

export const wirePitMapLayout = z.looseObject({
  slots: z
    .array(
      z.object({
        ...box,
        address: z.string().min(1).max(32),
        teamNumber: teamNumber.nullable(),
      })
    )
    .max(400),
  areas: z.array(z.object({ ...box, label: z.string().max(80) })).max(100),
  labels: z.array(z.object({ ...box, text: z.string().max(80) })).max(100),
  walls: z.array(z.object(box)).max(400),
  arrows: z.array(z.object({ ...box, angle: z.number() })).max(100),
})
export type WirePitMapLayout = z.infer<typeof wirePitMapLayout>

export const wirePitMap = z.looseObject({
  rev: z.number().int().nonnegative(),
  imageUrl: z.url(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  pits: z
    .array(
      z.object({
        teamNumber,
        address: z.string().min(1).max(32).optional(),
        x: z.number(),
        y: z.number(),
        w: z.number().positive(),
        h: z.number().positive(),
      })
    )
    .max(200),
  // an unreadable layout falls back to the team pits rather than losing the map
  layout: wirePitMapLayout.optional().catch(undefined),
})
export type WirePitMap = z.infer<typeof wirePitMap>
