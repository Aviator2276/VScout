// Sharing between teams (.plan/features/sharing.md): offer, accept, change and end shares, and hide
// another team's data. Team admins and people with a Manage Sharing tag (SH-1). Only a multi-team
// registry provides sharing; elsewhere these answer 404.
import type { FastifyInstance, FastifyRequest } from "fastify"
import { z } from "zod"
import type { Ctx } from "../app.js"
import type { Principal } from "../auth/guard.js"
import { eventKey as eventKeySchema } from "../domain/contracts.js"
import { isEntityName } from "../domain/entities.js"
import type { Rec } from "../domain/entities.js"
import { iso } from "../lib/clock.js"
import { problem, zodErrors } from "../lib/problem.js"
import { shareKinds } from "../platform/sharing.js"
import type { SharingPort } from "../platform/sharing.js"

const teamNumber = z.number().int().min(0).max(99999)

export async function sharingRoutes(api: FastifyInstance, ctx: Ctx) {
  const { s } = ctx

  const manager = async (req: FastifyRequest): Promise<{ p: Principal; sharing: SharingPort }> => {
    if (!s.sharing) throw problem(404, "not_found", { detail: "This server doesn't share between teams" })
    const p = await ctx.auth(req)
    if (p.role === "guest" || !s.users.can(p.id, "manageSharing")) throw problem(403, "permission_required")
    return { p, sharing: s.sharing }
  }
  const parse = <T extends z.ZodType>(schema: T, body: unknown): z.infer<T> => {
    const r = schema.safeParse(body ?? {})
    if (!r.success) throw problem(422, "validation_failed", { errors: zodErrors(r.error.issues) })
    return r.data
  }
  const hiddenTeams = (): number[] => {
    const v = s.store.live("teamSettings", "team")?.sharingHiddenTeams
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : []
  }

  api.get<{ Querystring: { eventKey?: string } }>("/sharing", async (req) => {
    const { sharing } = await manager(req)
    const ek = parse(eventKeySchema, req.query.eventKey)
    return { team: sharing.team, teams: await sharing.teams(ek), shares: sharing.list(ek), hiddenTeams: hiddenTeams() }
  })

  api.post("/sharing", async (req, reply) => {
    const { p, sharing } = await manager(req)
    return ctx.idem(req, reply, p, async () => {
      const body = parse(z.object({ eventKey: eventKeySchema, toTeam: teamNumber, kinds: shareKinds }), req.body)
      return { status: 201, body: await sharing.offer(body.eventKey, body.toTeam, body.kinds) }
    })
  })

  api.patch<{ Params: { id: string } }>("/sharing/:id", async (req, reply) => {
    const { p, sharing } = await manager(req)
    return ctx.idem(req, reply, p, async () => {
      const body = parse(z.object({ kinds: shareKinds }), req.body)
      return { status: 200, body: await sharing.setKinds(req.params.id, body.kinds) }
    })
  })

  for (const action of ["accept", "decline", "end"] as const)
    api.post<{ Params: { id: string } }>(`/sharing/:id/${action}`, async (req, reply) => {
      const { p, sharing } = await manager(req)
      return ctx.idem(req, reply, p, async () => ({ status: 200, body: await sharing[action](req.params.id) }))
    })

  /** Hide or show one team's shared data for everyone on this team (SH-7). */
  api.put("/sharing/hidden-teams", async (req, reply) => {
    const { p } = await manager(req)
    return ctx.idem(req, reply, p, () => {
      const body = parse(z.object({ team: teamNumber, hidden: z.boolean() }), req.body)
      const next = new Set(hiddenTeams())
      if (body.hidden) next.add(body.team)
      else next.delete(body.team)
      const rec = s.store.tx(() => {
        const current = s.store.live("teamSettings", "team") as Rec
        const updated: Rec = { ...current, sharingHiddenTeams: [...next].sort((a, b) => a - b), rev: current.rev + 1, updatedAt: iso(s.store.now()) }
        s.store.put("teamSettings", updated, { actorId: p.id })
        return updated
      })
      return { status: 200, body: rec }
    })
  })

  /** Hide or show one shared entry for everyone on this team (SH-7). */
  api.put("/sharing/hidden-entries", async (req, reply) => {
    const { p } = await manager(req)
    return ctx.idem(req, reply, p, () => {
      const body = parse(z.object({ entity: z.string(), id: z.string().min(1).max(64), hidden: z.boolean() }), req.body)
      if (!isEntityName(body.entity)) throw problem(404, "not_found")
      const entity = body.entity
      const rec = s.store.tx(() => {
        const current = s.store.live(entity, body.id)
        if (!current || current.sourceTeam === undefined) throw problem(404, "not_found")
        const { sharedHidden: _h, ...rest } = current
        const updated: Rec = { ...rest, ...(body.hidden ? { sharedHidden: true } : {}), id: current.id, rev: current.rev + 1, updatedAt: iso(s.store.now()) }
        s.store.put(entity, updated, { actorId: p.id, source: "system" })
        return updated
      })
      return { status: 200, body: rec }
    })
  })
}
