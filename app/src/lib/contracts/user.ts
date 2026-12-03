// User directory entry and the signed-in user (http-api-contract §2).
import { z } from "zod"
import { recordId, role, teamNumber, wireServerMeta } from "./primitives"

export const authUser = z.looseObject({
  id: recordId,
  username: z.string().nullable(), // null for guests
  displayName: z.string().min(1),
  role,
  teamNumber: teamNumber.nullable().optional(),
  /** older servers: a label such as "Mentor"; tags replace it (features/tags.md) */
  title: z.string().nullable().optional().catch(null),
  /** tag ids (teamSettings.tags) */
  tags: z.array(z.string()).optional().catch(undefined),
})
export type WireAuthUser = z.infer<typeof authUser>

/** `user` entity in the change log (directory; guests aren't listed). */
export const wireUser = z.looseObject({
  ...wireServerMeta,
  username: z.string(),
  displayName: z.string().min(1),
  role,
  active: z.boolean().default(true),
  teamNumber: teamNumber.nullable().optional(),
  /** older servers (features/tags.md TG-8) */
  title: z.string().nullable().optional().catch(null),
  /** tag ids (teamSettings.tags) */
  tags: z.array(z.string()).optional().catch(undefined),
})
export type WireUser = z.infer<typeof wireUser>
