// ☆（ブックマーク・人ごと）を読む（サーバ専用） v3.0.0

import { getAdminSupabase } from '@/sdk'

export type StarTarget = 'workflow' | 'sheet' | 'checklist'

/** 自分が☆を付けたものの id の集まり */
export async function loadMyStars(userId: string, targetType: StarTarget): Promise<Set<string>> {
  const db = getAdminSupabase()
  const { data } = await db
    .from('patrol_bookmarks')
    .select('target_id')
    .eq('user_id', userId)
    .eq('target_type', targetType)
  return new Set(((data as Array<{ target_id: string }> | null) ?? []).map((r) => r.target_id))
}

/** ☆を先に並べる（並びはそれ以外そのまま） */
export function starsFirst<T extends { id: string }>(rows: T[], stars: Set<string>): T[] {
  return [...rows.filter((r) => stars.has(r.id)), ...rows.filter((r) => !stars.has(r.id))]
}
