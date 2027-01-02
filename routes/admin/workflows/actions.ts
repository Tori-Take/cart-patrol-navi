'use server'

import { getAdminSupabase } from '@/sdk'
const supabaseAdmin = getAdminSupabase()
import { revalidatePath } from 'next/cache'
import { requirePatrolAdminAction as requireOrgAccess } from '../../_helpers/patrolRole'
import { validateFlowInput, type FlowInput } from './flowValidate'
import { replaceSteps } from './saveSteps'

// テンプレート コピー (本体 + 全ステップ)
export async function copyWorkflowTemplateAction(
  templateId: string,
  slug: string,
): Promise<{ error?: string; newId?: string }> {
  const guard = await requireOrgAccess(slug)
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: src } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('*')
    .eq('id', templateId)
    .single()
  if (!src || src.organization_id !== actor.organizationId) {
    return { error: 'このテンプレートを複製する権限がありません' }
  }

  const { data: last } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('sort_order')
    .eq('organization_id', actor.organizationId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()
  const newSortOrder = ((last?.sort_order as number | null) ?? 0) + 1

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .insert({
      organization_id: actor.organizationId,
      name:            `${src.name as string}（コピー）`,
      description:     src.description ?? null,
      is_active:       true,
      sort_order:      newSortOrder,
      // v3.0.0: 種類・使う部署はそのまま。コピーは下書きから（作りかけが人に見えないように）
      flow_kind:           (src as { flow_kind?: string }).flow_kind ?? 'approval',
      department_id:       (src as { department_id?: string | null }).department_id ?? null,
      include_child_depts: (src as { include_child_depts?: boolean }).include_child_depts ?? true,
      is_draft:            true,
    })
    .select('id')
    .single()
  if (insErr || !inserted) return { error: insErr?.message ?? 'コピー失敗' }
  const newId = inserted.id as string

  // 元のステップを全件複製
  const { data: steps } = await supabaseAdmin
    .from('patrol_workflow_steps')
    .select('*')
    .eq('template_id', templateId)
    .order('step_order')

  if (steps && steps.length > 0) {
    const rows = steps.map((s) => ({
      template_id:         newId,
      step_order:          s.step_order,
      step_name:           s.step_name,
      step_type:           s.step_type ?? 'review',
      assignee_role_label: s.assignee_role_label ?? null,
      assignee_user_name:  s.assignee_user_name  ?? null,
      assignee_kind:       s.assignee_kind ?? 'role',
      role_id:             s.role_id ?? null,
      user_id:             s.user_id ?? null,
      department_id:       s.department_id ?? null,
      dept_scope:          s.dept_scope ?? 'org',
      approval_mode:       s.approval_mode ?? 'any',
      remand_to:           s.remand_to ?? 'patroller',
    }))
    const { error: stepErr } = await supabaseAdmin.from('patrol_workflow_steps').insert(rows)
    if (stepErr) return { error: `ステップの複製に失敗: ${stepErr.message}` }
  }

  revalidatePath(`/org/${slug}/apps/patrol-navi/admin/workflows`)
  return { newId }
}

// テンプレート 削除 (soft delete)
export async function deleteWorkflowTemplateAction(
  templateId: string,
  slug: string,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug)
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard

  const { data: tpl } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('organization_id')
    .eq('id', templateId)
    .single()
  if (!tpl || tpl.organization_id !== actor.organizationId) {
    return { error: 'このテンプレートを削除する権限がありません' }
  }

  // v3.0.0: 提出済みの記録が使っている流れは消さない（「使わない」にしてもらう）
  const { count: usedCount } = await supabaseAdmin
    .from('patrol_check_sheets')
    .select('id', { count: 'exact', head: true })
    .eq('workflow_template_id', templateId)
    .is('deleted_at', null)
  if ((usedCount ?? 0) > 0) {
    return { error: `このワークフローを使ったパトロールの記録が ${usedCount} 件あるので消せません。「使わない」にしてください` }
  }

  const { error } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', templateId)
    .eq('organization_id', actor.organizationId)
  if (error) return { error: error.message }

  revalidatePath(`/org/${slug}/apps/patrol-navi/admin/workflows`)
  return {}
}

