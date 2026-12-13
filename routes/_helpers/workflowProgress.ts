// PatrolNavi ワークフロー進行ロジック（サーバ専用）
//
// v2.7.0:
//   - 次の stage は「現在より大きい step_order のうち最小」。番号が飛んでいても
//     （1・3 など）最後の stage まで必ず通る（以前は +1 が無いと完了扱いで、
//     最終承認を飛ばせた）
//   - 提出・再提出は全 stage を pending に戻し、最小の step_order から始める
//     （以前は step_order=1 だけを戻していたため、2 段目以降の差戻し後に止まった）

import { getAdminSupabase } from '@/sdk'

type StepType = 'review' | 'comment' | 'notify' | 'final_approve'
const REQUIRED_TYPES: StepType[] = ['review', 'comment', 'final_approve']

/** orders のうち current より大きい最小の値。無ければ null */
export function nextStageOrder(orders: number[], current: number): number | null {
  let next: number | null = null
  for (const o of orders) {
    if (o > current && (next === null || o < next)) next = o
  }
  return next
}

/** 最初の stage（最小の step_order）。段が無ければ null */
export function firstStageOrder(orders: number[]): number | null {
  if (orders.length === 0) return null
  return Math.min(...orders)
}

/**
 * stage の処理が終わったかを見て、シートを先へ進める。
 *   1. 現 stage の notify ステップを approved にする（並列で待たないため）
 *   2. final_approve が 1 つでも approved ならシート完了
 *   3. 必須 step（review / comment / final_approve）がまだ pending なら待つ
 *   4. 次の stage へ。次が無ければ完了。次が notify だけなら連鎖して進める
 */
export async function advanceWorkflow(sheetId: string, stageOrder: number): Promise<void> {
  const supabaseAdmin = getAdminSupabase()

  const { data: allStepsRaw } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id, step_order, step_type, status')
    .eq('sheet_id', sheetId)
  type SS = { id: string; step_order: number; step_type: string | null; status: string }
  const allSteps = (allStepsRaw as SS[] | null) ?? []
  const stageSteps = allSteps.filter((s) => s.step_order === stageOrder)

  const pendingNotify = stageSteps.filter((s) => s.step_type === 'notify' && s.status === 'pending')
  if (pendingNotify.length > 0) {
    await supabaseAdmin
      .from('patrol_sheet_steps')
      .update({ status: 'approved', acted_at: new Date().toISOString() })
      .in('id', pendingNotify.map((s) => s.id))
  }

  const refreshed = stageSteps.map((s) =>
    pendingNotify.some((n) => n.id === s.id) ? { ...s, status: 'approved' } : s,
  )

  const finalApproved = refreshed.some(
    (s) => s.step_type === 'final_approve' && s.status === 'approved',
  )
  if (finalApproved) {
    await supabaseAdmin
      .from('patrol_check_sheets')
      .update({ status: 'completed', current_step: stageOrder })
      .eq('id', sheetId)
    return
  }

  const stillPending = refreshed.some(
    (s) => s.status === 'pending' && REQUIRED_TYPES.includes(s.step_type as StepType),
  )
  if (stillPending) return

  const nextStage = nextStageOrder(allSteps.map((s) => s.step_order), stageOrder)
  if (nextStage === null) {
    await supabaseAdmin
      .from('patrol_check_sheets')
      .update({ status: 'completed', current_step: stageOrder })
      .eq('id', sheetId)
    return
  }

  await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ current_step: nextStage })
    .eq('id', sheetId)

  const nextSteps = allSteps.filter((s) => s.step_order === nextStage)
  const hasRequired = nextSteps.some((s) => REQUIRED_TYPES.includes(s.step_type as StepType))
  if (!hasRequired) {
    await advanceWorkflow(sheetId, nextStage)
  }
}

/**
 * 提出・再提出: 全ステップを pending に戻し、最初の stage から始める。
 * 前回の段のコメント（承認時のコメントなど）は消える前にシートのコメント欄へ写す。
 * 差戻しの理由は差戻しの時点で写してあるので、ここでは写さない。
 * 段が 1 つも無いシートは、そのまま完了にする。
 */
export async function startWorkflow(
  sheetId: string,
  organizationId: string,
): Promise<{ error?: string }> {
  const supabaseAdmin = getAdminSupabase()

  const { data: stepsRaw } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id, step_order, step_name, step_type, status, comment, assignee_id')
    .eq('sheet_id', sheetId)
  type St = {
    id: string; step_order: number; step_name: string; step_type: string | null; status: string
    comment: string | null; assignee_id: string | null
  }
  const steps = (stepsRaw as St[] | null) ?? []

  // 前回の段のコメントを履歴としてシートのコメント欄へ写す
  const toArchive = steps
    .filter((s) => s.status === 'approved' && s.comment && s.comment.trim() !== '')
    .sort((a, b) => a.step_order - b.step_order)
  if (toArchive.length > 0) {
    const ids = Array.from(new Set(toArchive.map((s) => s.assignee_id).filter((v): v is string => !!v)))
    const nameMap = new Map<string, string>()
    if (ids.length > 0) {
      const { data: profs } = await supabaseAdmin
        .from('profiles')
        .select('id, display_name')
        .eq('organization_id', organizationId)
        .in('id', ids)
      for (const p of (profs as Array<{ id: string; display_name: string | null }> | null) ?? []) {
        nameMap.set(p.id, p.display_name ?? '')
      }
    }
    await supabaseAdmin.from('patrol_sheet_comments').insert(
      toArchive.map((s) => ({
        organization_id:      organizationId,
        sheet_id:             sheetId,
        author_user_id:       s.assignee_id,
        author_name_snapshot: (s.assignee_id && nameMap.get(s.assignee_id)) || s.step_name,
        body:                 `【前回の${s.step_name}のコメント】${s.comment}`,
        mentioned_user_ids:   [],
        mentioned_user_names: [],
        requires_response:    false,
      })),
    )
  }

  if (steps.length > 0) {
    const { error: resetErr } = await supabaseAdmin
      .from('patrol_sheet_steps')
      .update({ status: 'pending', comment: null, acted_at: null })
      .eq('sheet_id', sheetId)
    if (resetErr) return { error: resetErr.message }
  }

  const first = firstStageOrder(steps.map((s) => s.step_order))
  if (first === null) {
    const { error } = await supabaseAdmin
      .from('patrol_check_sheets')
      .update({ status: 'completed', current_step: 0 })
      .eq('id', sheetId)
    return error ? { error: error.message } : {}
  }

  const { error: updateError } = await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ status: 'in_progress', current_step: first })
    .eq('id', sheetId)
  if (updateError) return { error: updateError.message }

  // 最初の stage が notify だけなら自動で進める
  const hasRequired = steps
    .filter((s) => s.step_order === first)
    .some((s) => REQUIRED_TYPES.includes((s.step_type ?? 'review') as StepType))
  if (!hasRequired) await advanceWorkflow(sheetId, first)

  return {}
}
