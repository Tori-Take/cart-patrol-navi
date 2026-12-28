'use server'

import { getAdminSupabase } from '@/sdk'
const supabaseAdmin = getAdminSupabase()
import { revalidatePath } from 'next/cache'
import { redirect }       from 'next/navigation'
import { requireActor as requireOrgAccess } from '@/sdk'
import { advanceWorkflow, remandToPrevious } from '../../_helpers/workflowProgress'
import { loadOrgRules } from '../../_helpers/stepAssignee'
import { canActOnStep } from '../../_helpers/assigneeRules'

// ─── v3.0.0: 押せるかの確かめ（自分の番・候補・上の部署の長の代理） ─────────

type ActStep = {
  id: string; sheet_id: string; step_order: number; step_name: string; step_type: string | null
  status: string; comment: string | null; candidate_ids: string[] | null; assignee_id: string | null
  acted_by: string | null; remand_to: string | null
}
type ActSheet = { id: string; organization_id: string; status: string; current_step: number; flow_kind: string | null }

async function loadForAct(
  actorId: string,
  organizationId: string,
  sheetId: string,
  stepId: string,
): Promise<{ error: string } | { step: ActStep; sheet: ActSheet; proxyFor: string | null }> {
  const [{ data: stepRaw }, { data: sheetRaw }, org] = await Promise.all([
    supabaseAdmin
      .from('patrol_sheet_steps')
      .select('id, sheet_id, step_order, step_name, step_type, status, comment, candidate_ids, assignee_id, acted_by, remand_to')
      .eq('id', stepId)
      .eq('sheet_id', sheetId)
      .maybeSingle(),
    supabaseAdmin
      .from('patrol_check_sheets')
      .select('id, organization_id, status, current_step, flow_kind')
      .eq('id', sheetId)
      .maybeSingle(),
    loadOrgRules(organizationId),
  ])
  const step = stepRaw as ActStep | null
  const sheet = sheetRaw as ActSheet | null
  if (!step || !sheet) return { error: 'ステップが見つかりません' }
  if (sheet.organization_id !== organizationId) return { error: 'このシートにアクセスする権限がありません' }
  const me = org.profiles.find((p) => p.id === actorId)
  const check = canActOnStep(actorId, me?.managed_department_id ?? null, sheet, step, org)
  if (!check.ok) return { error: check.reason }
  return { step, sheet, proxyFor: check.proxyFor }
}

// ─── ステップ承認（回付の「確認しました」も同じ） ───────────────────────

