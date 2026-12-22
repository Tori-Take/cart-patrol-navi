'use server'

// ☆（ブックマーク・人ごと）を付ける・外す v3.0.0

import { getAdminSupabase, requireActor } from '@/sdk'
import { revalidatePath } from 'next/cache'

const TABLE_OF: Record<string, string> = {
  workflow:  'patrol_workflow_templates',
  sheet:     'patrol_check_sheets',
  checklist: 'patrol_checklist_templates',
}

export async function toggleStarAction(
  slug: string,
  targetType: 'workflow' | 'sheet' | 'checklist',
  targetId: string,
): Promise<{ error?: string; starred?: boolean }> {
  const guard = await requireActor(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard
  const table = TABLE_OF[targetType]
  if (!table) return { error: '対象が正しくありません' }
  const db = getAdminSupabase()

  // 同じ会社のものだけ☆を付けられる
  const { data: target } = await db.from(table).select('organization_id').eq('id', targetId).maybeSingle()
  if (!target || (target as { organization_id: string }).organization_id !== actor.organizationId) {
    return { error: '見つかりません' }
  }

  const { data: existing } = await db
    .from('patrol_bookmarks')
    .select('id')
    .eq('user_id', actor.id)
    .eq('target_type', targetType)
    .eq('target_id', targetId)
    .maybeSingle()

  if (existing) {
    const { error } = await db.from('patrol_bookmarks').delete().eq('id', (existing as { id: string }).id)
    if (error) return { error: error.message }
  } else {
    const { error } = await db.from('patrol_bookmarks').insert({
      organization_id: actor.organizationId,
      user_id:         actor.id,
      target_type:     targetType,
      target_id:       targetId,
    })
    if (error) return { error: error.message }
  }
  revalidatePath(`/org/${slug}/apps/patrol-navi`, 'layout')
  return { starred: !existing }
}
