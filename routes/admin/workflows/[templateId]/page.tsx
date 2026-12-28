import { notFound }    from 'next/navigation'
import Link            from 'next/link'
import { requireApp, getAdminSupabase } from '@/sdk'
import { PatrolLayout }  from '../../../patrol-layout'
import { ArrowLeft }     from 'lucide-react'
import { FlowBuilder, type BuilderStep, type BuilderFlow } from './FlowBuilder'
import { canManageTemplates } from '../../../_helpers/patrolRole'
import { loadOrgRules, loadTemplateSteps } from '../../../_helpers/stepAssignee'

// Next.js のキャッシュを無効化して必ず最新を取得
export const dynamic = 'force-dynamic'
export const revalidate = 0

// v3.0.0: 承認の流れの組み立て画面（左に組織表・右に流れ。ドラッグ＆ドロップ／スマホは選ぶ窓）
export default async function WorkflowTemplatePage({
  params,
}: {
  params: Promise<{ slug: string; templateId: string }>
}) {
  const { slug, templateId } = await params

  const ctx = await requireApp(slug, 'patrol-navi', canManageTemplates)
  const orgId = ctx.actor.organizationId
  const supabaseAdmin = getAdminSupabase()

  const isNew = templateId === 'new'

  const template = isNew ? null : await supabaseAdmin
    .from('patrol_workflow_templates')
    .select('id, name, description, is_active, is_draft, flow_kind, department_id, include_child_depts')
    .eq('id', templateId)
    .eq('organization_id', orgId)   // 他社のテンプレは出さない
    .is('deleted_at', null)
    .single()
    .then(r => r.data)

  if (!isNew && !template) notFound()

  const [org, rawSteps] = await Promise.all([
    loadOrgRules(orgId),
    isNew ? Promise.resolve([]) : loadTemplateSteps(templateId),
  ])

  type Tpl = { id: string; name: string; description: string | null; is_active: boolean; is_draft: boolean | null; flow_kind: string | null; department_id: string | null; include_child_depts: boolean | null }
  const t = template as Tpl | null
  const flow: BuilderFlow = {
    name:                t?.name ?? '',
    description:         t?.description ?? '',
    flow_kind:           t?.flow_kind === 'circulation' ? 'circulation' : 'approval',
    department_id:       t?.department_id ?? null,
    include_child_depts: t?.include_child_depts ?? true,
    state:               !t ? 'draft' : t.is_draft ? 'draft' : t.is_active ? 'active' : 'inactive',
  }
  const roleByLabel = new Map(org.roles.map((r) => [r.label, r.id]))
  const steps: BuilderStep[] = rawSteps.map((s, i) => ({
    key:           s.id,
    step_name:     s.step_name,
    step_type:     (s.step_type ?? 'review') as BuilderStep['step_type'],
    assignee_kind: s.assignee_kind,
    role_id:       s.role_id ?? (s.assignee_role_label ? roleByLabel.get(s.assignee_role_label) ?? null : null),
    user_id:       s.user_id,
    department_id: s.department_id,
    dept_scope:    s.dept_scope,
    approval_mode: s.approval_mode,
    remand_to:     s.remand_to,
    parallel:      i > 0 && rawSteps[i - 1].step_order === s.step_order,
  }))

  return (
    <PatrolLayout isAdmin={true}>
      <div className="mx-auto max-w-6xl p-4 sm:p-8">
        <Link
          href={`/org/${slug}/apps/patrol-navi/admin/workflows`}
          className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          ワークフローの一覧
        </Link>

        <FlowBuilder
          slug={slug}
          templateId={isNew ? null : templateId}
          initialFlow={flow}
          initialSteps={steps}
          org={org}
        />
      </div>
    </PatrolLayout>
  )
}
