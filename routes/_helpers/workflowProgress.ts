// PatrolNavi ワークフロー進行ロジック（サーバ専用）
//
// v2.7.0:
//   - 次の stage は「現在より大きい step_order のうち最小」。番号が飛んでいても
//     （1・3 など）最後の stage まで必ず通る（以前は +1 が無いと完了扱いで、
//     最終承認を飛ばせた）
//   - 提出・再提出は全 stage を pending に戻し、最小の step_order から始める
//     （以前は step_order=1 だけを戻していたため、2 段目以降の差戻し後に止まった）

//
// v3.0.0:
//   - 「全員」のステップは同じ step_order に 1人1行。最終承認は、同じ名前の行がそろって完了
//   - 回付の「確認」(view) も止まるステップ
//   - 提出・再提出のたびに、いまの流れで担当を決め直す（rebuildSheetSteps）。担当0人なら提出させない
//
// v3.0.1:
//   - ステップの無い流れでは提出させない（以前はそのまま「完了」になっていた）

import { getAdminSupabase } from '@/sdk'
import { rebuildSheetSteps, emptyStepMessage } from './stepAssignee'

type StepType = 'review' | 'comment' | 'notify' | 'final_approve' | 'view'
const REQUIRED_TYPES: StepType[] = ['review', 'comment', 'final_approve', 'view']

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
    .select('id, step_order, step_name, step_type, status')
    .eq('sheet_id', sheetId)
  type SS = { id: string; step_order: number; step_name: string; step_type: string | null; status: string }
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

  // 最終承認: 同じ名前の行（「全員」で広げたもの）が全部そろった最終承認があれば完了
  const finalNames = new Set(
    refreshed.filter((s) => s.step_type === 'final_approve').map((s) => s.step_name),
  )
  const finalApproved = Array.from(finalNames).some((name) => {
    const group = refreshed.filter((s) => s.step_type === 'final_approve' && s.step_name === name)
    return group.length > 0 && group.every((s) => s.status === 'approved')
  })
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
 * 段が 1 つも無い流れでは提出させない（誰も見ないまま完了になるため。v3.0.1）。
 */
export async function startWorkflow(
  sheetId: string,
  organizationId: string,
): Promise<{ error?: string }> {
  const supabaseAdmin = getAdminSupabase()

  const { data: sheetRow } = await supabaseAdmin
    .from('patrol_check_sheets')
    .select('workflow_template_id, patroller_id')
    .eq('id', sheetId)
    .eq('organization_id', organizationId)
    .single()
  if (!sheetRow) return { error: 'シートが見つかりません' }
  const templateId  = sheetRow.workflow_template_id as string
  const patrollerId = sheetRow.patroller_id as string

  // ステップの無い流れ（保存の途中で止まったものなど）は、何も書き換えずに断る
  const { count: stepCount, error: countError } = await supabaseAdmin
    .from('patrol_workflow_steps')
    .select('id', { count: 'exact', head: true })
    .eq('template_id', templateId)
  if (countError) return { error: countError.message }
  if (!stepCount) return { error: 'このワークフローにはステップがありません。管理者に知らせてください' }

  const { data: tplRow } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('flow_kind')
    .eq('id', templateId)
    .single()
  const flowKind = ((tplRow as { flow_kind?: string } | null)?.flow_kind ?? 'approval') as string

  const { data: stepsRaw } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id, step_order, step_name, step_type, status, comment, assignee_id, acted_by')
    .eq('sheet_id', sheetId)
  type St = {
    id: string; step_order: number; step_name: string; step_type: string | null; status: string
    comment: string | null; assignee_id: string | null; acted_by: string | null
  }
  const oldSteps = (stepsRaw as St[] | null) ?? []

  // 現場責任者を提出者が1人に絞っていたら、作り直しでも引き継ぐ（担当が1人だけの行の番号）
  const { data: narrowRaw } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('step_order, candidate_ids, assignee_role_label_snapshot')
    .eq('sheet_id', sheetId)
    .eq('assignee_role_label_snapshot', '現場責任者')
  const narrowTo: Record<number, string> = {}
  for (const r of (narrowRaw as Array<{ step_order: number; candidate_ids: string[] | null }> | null) ?? []) {
    if ((r.candidate_ids ?? []).length === 1) narrowTo[r.step_order] = r.candidate_ids![0]
  }

  // 前回のステップのコメントを履歴としてシートのコメント欄へ写す
  const toArchive = oldSteps
    .filter((s) => s.status === 'approved' && s.comment && s.comment.trim() !== '')
    .sort((a, b) => a.step_order - b.step_order)

  // いまの流れで担当を決め直す（担当0人なら提出させない）
  const rebuilt = await rebuildSheetSteps(sheetId, organizationId, templateId, patrollerId, narrowTo)
  if (rebuilt.error) return { error: rebuilt.error }
  const emptyMsg = emptyStepMessage(rebuilt.plan)
  if (emptyMsg) return { error: emptyMsg }

  if (toArchive.length > 0) {
    const ids = Array.from(new Set(toArchive.map((s) => s.acted_by ?? s.assignee_id).filter((v): v is string => !!v)))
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
      toArchive.map((s) => {
        const who = s.acted_by ?? s.assignee_id
        return {
          organization_id:      organizationId,
          sheet_id:             sheetId,
          author_user_id:       who,
          author_name_snapshot: (who && nameMap.get(who)) || s.step_name,
          body:                 `【前回の${s.step_name}のコメント】${s.comment}`,
          mentioned_user_ids:   [],
          mentioned_user_names: [],
          requires_response:    false,
        }
      }),
    )
  }

  const first = firstStageOrder(rebuilt.plan.map((s) => s.step_order))
  if (first === null) return { error: 'このワークフローにはステップがありません。管理者に知らせてください' }

  const { error: updateError } = await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ status: 'in_progress', current_step: first, flow_kind: flowKind })
    .eq('id', sheetId)
  if (updateError) return { error: updateError.message }

  // 最初の stage が notify だけなら自動で進める
  const hasRequired = rebuilt.plan
    .filter((s) => s.step_order === first)
    .some((s) => REQUIRED_TYPES.includes((s.step_type ?? 'review') as StepType))
  if (!hasRequired) await advanceWorkflow(sheetId, first)

  return {}
}

/**
 * 1つ前のステップへ差し戻す: いまのステップと1つ前のステップを pending に戻し、
 * 1つ前のステップを「いまのステップ」にする。1つ前が無ければ false（提出者へ戻す）
 */
export async function remandToPrevious(sheetId: string, currentOrder: number): Promise<boolean> {
  const supabaseAdmin = getAdminSupabase()
  const { data: rows } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id, step_order, step_type')
    .eq('sheet_id', sheetId)
  type R = { id: string; step_order: number; step_type: string | null }
  const all = (rows as R[] | null) ?? []
  // 1つ前の「止まる」ステップ（お知らせだけは飛ばす）
  const prevOrders = Array.from(new Set(
    all.filter((r) => r.step_order < currentOrder && REQUIRED_TYPES.includes((r.step_type ?? 'review') as StepType))
      .map((r) => r.step_order),
  )).sort((a, b) => b - a)
  const prev = prevOrders[0]
  if (prev === undefined) return false

  const resetIds = all.filter((r) => r.step_order >= prev && r.step_order <= currentOrder).map((r) => r.id)
  await supabaseAdmin
    .from('patrol_sheet_steps')
    .update({ status: 'pending', acted_at: null, acted_by: null, proxy_for: null, comment: null })
    .in('id', resetIds)
  await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ status: 'in_progress', current_step: prev })
    .eq('id', sheetId)
  return true
}
