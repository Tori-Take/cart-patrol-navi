'use server'

import { getAdminSupabase } from '@/sdk'
const supabaseAdmin = getAdminSupabase()
import { redirect }      from 'next/navigation'
import { requireActor as requireOrgAccess } from '@/sdk'
import { rebuildSheetSteps, loadOrgRules, patrollerDept } from '../../_helpers/stepAssignee'
import { flowsForDept } from '../../_helpers/assigneeRules'

export type CreatePatrolSheetState = {
  error?: string
  sheetId?: string
}

export async function createPatrolSheetAction(
  slug: string,
  _prev: CreatePatrolSheetState,
  formData: FormData
): Promise<CreatePatrolSheetState> {
  const guard = await requireOrgAccess(slug, 'member')
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const checklistTemplateId = formData.get('checklistTemplateId') as string
  const workflowTemplateId  = formData.get('workflowTemplateId')  as string
  const patrolDate          = formData.get('patrolDate')           as string
  const siteName            = formData.get('siteName')             as string
  const crewName            = (formData.get('crewName') as string) || null
  const patrollerId         = (formData.get('patrollerId') as string) || actor.id

  if (!checklistTemplateId || !workflowTemplateId || !patrolDate || !siteName) {
    return { error: '必須項目を入力してください' }
  }

  // テンプレートが actor の組織に属するか検証
  const [{ data: cTpl }, { data: wTpl }] = await Promise.all([
    supabaseAdmin.from('patrol_checklist_templates').select('organization_id, version').eq('id', checklistTemplateId).single(),
    supabaseAdmin.from('patrol_workflow_templates') .select('organization_id, is_active, is_draft, department_id, include_child_depts, sort_order').eq('id', workflowTemplateId) .single(),
  ])
  if (!cTpl || cTpl.organization_id !== actor.organizationId
   || !wTpl || wTpl.organization_id !== actor.organizationId) {
    return { error: '指定されたテンプレートを使用する権限がありません' }
  }
  const checklistVersion = (cTpl.version as number | null) ?? 1

  // 提出者（パトロール者）は同じ会社の人。流れはその人の部署で使えるものだけ
  const [org, pDept] = await Promise.all([loadOrgRules(actor.organizationId), patrollerDept(patrollerId)])
  if (!org.profiles.some((p) => p.id === patrollerId)) {
    return { error: 'パトロール者が見つかりません' }
  }
  const usable = flowsForDept(
    [{ id: workflowTemplateId, ...(wTpl as { is_active: boolean; is_draft: boolean; department_id: string | null; include_child_depts: boolean; sort_order: number }) }],
    pDept,
    org.depts,
  )
  if (usable.length === 0) {
    return { error: 'このワークフローは、パトロール者の部署では使えません' }
  }

  // ─── パトロールシートを作成 ─────────────────────────────────
  const { data: sheet, error: sheetError } = await supabaseAdmin
    .from('patrol_check_sheets')
    .insert({
      organization_id:       actor.organizationId,
      checklist_template_id: checklistTemplateId,
      template_version:      checklistVersion,
      workflow_template_id:  workflowTemplateId,
      patrol_date:           patrolDate,
      site_name:             siteName,
      crew_name:             crewName,
      patroller_id:          patrollerId,
      status:                'draft',
      current_step:          0,
    })
    .select('id')
    .single()

  if (sheetError || !sheet) {
    return { error: sheetError?.message ?? 'シートの作成に失敗しました' }
  }

  const sheetId = sheet.id

  // ─── チェックリスト項目を一括コピー ────────────────────────
  const { data: items, error: itemsError } = await supabaseAdmin
    .from('patrol_items')
    .select('*')
    .eq('checklist_template_id', checklistTemplateId)
    .eq('is_active', true)
    .order('sort_order')

  if (itemsError) {
    return { error: itemsError.message }
  }

  if (items && items.length > 0) {
    const sheetItems = items.map(item => ({
      sheet_id:        sheetId,
      item_id:         item.id,
      category1:       item.category1,
      category2:       item.category2,
      category3:       (item as { category3?: string }).category3 ?? '',         // v2.4.0
      item_text:       item.item_text,
      is_important:    item.is_important,
      display_style:   (item as { display_style?: string }).display_style ?? 'normal',   // v2.4.0
      weight:          (item as { weight?: number }).weight ?? 1.0,              // v2.4.0
      regulation_ref:  (item as { regulation_ref?: string | null }).regulation_ref ?? null, // v2.4.0
      input_type:      (item as { input_type?: string }).input_type ?? 'result_only',     // v2.4.0
      sort_order:      item.sort_order,
      result:          null,
      photo_urls:      [],
      comment:         null,
    }))

    const { error: insertItemsError } = await supabaseAdmin
      .from('patrol_sheet_items')
      .insert(sheetItems)

    if (insertItemsError) {
      return { error: insertItemsError.message }
    }
  }

  // ─── ワークフローステップ（v3.0.0: 担当は提出者の部署で決める。提出のときに決め直す） ──
  // 「現場責任者」の役のステップだけ、提出者が選んだ1人に絞れる（v2.x からの機能）
  const narrowTo: Record<number, string> = {}
  for (const [k, v] of formData.entries()) {
    const m = /^assignee_(\d+)$/.exec(k)
    if (m && typeof v === 'string' && v) narrowTo[Number(m[1])] = v
  }
  const built = await rebuildSheetSteps(sheetId, actor.organizationId, workflowTemplateId, patrollerId, narrowTo)
  if (built.error) return { error: built.error }

  redirect(`/org/${slug}/apps/patrol-navi/patrols/${sheetId}/edit`)
}
