import type express from 'express'
import { supabase } from '../lib/supabase'
import { authenticateSupabase } from '../middleware/auth'
import { AUTO_HIDE_REPORTERS, isUuid, openReporterCount, parseReport } from '../lib/moderationRules'
import { hideAura, isAdmin, unhideAura } from '../lib/moderation'

type ServerError = (res: express.Response, err: unknown) => express.Response

/** Report, block and moderation endpoints. */
export function registerModerationRoutes(app: express.Express, serverError: ServerError) {
  // ── Reports ────────────────────────────────────────────────────────────────
  app.post('/api/reports', authenticateSupabase, async (req: any, res) => {
    try {
      const me = req.user.id as string
      const input = parseReport(req.body, me)
      if (!input.ok) return res.status(400).json({ error: input.error })

      let reportedUserId = input.userId
      if (input.auraId) {
        const { data: aura, error } = await supabase.from('auras').select('id, user_id').eq('id', input.auraId).maybeSingle()
        if (error) return serverError(res, error)
        if (!aura) return res.status(404).json({ error: 'Post not found' })
        if (aura.user_id === me) return res.status(400).json({ error: "You can't report your own post" })
        reportedUserId = aura.user_id
      }

      const { error: insertError } = await supabase.from('reports').insert({
        reporter_id: me,
        aura_id: input.auraId,
        reported_user_id: reportedUserId,
        reason: input.reason,
        details: input.details,
      })
      // 23505: this person already reported it. 23503: the user doesn't exist.
      if (insertError && insertError.code === '23503') return res.status(404).json({ error: 'User not found' })
      if (insertError && insertError.code !== '23505') return serverError(res, insertError)

      // Enough different people reported this post: hide it until it's reviewed.
      if (input.auraId) {
        const { data: rows, error } = await supabase.from('reports').select('reporter_id, status').eq('aura_id', input.auraId)
        if (error) return serverError(res, error)
        if (openReporterCount(rows ?? []) >= AUTO_HIDE_REPORTERS) {
          const { data: aura } = await supabase.from('auras').select('hidden_at').eq('id', input.auraId).maybeSingle()
          if (aura && !aura.hidden_at) await hideAura(input.auraId, `auto: ${AUTO_HIDE_REPORTERS} reports`)
        }
      }
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  // ── Blocks ─────────────────────────────────────────────────────────────────
  app.get('/api/blocks', authenticateSupabase, async (req: any, res) => {
    try {
      const { data, error } = await supabase
        .from('blocks')
        .select('blocked_id, created_at')
        .eq('blocker_id', req.user.id)
        .order('created_at', { ascending: false })
      if (error) return serverError(res, error)
      const ids = (data ?? []).map((r: any) => r.blocked_id)
      const { data: profiles } = ids.length
        ? await supabase.from('profiles').select('user_id, name, avatar_url').in('user_id', ids)
        : { data: [] as any[] }
      const byId = new Map((profiles ?? []).map((p: any) => [p.user_id, p]))
      return res.json({
        ok: true,
        users: (data ?? []).map((r: any) => ({
          user_id: r.blocked_id,
          name: byId.get(r.blocked_id)?.name ?? null,
          avatar_url: byId.get(r.blocked_id)?.avatar_url ?? null,
          blocked_at: r.created_at,
        })),
      })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  app.post('/api/blocks', authenticateSupabase, async (req: any, res) => {
    try {
      const me = req.user.id as string
      const target = req.body?.user_id
      if (!isUuid(target)) return res.status(400).json({ error: 'user_id required' })
      if (target === me) return res.status(400).json({ error: "You can't block yourself" })

      const { error } = await supabase.from('blocks').insert({ blocker_id: me, blocked_id: target })
      if (error && error.code === '23503') return res.status(404).json({ error: 'User not found' })
      if (error && error.code !== '23505') return serverError(res, error)

      // Blocking also removes follows both ways and their notifications to you.
      await supabase.from('follows').delete().eq('follower_id', me).eq('following_id', target)
      await supabase.from('follows').delete().eq('follower_id', target).eq('following_id', me)
      await supabase.from('notifications').delete().eq('recipient_id', me).eq('actor_id', target)
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  app.delete('/api/blocks/:user_id', authenticateSupabase, async (req: any, res) => {
    try {
      if (!isUuid(req.params.user_id)) return res.status(400).json({ error: 'Invalid user' })
      const { error } = await supabase.from('blocks').delete().eq('blocker_id', req.user.id).eq('blocked_id', req.params.user_id)
      if (error) return serverError(res, error)
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  // ── Moderation (admins only; everyone else gets 404) ────────────────────────
  const requireAdmin = async (req: any, res: express.Response, next: express.NextFunction) => {
    try {
      if (await isAdmin(req.user?.id ?? null)) return next()
      return res.status(404).json({ error: 'Not found' })
    } catch (err) {
      return serverError(res, err)
    }
  }

  app.get('/api/admin/reports', authenticateSupabase, requireAdmin, async (req: any, res) => {
    try {
      const status = ['open', 'dismissed', 'actioned'].includes(req.query.status) ? req.query.status : 'open'
      const { data: reports, error } = await supabase
        .from('reports')
        .select('id, reporter_id, aura_id, reported_user_id, reason, details, status, created_at')
        .eq('status', status)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) return serverError(res, error)

      const auraIds = [...new Set((reports ?? []).map((r: any) => r.aura_id).filter(Boolean))]
      const userIds = [...new Set((reports ?? []).flatMap((r: any) => [r.reporter_id, r.reported_user_id]).filter(Boolean))]
      const [aurasRes, profilesRes] = await Promise.all([
        auraIds.length
          ? supabase.from('auras').select('id, user_id, title, image_urls, hidden_at, hidden_reason').in('id', auraIds)
          : Promise.resolve({ data: [] as any[] }),
        userIds.length
          ? supabase.from('profiles').select('user_id, name, avatar_url').in('user_id', userIds)
          : Promise.resolve({ data: [] as any[] }),
      ])
      return res.json({ ok: true, reports: reports ?? [], auras: aurasRes.data ?? [], users: profilesRes.data ?? [] })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  /** Hide a post and close its open reports as actioned */
  app.post('/api/admin/auras/:id/hide', authenticateSupabase, requireAdmin, async (req: any, res) => {
    try {
      if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid post' })
      await hideAura(req.params.id, 'moderator')
      await supabase.from('reports').update({ status: 'actioned', resolved_at: new Date().toISOString() })
        .eq('aura_id', req.params.id).eq('status', 'open')
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  /** Restore a post and dismiss its open reports */
  app.post('/api/admin/auras/:id/restore', authenticateSupabase, requireAdmin, async (req: any, res) => {
    try {
      if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid post' })
      await unhideAura(req.params.id)
      await supabase.from('reports').update({ status: 'dismissed', resolved_at: new Date().toISOString() })
        .eq('aura_id', req.params.id).eq('status', 'open')
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })

  /** Close one report without hiding anything */
  app.post('/api/admin/reports/:id/dismiss', authenticateSupabase, requireAdmin, async (req: any, res) => {
    try {
      if (!isUuid(req.params.id)) return res.status(400).json({ error: 'Invalid report' })
      const { error } = await supabase.from('reports').update({ status: 'dismissed', resolved_at: new Date().toISOString() })
        .eq('id', req.params.id)
      if (error) return serverError(res, error)
      return res.json({ ok: true })
    } catch (err: any) {
      return serverError(res, err)
    }
  })
}