// ═══════════════════════════════════════════════════════════════════
// v3.0.0: 組み立て画面の「保存」（流れとステップを一度に保存する）
// ═══════════════════════════════════════════════════════════════════

export async function saveWorkflowAction(
  slug: string,
  templateId: string | null,
  input: FlowInput,
): Promise<{ error?: string; id?: string }> {
  const guard = await requireOrgAccess(slug)
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard
  const orgId = actor.organizationId

  const bad = validateFlowInput(input)
  if (bad) return { error: bad }

  // 部署・役・人が同じ会社のものか
  const deptIds = Array.from(new Set([input.department_id, ...input.steps.map((s) => s.assignee_kind === 'dept_head' ? s.department_id : null)].filter((v): v is string => !!v)))
  const roleIds = Array.from(new Set(input.steps.map((s) => s.assignee_kind === 'role' ? s.role_id : null).filter((v): v is string => !!v)))
  const userIds = Array.from(new Set(input.steps.map((s) => s.assignee_kind === 'user' ? s.user_id : null).filter((v): v is string => !!v)))
  const [dRes, rRes, uRes] = await Promise.all([
    deptIds.length ? supabaseAdmin.from('departments').select('id').eq('organization_id', orgId).is('deleted_at', null).in('id', deptIds) : Promise.resolve({ data: [] }),
    roleIds.length ? supabaseAdmin.from('patrol_workflow_roles').select('id, label').eq('organization_id', orgId).is('deleted_at', null).in('id', roleIds) : Promise.resolve({ data: [] }),
    userIds.length ? supabaseAdmin.from('profiles').select('id').eq('organization_id', orgId).in('id', userIds) : Promise.resolve({ data: [] }),
  ])
  const okDepts = new Set(((dRes.data ?? []) as Array<{ id: string }>).map((r) => r.id))
  const roleLabel = new Map(((rRes.data ?? []) as Array<{ id: string; label: string }>).map((r) => [r.id, r.label]))
  const okUsers = new Set(((uRes.data ?? []) as Array<{ id: string }>).map((r) => r.id))
  if (deptIds.some((d) => !okDepts.has(d))) return { error: '部署が見つかりません' }
  if (roleIds.some((r) => !roleLabel.has(r))) return { error: '役が見つかりません' }
  if (userIds.some((u) => !okUsers.has(u))) return { error: '人が見つかりません' }

  const header = {
    name:                input.name.trim(),
    description:         input.description?.trim() || null,
    flow_kind:           input.flow_kind,
    department_id:       input.department_id,
    include_child_depts: input.include_child_depts,
    is_draft:            input.state === 'draft',
    is_active:           input.state !== 'inactive',
  }

  let id = templateId
  const isNew = !id
  let oldHeader: typeof header | null = null
  if (id) {
    const { data: tpl } = await supabaseAdmin
      .from('patrol_workflow_templates')
      .select('organization_id, name, description, flow_kind, department_id, include_child_depts, is_draft, is_active')
      .eq('id', id)
      .is('deleted_at', null)
      .single()
    if (!tpl || tpl.organization_id !== orgId) return { error: 'このワークフローを編集する権限がありません' }
    const { organization_id: _org, ...rest } = tpl as { organization_id: string } & typeof header
    oldHeader = rest
  } else {
    const { data: last } = await supabaseAdmin
      .from('patrol_workflow_templates')
      .select('sort_order')
      .eq('organization_id', orgId)
      .is('deleted_at', null)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle()
    const { data: ins, error } = await supabaseAdmin
      .from('patrol_workflow_templates')
      .insert({ organization_id: orgId, sort_order: ((last?.sort_order as number | null) ?? 0) + 1, ...header })
      .select('id')
      .single()
    if (error || !ins) return { error: error?.message ?? '保存に失敗しました' }
    id = ins.id as string
  }

  // ステップは入れ替える（提出済みの記録は自分の控えで回るので影響しない）
  let order = 0
  const rows = input.steps.map((st, i) => {
    order = st.parallel && i > 0 ? order : order + 1
    return {
      template_id:         id!,
      step_order:          order,
      step_name:           st.step_name.trim(),
      step_type:           st.step_type,
      assignee_kind:       st.assignee_kind,
      role_id:             st.assignee_kind === 'role' ? st.role_id : null,
      user_id:             st.assignee_kind === 'user' ? st.user_id : null,
      department_id:       st.assignee_kind === 'dept_head' ? st.department_id : null,
      dept_scope:          st.assignee_kind === 'role' ? st.dept_scope : 'org',
      approval_mode:       st.approval_mode,
      remand_to:           input.flow_kind === 'circulation' ? 'patroller' : st.remand_to,
      // v2.x の画面・帳票が見る名前（役の名前）も入れておく
      assignee_role_label: st.assignee_kind === 'role' ? roleLabel.get(st.role_id!) ?? null : null,
      assignee_user_name:  st.assignee_kind === 'patroller' ? '__patroller_self__' : null,
    }
  })
  const flowId = id
  const saved = await replaceSteps({
    listStepIds: async () => {
      const { data, error } = await supabaseAdmin.from('patrol_workflow_steps').select('id').eq('template_id', flowId)
      return { ids: ((data ?? []) as Array<{ id: string }>).map((r) => r.id), error }
    },
    insertSteps: async () => {
      if (rows.length === 0) return { ids: [], error: null }
      const { data, error } = await supabaseAdmin.from('patrol_workflow_steps').insert(rows).select('id')
      return { ids: ((data ?? []) as Array<{ id: string }>).map((r) => r.id), error }
    },
    updateHeader: async () => {
      if (isNew) return { error: null }   // 新しい流れは、上で入れたときの値のまま
      const { error } = await supabaseAdmin.from('patrol_workflow_templates').update(header).eq('id', flowId).eq('organization_id', orgId)
      return { error }
    },
    restoreHeader: async () => {
      if (oldHeader) await supabaseAdmin.from('patrol_workflow_templates').update(oldHeader).eq('id', flowId).eq('organization_id', orgId)
    },
    deleteSteps: async (ids) => {
      const { error } = await supabaseAdmin.from('patrol_workflow_steps').delete().eq('template_id', flowId).in('id', ids)
      return { error }
    },
  })
  if (saved.error) {
    // 新しく作った流れは、ステップの無いまま一覧に残さない
    if (isNew) await supabaseAdmin.from('patrol_workflow_templates').delete().eq('id', flowId).eq('organization_id', orgId)
    return { error: saved.error }
  }

  revalidatePath(`/org/${slug}/apps/patrol-navi/admin/workflows`)
  revalidatePath(`/org/${slug}/apps/patrol-navi/admin/workflows/${id}`)
  return { id: id! }
}

/** 管理画面の一覧から「使う⇔使わない」（下書きは「保存して使う」で使えるようにする） */
export async function setWorkflowActiveAction(
  slug: string,
  templateId: string,
  active: boolean,
): Promise<{ error?: string }> {
  const guard = await requireOrgAccess(slug)
  if (!guard.ok) return { error: guard.error }
  const { actor } = guard
  const { data: tpl } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('organization_id, is_draft')
    .eq('id', templateId)
    .single()
  if (!tpl || tpl.organization_id !== actor.organizationId) return { error: 'このワークフローを変える権限がありません' }
  if (active && (tpl as { is_draft?: boolean }).is_draft) {
    return { error: '下書きのワークフローは、組み立て画面で「保存して使う」を押してください' }
  }
  const { error } = await supabaseAdmin
    .from('patrol_workflow_templates')
    .update({ is_active: active })
    .eq('id', templateId)
    .eq('organization_id', actor.organizationId)
  if (error) return { error: error.message }
  revalidatePath(`/org/${slug}/apps/patrol-navi/admin/workflows`)
  return {}
}
