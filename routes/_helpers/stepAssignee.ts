// 承認の流れ：DB から決まりの材料を読み、記録のステップを作る（サーバ専用）
//
// v3.0.0: 担当は提出（再提出）の時点で決めて candidate_ids に控える。
//   「全員」のステップは 1人1行（同じ step_order）に広げる → 同じ番号がそろうまで次へ進まない

import { getAdminSupabase } from '@/sdk'
import {
  planRoute, emptySteps, stepNumberLabel,
  type OrgRules, type RuleStep, type PlannedStep,
} from './assigneeRules'

export async function loadOrgRules(organizationId: string): Promise<OrgRules> {
  const db = getAdminSupabase()
  const [deptsRes, profsRes, rolesRes, bindRes] = await Promise.all([
    db.from('departments').select('id, name, parent_id')
      .eq('organization_id', organizationId).is('deleted_at', null).order('display_order'),
    db.from('profiles').select('id, display_name, department_id, managed_department_id')
      .eq('organization_id', organizationId).eq('status', 'active').order('display_name'),
    db.from('patrol_workflow_roles').select('id, key, label')
      .eq('organization_id', organizationId).is('deleted_at', null).order('sort_order'),
    db.from('patrol_workflow_role_bindings').select('role_id, user_id')
      .eq('organization_id', organizationId),
  ])
  return {
    depts:    (deptsRes.data ?? []) as OrgRules['depts'],
    profiles: (profsRes.data ?? []) as OrgRules['profiles'],
    roles:    (rolesRes.data ?? []) as OrgRules['roles'],
    bindings: (bindRes.data ?? []) as OrgRules['bindings'],
  }
}

export const RULE_STEP_COLUMNS =
  'id, step_order, step_name, step_type, assignee_kind, role_id, user_id, department_id, dept_scope, approval_mode, remand_to, assignee_role_label, assignee_user_name'

/** 流れのステップを読む（v2.x の名残の「提出者本人」の印も種類に直す） */
export async function loadTemplateSteps(templateId: string): Promise<Array<RuleStep & { id: string; assignee_user_name: string | null }>> {
  const db = getAdminSupabase()
  const { data } = await db
    .from('patrol_workflow_steps')
    .select(RULE_STEP_COLUMNS)
    .eq('template_id', templateId)
    .order('step_order')
  type Row = RuleStep & { id: string; assignee_user_name: string | null }
  return ((data as Row[] | null) ?? []).map((s) => ({
    ...s,
    assignee_kind: s.assignee_user_name === '__patroller_self__' ? 'patroller' : (s.assignee_kind ?? 'role'),
    dept_scope:    s.dept_scope ?? 'org',
    approval_mode: s.approval_mode ?? 'any',
    remand_to:     s.remand_to ?? 'patroller',
  }))
}

export async function patrollerDept(patrollerId: string): Promise<string | null> {
  const db = getAdminSupabase()
  const { data } = await db.from('profiles').select('department_id').eq('id', patrollerId).maybeSingle()
  return (data as { department_id: string | null } | null)?.department_id ?? null
}

/** 担当0人のステップの知らせの文 */
export function emptyStepMessage(plan: PlannedStep[]): string | null {
  const empty = emptySteps(plan)
  if (empty.length === 0) return null
  const orders = plan.map((p) => p.step_order)
  const names = empty.map((e) => `${'①②③④⑤⑥⑦⑧⑨⑩'[stepNumberLabel(e.step_order, orders) - 1] ?? stepNumberLabel(e.step_order, orders)}ステップ目「${e.step_name}」`)
  return `${names.join('・')}の担当がいません。管理者に知らせてください`
}

/** 記録のステップの行（全員のステップは1人1行に広げる） */
export function sheetStepRows(sheetId: string, plan: PlannedStep[]) {
  const rows: Array<Record<string, unknown>> = []
  for (const p of plan) {
    const base = {
      sheet_id:                     sheetId,
      step_order:                   p.step_order,
      step_name:                    p.step_name,
      step_type:                    p.step_type,
      assignee_role_label_snapshot: p.role_label,
      assignee_user_name_snapshot:  p.user_name,
      remand_to:                    p.remand_to,
      status:                       'pending',
      comment:                      null,
      acted_at:                     null,
      acted_by:                     null,
      proxy_for:                    null,
    }
    if (p.approval_mode === 'all' && p.candidate_ids.length > 1) {
      for (const cid of p.candidate_ids) {
        rows.push({ ...base, candidate_ids: [cid], assignee_id: cid, resolved_assignee_id: cid })
      }
    } else {
      const only = p.candidate_ids.length === 1 ? p.candidate_ids[0] : null
      rows.push({ ...base, candidate_ids: p.candidate_ids, assignee_id: only, resolved_assignee_id: only })
    }
  }
  return rows
}

/**
 * 記録のステップを、いまの流れで作り直す（作成時・提出時・再提出時）。
 * narrowTo: 「現場責任者」の役のステップだけ、提出者が選んだ1人に絞る（v2.x からの機能）
 */
export async function rebuildSheetSteps(
  sheetId: string,
  organizationId: string,
  templateId: string,
  patrollerId: string,
  narrowTo?: Record<number, string>,
): Promise<{ error?: string; plan: PlannedStep[] }> {
  const db = getAdminSupabase()
  const [org, steps, deptId] = await Promise.all([
    loadOrgRules(organizationId),
    loadTemplateSteps(templateId),
    patrollerDept(patrollerId),
  ])
  const plan = planRoute(steps, patrollerId, deptId, org).map((p) => {
    const pick = narrowTo?.[p.step_order]
    if (pick && org.profiles.some((x) => x.id === pick)) {
      return { ...p, candidate_ids: [pick], approval_mode: 'any' as const }
    }
    return p
  })
  const { error: delErr } = await db.from('patrol_sheet_steps').delete().eq('sheet_id', sheetId)
  if (delErr) return { error: delErr.message, plan }
  const rows = sheetStepRows(sheetId, plan)
  if (rows.length > 0) {
    const { error } = await db.from('patrol_sheet_steps').insert(rows)
    if (error) return { error: error.message, plan }
  }
  return { plan }
}