export async function approveStepAction(
  slug: string,
  sheetId: string,
  stepId: string,
  comment: string
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const loaded = await loadForAct(actor.id, actor.organizationId, sheetId, stepId)
  if ('error' in loaded) return { error: loaded.error }
  const { step, proxyFor } = loaded

  // comment ステップはコメント必須
  if (step.step_type === 'comment' && !comment?.trim()) {
    return { error: 'コメントを入力してください' }
  }

  // ステップを承認（まだ pending のときだけ。二重押し・同時押しで2回進まないように）
  const { data: updated, error: stepError } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .update({
      status:      'approved',
      comment:     comment || null,
      acted_at:    new Date().toISOString(),
      acted_by:    actor.id,
      proxy_for:   proxyFor,
      assignee_id: actor.id,
    })
    .eq('id', stepId)
    .eq('status', 'pending')
    .select('id')

  if (stepError) return { error: stepError.message }
  if (!updated || updated.length === 0) return { error: 'このステップは処理済みです' }

  // 並列対応 + final_approve + notify を考慮した進行ロジック（_helpers/workflowProgress.ts）
  await advanceWorkflow(sheetId, step.step_order)

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols`)
  redirect(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
}

// ─── ステップ引き戻し（自分が押した承認を pending に戻す） ──────

export async function withdrawStepAction(
  slug: string,
  sheetId: string,
  stepId: string,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: step } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('*, patrol_check_sheets!inner(organization_id, status)')
    .eq('id', stepId)
    .eq('sheet_id', sheetId)
    .single()

  if (!step) return { error: 'ステップが見つかりません' }
  const sheetOrg = (step as { patrol_check_sheets: { organization_id: string; status: string } | { organization_id: string; status: string }[] }).patrol_check_sheets
  const sheetInfo = Array.isArray(sheetOrg) ? sheetOrg[0] : sheetOrg
  if (sheetInfo?.organization_id !== actor.organizationId) {
    return { error: 'このシートにアクセスする権限がありません' }
  }
  const actedBy = (step.acted_by as string | null) ?? (step.assignee_id as string | null)
  if (actedBy !== actor.id) {
    return { error: '自分が押したステップだけ引き戻せます' }
  }
  if (step.status !== 'approved') {
    return { error: 'このステップは引き戻しできません' }
  }
  if (sheetInfo?.status !== 'in_progress') {
    return { error: 'ワークフロー進行中でないため引き戻しできません' }
  }

  // 後続ステップが操作済みなら引き戻し不可
  const { data: laterSteps } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id, status')
    .eq('sheet_id', sheetId)
    .gt('step_order', step.step_order)
    .neq('status', 'pending')
    .limit(1)
  if (laterSteps && laterSteps.length > 0) {
    return { error: '後続のステップが操作済みのため引き戻しできません' }
  }

  // ステップを pending に戻す（担当の表示は候補が1人ならその人に戻す）
  const cands = (step.candidate_ids as string[] | null) ?? []
  const { error: stepError } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .update({
      status: 'pending', acted_at: null, acted_by: null, proxy_for: null,
      assignee_id: cands.length === 1 ? cands[0] : cands.length === 0 ? step.assignee_id : null,
    })
    .eq('id', stepId)
  if (stepError) return { error: stepError.message }

  // current_step をこのステップの step_order に戻す
  await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ current_step: step.step_order })
    .eq('id', sheetId)

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols`)
  redirect(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
}

// ─── ステップコメント追加（押した本人・完了後でも可） ─────────────────

export async function addStepCommentAction(
  slug: string,
  sheetId: string,
  stepId: string,
  comment: string,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: step } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('*, patrol_check_sheets!inner(organization_id)')
    .eq('id', stepId)
    .eq('sheet_id', sheetId)
    .single()

  if (!step) return { error: 'ステップが見つかりません' }
  const sheetOrg = (step as { patrol_check_sheets: { organization_id: string } | { organization_id: string }[] }).patrol_check_sheets
  const sheetOrgId = Array.isArray(sheetOrg) ? sheetOrg[0]?.organization_id : sheetOrg?.organization_id
  if (sheetOrgId !== actor.organizationId) {
    return { error: 'このシートにアクセスする権限がありません' }
  }
  const actedBy = (step.acted_by as string | null) ?? (step.assignee_id as string | null)
  if (actedBy !== actor.id) {
    return { error: '操作権限がありません' }
  }

  await supabaseAdmin
    .from('patrol_sheet_steps')
    .update({
      comment: comment.trim() || null,
    })
    .eq('id', stepId)

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
  return {}
}

// ─── 差戻し（ステップの設定で「提出者へ」か「1つ前のステップへ」） ──────

