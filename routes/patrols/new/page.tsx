import { requireApp, getAdminSupabase } from '@/sdk'
import { PatrolLayout } from '../../patrol-layout'
import { canViewPatrols, isPatrolAdmin } from '../../_helpers/patrolRole'
import { NewPatrolClient, type FlowOption, type ChecklistOption } from './NewPatrolClient'
import { loadOrgRules, RULE_STEP_COLUMNS } from '../../_helpers/stepAssignee'
import { loadMyStars } from '../../_helpers/bookmarks'
import type { RuleStep } from '../../_helpers/assigneeRules'

// v3.0.0: 流れはパトロール者の部署で自動で選ぶ。候補が2つ以上のときだけ選べる（☆が先頭）。
//   どの人に回るかは画面で計算して見せる（パトロール者を代理で変えても計算し直す）
export default async function NewPatrolPage({
  params,
}: {
  params: Promise<{ slug: string; appId?: string }>
}) {
  const { slug } = await params

  const ctx = await requireApp(slug, 'patrol-navi', canViewPatrols)
  const orgId = ctx.actor.organizationId
  const supabaseAdmin = getAdminSupabase()

  const [org, checklistsRes, flowsRes, flowStars, checklistStars] = await Promise.all([
    loadOrgRules(orgId),
    supabaseAdmin
      .from('patrol_checklist_templates')
      .select('id, name, description, sort_order')
      .eq('organization_id', orgId)
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('sort_order'),
    supabaseAdmin
      .from('patrol_workflow_templates')
      .select('id, name, description, sort_order, is_active, is_draft, flow_kind, department_id, include_child_depts')
      .eq('organization_id', orgId)
      .eq('is_active', true)
      .eq('is_draft', false)
      .is('deleted_at', null)
      .order('sort_order'),
    loadMyStars(ctx.actor.id, 'workflow'),
    loadMyStars(ctx.actor.id, 'checklist'),
  ])

  type FlowRow = Omit<FlowOption, 'steps' | 'starred'>
  const flowRows = (flowsRes.data ?? []) as FlowRow[]
  const stepsByFlow = new Map<string, RuleStep[]>()
  if (flowRows.length > 0) {
    const { data: stepRows } = await supabaseAdmin
      .from('patrol_workflow_steps')
      .select(`template_id, ${RULE_STEP_COLUMNS}`)
      .in('template_id', flowRows.map((f) => f.id))
      .order('step_order')
    for (const r of (stepRows as Array<RuleStep & { template_id: string; assignee_user_name: string | null }> | null) ?? []) {
      const arr = stepsByFlow.get(r.template_id) ?? []
      arr.push({
        ...r,
        assignee_kind: r.assignee_user_name === '__patroller_self__' ? 'patroller' : (r.assignee_kind ?? 'role'),
      })
      stepsByFlow.set(r.template_id, arr)
    }
  }
  const flows: FlowOption[] = flowRows.map((f) => ({
    ...f,
    steps:   stepsByFlow.get(f.id) ?? [],
    starred: flowStars.has(f.id),
  }))
  const checklists: ChecklistOption[] = ((checklistsRes.data ?? []) as Array<Omit<ChecklistOption, 'starred'>>)
    .map((c) => ({ ...c, starred: checklistStars.has(c.id) }))

  const me = org.profiles.find((p) => p.id === ctx.actor.id)

  return (
    <PatrolLayout isAdmin={isPatrolAdmin(ctx.role)}>
      <NewPatrolClient
        slug={slug}
        org={org}
        flows={flows}
        checklists={checklists}
        currentUserDeptId={me?.department_id ?? null}
        currentUserId={ctx.actor.id}
      />
    </PatrolLayout>
  )
}
