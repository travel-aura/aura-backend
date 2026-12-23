/**
 * Report, block and hidden-post rules. Pure functions (no database), so they can be tested with plain Node.
 */

export const REPORT_REASONS = ['spam', 'nudity', 'harassment', 'violence', 'privacy', 'copyright', 'other'] as const
export type ReportReason = (typeof REPORT_REASONS)[number]

/** A post is hidden for review once this many different people have reported it */
export const AUTO_HIDE_REPORTERS = 3
export const MAX_REPORT_DETAILS = 500

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

export interface Visibility {
  viewerId: string | null
  /** Posts hidden by moderation */
  hidden: Set<string>
  /** Users the viewer blocked, and users who blocked the viewer */
  blocked: Set<string>
  isAdmin?: boolean
}

export const emptyVisibility = (viewerId: string | null = null): Visibility => ({
  viewerId,
  hidden: new Set(),
  blocked: new Set(),
  isAdmin: false,
})

/** Blocks work both ways: neither person sees the other. */
export function blockedFromRows(viewerId: string, rows: { blocker_id: string; blocked_id: string }[]): Set<string> {
  const out = new Set<string>()
  for (const r of rows) {
    if (r.blocker_id === viewerId) out.add(r.blocked_id)
    else if (r.blocked_id === viewerId) out.add(r.blocker_id)
  }
  return out
}

export function isBlocked(v: Visibility, userId: string | null | undefined): boolean {
  return !!userId && v.blocked.has(userId)
}

/** Hidden posts stay visible to their owner (with a notice) and to admins reviewing them. */
export function canSeePost(v: Visibility, post: { id?: string | null; user_id?: string | null }): boolean {
  if (isBlocked(v, post.user_id)) return false
  if (post.id && v.hidden.has(post.id)) {
    return !!v.isAdmin || (!!v.viewerId && post.user_id === v.viewerId)
  }
  return true
}

export function visiblePosts<T extends { id?: string | null; user_id?: string | null }>(v: Visibility, rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter((r) => canSeePost(v, r))
}

/** User lists (search, followers): rows carry the user's id as `id` or `user_id`. */
export function visibleUsers<T extends { id?: string | null; user_id?: string | null }>(v: Visibility, rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter((r) => !isBlocked(v, r.user_id ?? r.id))
}

export function visibleNotifications<T extends { actor_id?: string | null; aura_id?: string | null }>(v: Visibility, rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter((r) => !isBlocked(v, r.actor_id))
}

/**
 * Spots in the feed show one cover post. Drop a spot when its cover is missing, hidden,
 * or by someone the viewer can't see. `coverAuthors` maps cover post id → author id.
 */
export function visiblePlaces<T extends { cover_post_id?: string | null; cover_image_url?: string | null }>(
  v: Visibility,
  rows: T[] | null | undefined,
  coverAuthors: Map<string, string>
): T[] {
  return (rows ?? []).filter((r) => {
    if (!r.cover_post_id || !r.cover_image_url) return false
    if (v.hidden.has(r.cover_post_id)) return false
    return !isBlocked(v, coverAuthors.get(r.cover_post_id))
  })
}

/** Never send other people's email addresses to the app. */
export function withoutEmail<T extends object>(row: T): T {
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) }
  delete copy.email
  delete copy.user_email
  return copy as T
}
export const withoutEmails = <T extends object>(rows: T[] | null | undefined): T[] => (rows ?? []).map(withoutEmail)

export type ReportInput =
  | { ok: true; auraId: string | null; userId: string | null; reason: ReportReason; details: string | null }
  | { ok: false; error: string }

/** A report is about exactly one post or one user. */
export function parseReport(body: unknown, reporterId: string): ReportInput {
  const b = (body ?? {}) as Record<string, unknown>
  const auraId = b.aura_id == null || b.aura_id === '' ? null : b.aura_id
  const userId = b.user_id == null || b.user_id === '' ? null : b.user_id
  if ((auraId === null) === (userId === null)) return { ok: false, error: 'Report a post or a user' }
  if (auraId !== null && !isUuid(auraId)) return { ok: false, error: 'Invalid post' }
  if (userId !== null && !isUuid(userId)) return { ok: false, error: 'Invalid user' }
  if (userId === reporterId) return { ok: false, error: "You can't report yourself" }
  if (!REPORT_REASONS.includes(b.reason as ReportReason)) return { ok: false, error: 'Choose a reason' }
  let details: string | null = null
  if (b.details != null) {
    if (typeof b.details !== 'string') return { ok: false, error: 'Invalid details' }
    const trimmed = b.details.trim()
    if (trimmed.length > MAX_REPORT_DETAILS) return { ok: false, error: `Details can be at most ${MAX_REPORT_DETAILS} characters` }
    details = trimmed || null
  }
  return { ok: true, auraId: auraId as string | null, userId: userId as string | null, reason: b.reason as ReportReason, details }
}

/** Distinct people with an open report on a post */
export function openReporterCount(rows: { reporter_id: string; status: string }[]): number {
  return new Set(rows.filter((r) => r.status === 'open').map((r) => r.reporter_id)).size
}
