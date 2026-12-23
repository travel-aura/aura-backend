import { supabase } from './supabase'
import { blockedFromRows, emptyVisibility, type Visibility } from './moderationRules'

// Hidden posts are few and change rarely: cache them briefly per server instance.
const HIDDEN_TTL_MS = 30_000
let hiddenCache: { ids: Set<string>; at: number } | null = null

export async function getHiddenAuraIds(): Promise<Set<string>> {
  if (hiddenCache && Date.now() - hiddenCache.at < HIDDEN_TTL_MS) return hiddenCache.ids
  const { data, error } = await supabase.from('auras').select('id').not('hidden_at', 'is', null)
  if (error) throw error
  hiddenCache = { ids: new Set((data ?? []).map((r: { id: string }) => r.id)), at: Date.now() }
  return hiddenCache.ids
}

export function invalidateHiddenCache() {
  hiddenCache = null
}

export async function getBlockedUserIds(viewerId: string | null): Promise<Set<string>> {
  if (!viewerId) return new Set()
  const { data, error } = await supabase
    .from('blocks')
    .select('blocker_id, blocked_id')
    .or(`blocker_id.eq.${viewerId},blocked_id.eq.${viewerId}`)
  if (error) throw error
  return blockedFromRows(viewerId, data ?? [])
}

const ADMIN_TTL_MS = 60_000
let adminCache: { ids: Set<string>; at: number } | null = null

export async function isAdmin(userId: string | null): Promise<boolean> {
  if (!userId) return false
  if (!adminCache || Date.now() - adminCache.at > ADMIN_TTL_MS) {
    const { data, error } = await supabase.from('app_admins').select('user_id')
    if (error) throw error
    adminCache = { ids: new Set((data ?? []).map((r: { user_id: string }) => r.user_id)), at: Date.now() }
  }
  return adminCache.ids.has(userId)
}

/** Everything needed to decide what this viewer may see. Two small queries, one of them cached. */
export async function loadVisibility(viewerId: string | null): Promise<Visibility> {
  if (!viewerId) return { ...emptyVisibility(null), hidden: await getHiddenAuraIds() }
  const [hidden, blocked, admin] = await Promise.all([getHiddenAuraIds(), getBlockedUserIds(viewerId), isAdmin(viewerId)])
  return { viewerId, hidden, blocked, isAdmin: admin }
}

/** The signed-in user's id if the request carries a valid token; null otherwise. */
export async function optionalViewerId(req: { headers: Record<string, unknown> }): Promise<string | null> {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  const token = header.slice(7)
  if (!token) return null
  const { data } = await supabase.auth.getUser(token)
  return data?.user?.id ?? null
}

/** Author of each cover post, so spots whose cover is by a blocked user can be dropped */
export async function coverAuthors(coverIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(coverIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const { data, error } = await supabase.from('auras').select('id, user_id').in('id', ids)
  if (error) throw error
  return new Map((data ?? []).map((r: { id: string; user_id: string }) => [r.id, r.user_id]))
}

export async function hideAura(auraId: string, reason: string) {
  const { data, error } = await supabase
    .from('auras')
    .update({ hidden_at: new Date().toISOString(), hidden_reason: reason })
    .eq('id', auraId)
    .select('place_id')
    .maybeSingle()
  if (error) throw error
  invalidateHiddenCache()
  if (data?.place_id) await supabase.rpc('refresh_place_cover', { p_place_id: data.place_id })
}

export async function unhideAura(auraId: string) {
  const { data, error } = await supabase
    .from('auras')
    .update({ hidden_at: null, hidden_reason: null })
    .eq('id', auraId)
    .select('place_id')
    .maybeSingle()
  if (error) throw error
  invalidateHiddenCache()
  if (data?.place_id) await supabase.rpc('refresh_place_cover', { p_place_id: data.place_id })
}