export async function remandSheetAction(
  slug: string,
  sheetId: string,
  stepId: string,
  comment: string
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const loaded = await loadForAct(actor.id, actor.organizationId, sheetId, stepId)
  if ('error' in loaded) return { error: loaded.error }
  const { step, sheet, proxyFor } = loaded
  if (sheet.flow_kind === 'circulation' || step.step_type === 'view' || step.step_type === 'notify') {
    return { error: '回付・お知らせのステップは差し戻せません' }
  }

  const reason = comment?.trim() || '理由の記入なし'
  let toPrevious = false
  if (step.remand_to === 'previous') {
    toPrevious = await remandToPrevious(sheetId, step.step_order)
  }

  if (!toPrevious) {
    // 提出者へ: ステップを差戻しにして、シートを remanded に
    await supabaseAdmin
      .from('patrol_sheet_steps')
      .update({
        status:    'remanded',
        comment:   comment || null,
        acted_at:  new Date().toISOString(),
        acted_by:  actor.id,
        proxy_for: proxyFor,
      })
      .eq('id', stepId)

    const { error: sheetError } = await supabaseAdmin
      .from('patrol_check_sheets')
      .update({ status: 'remanded' })
      .eq('id', sheetId)
    if (sheetError) return { error: sheetError.message }
  }

  // 差戻しの理由はシートのコメント欄にも残す。
  // 再提出で全ステップを作り直す（ステップのコメントは消える）ため、履歴はこちらで見る
  let who = actor.actorName
  if (proxyFor) {
    const { data: p } = await supabaseAdmin.from('profiles').select('display_name').eq('id', proxyFor).maybeSingle()
    who = `${actor.actorName}（${(p as { display_name: string } | null)?.display_name ?? '担当'}さんの代わり）`
  }
  await supabaseAdmin
    .from('patrol_sheet_comments')
    .insert({
      organization_id:      actor.organizationId,
      sheet_id:             sheetId,
      author_user_id:       actor.id,
      author_name_snapshot: who,
      body:                 `【差戻し（${step.step_name}${toPrevious ? '→1つ前のステップへ' : '→提出者へ'}）】${reason}`,
      mentioned_user_ids:   [],
      mentioned_user_names: [],
      requires_response:    false,
    })

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols`)
  redirect(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
}

// ─── 下書き削除（自分の draft のみ soft delete） ─────────────────
export async function deletePatrolSheetAction(
  slug: string,
  sheetId: string,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: sheet } = await supabaseAdmin
    .from('patrol_check_sheets')
    .select('id, status, patroller_id, organization_id')
    .eq('id', sheetId)
    .single()

  if (!sheet) return { error: 'シートが見つかりません' }
  if (sheet.organization_id !== actor.organizationId) {
    return { error: 'このシートにアクセスする権限がありません' }
  }
  if (sheet.patroller_id !== actor.id) {
    return { error: '自分のパトロールのみ削除できます' }
  }
  if (sheet.status !== 'draft') {
    return { error: '下書き中のパトロールのみ削除できます' }
  }

  const { error: updErr } = await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', sheetId)
  if (updErr) return { error: updErr.message }

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols`)
  redirect(`/org/${slug}/apps/patrol-navi/patrols`)
}

// ─── 引き戻し（提出済みを下書きに戻す） ────────────────────────────
// 提出者本人が、まだ誰も承認・コメント等の操作をしていないうちに限り
// in_progress → draft に戻して再編集を可能にする。
export async function withdrawSubmissionAction(
  slug: string,
  sheetId: string,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: sheet } = await supabaseAdmin
    .from('patrol_check_sheets')
    .select('id, status, patroller_id, organization_id')
    .eq('id', sheetId)
    .single()

  if (!sheet) return { error: 'シートが見つかりません' }
  if (sheet.organization_id !== actor.organizationId) {
    return { error: 'このシートにアクセスする権限がありません' }
  }
  if (sheet.patroller_id !== actor.id) {
    return { error: '提出者本人のみ引き戻し可能です' }
  }
  if (sheet.status !== 'in_progress') {
    return { error: 'このシートは引き戻しできません' }
  }

  // 既に承認・操作されたステップがあれば引き戻し不可
  const { data: anyActed } = await supabaseAdmin
    .from('patrol_sheet_steps')
    .select('id')
    .eq('sheet_id', sheetId)
    .neq('status', 'pending')
    .limit(1)
  if (anyActed && anyActed.length > 0) {
    return { error: '既に承認・コメント等の操作があるため引き戻しできません' }
  }

  // status を draft に戻し、current_step を 0 に
  const { error: updErr } = await supabaseAdmin
    .from('patrol_check_sheets')
    .update({ status: 'draft', current_step: 0 })
    .eq('id', sheetId)
  if (updErr) return { error: updErr.message }

  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}`)
  revalidatePath(`/org/${slug}/apps/patrol-navi/patrols`)
  redirect(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}/edit`)
}
