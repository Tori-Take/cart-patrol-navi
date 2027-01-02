import Link            from 'next/link'
import { requireApp, getAdminSupabase } from '@/sdk'
import { PatrolLayout }  from '../../patrol-layout'
import { buttonVariants } from '../../_ui/button'
import { cn }            from '../../_ui/cn'
import { Plus, GitBranch, ArrowLeft } from 'lucide-react'
import { canManageTemplates } from '../../_helpers/patrolRole'
import { loadMyStars, starsFirst } from '../../_helpers/bookmarks'
import { WorkflowFilterSelects } from './WorkflowFilterSelects'
import { WorkflowListCard, WorkflowListRow, type WorkflowRowData } from './WorkflowListRow'

// v3.0.0: 承認の流れの管理画面。
//   1行に ☆／名前／種類（承認・回付）／使う部署／ステップの数／状態（使う・使わない・下書き）／最後に直した日
//   右に「編集・複製・使う⇔使わない・削除」。上で ☆だけ・種類・部署を絞り込む
//   スマホ（md 未満）では表が入らないので、1件ずつのカードにする
export default async function WorkflowsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; appId?: string }>
  searchParams: Promise<{ star?: string; kind?: string; dept?: string }>
}) {
  const { slug } = await params
  const sp = await searchParams

  const ctx = await requireApp(slug, 'patrol-navi', canManageTemplates)
  const orgId = ctx.actor.organizationId
  const supabaseAdmin = getAdminSupabase()

  const [{ data: templatesRaw }, { data: deptsRaw }, stars] = await Promise.all([
    supabaseAdmin
      .from('patrol_workflow_templates')
      .select('id, name, description, is_active, is_draft, sort_order, flow_kind, department_id, include_child_depts, updated_at')
      .eq('organization_id', orgId)
      .is('deleted_at', null)
      .order('sort_order'),
    supabaseAdmin
      .from('departments')
      .select('id, name, parent_id')
      .eq('organization_id', orgId)
      .is('deleted_at', null)
      .order('display_order'),
    loadMyStars(ctx.actor.id, 'workflow'),
  ])
  type T = {
    id: string; name: string; description: string | null; is_active: boolean; is_draft: boolean | null
    sort_order: number; flow_kind: string | null; department_id: string | null; include_child_depts: boolean | null
    updated_at: string
  }
  const all = (templatesRaw ?? []) as T[]
  const depts = (deptsRaw ?? []) as Array<{ id: string; name: string; parent_id: string | null }>
  const deptName = new Map(depts.map((d) => [d.id, d.name]))

  // ステップの数（同時に回るものは1つと数える）
  const stepCount = new Map<string, number>()
  if (all.length > 0) {
    const { data: stepRows } = await supabaseAdmin
      .from('patrol_workflow_steps')
      .select('template_id, step_order')
      .in('template_id', all.map((t) => t.id))
    const seen = new Map<string, Set<number>>()
    for (const r of (stepRows as Array<{ template_id: string; step_order: number }> | null) ?? []) {
      const set = seen.get(r.template_id) ?? new Set<number>()
      set.add(r.step_order)
      seen.set(r.template_id, set)
    }
    for (const [k, v] of seen) stepCount.set(k, v.size)
  }

  let rows: WorkflowRowData[] = starsFirst(all, stars).map((t) => ({
    id:          t.id,
    name:        t.name,
    description: t.description,
    kind:        (t.flow_kind === 'circulation' ? 'circulation' : 'approval') as 'approval' | 'circulation',
    deptLabel:   t.department_id
      ? `${deptName.get(t.department_id) ?? '（消えた部署）'}${t.include_child_depts !== false ? '（下の部署も）' : ''}`
      : '会社全体',
    deptId:      t.department_id,
    steps:       stepCount.get(t.id) ?? 0,
    state:       (t.is_draft ? 'draft' : t.is_active ? 'active' : 'inactive') as WorkflowRowData['state'],
    updatedAt:   t.updated_at,
    starred:     stars.has(t.id),
  }))
  if (sp.star === '1') rows = rows.filter((r) => r.starred)
  if (sp.kind === 'approval' || sp.kind === 'circulation') rows = rows.filter((r) => r.kind === sp.kind)
  if (sp.dept === 'org') rows = rows.filter((r) => !r.deptId)
  else if (sp.dept) rows = rows.filter((r) => r.deptId === sp.dept)

  const base = `/org/${slug}/apps/patrol-navi`
  const listBase = `${base}/admin/workflows`
  const href = (patch: Record<string, string | undefined>) => {
    const q = new URLSearchParams()
    const merged = { star: sp.star, kind: sp.kind, dept: sp.dept, ...patch }
    for (const [k, v] of Object.entries(merged)) if (v) q.set(k, v)
    const s = q.toString()
    return s ? `${listBase}?${s}` : listBase
  }
  const chip = (active: boolean) => cn(
    'rounded-full border px-3 py-1 text-xs',
    active ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted',
  )

  return (
    <PatrolLayout isAdmin={true}>
      <div className="p-4 sm:p-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link
              href={`${base}/admin`}
              className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              管理メニュー
            </Link>
            <h1 className="text-2xl font-bold">ワークフロー</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              パトロールを始めると、パトロール者の部署に合うワークフローが自動で選ばれます
            </p>
          </div>
          <Link href={`${listBase}/new`} className={cn(buttonVariants())}>
            <Plus className="h-4 w-4" />
            新しいワークフロー
          </Link>
        </div>

        {/* 絞り込み */}
        <WorkflowFilterSelects listBase={listBase} star={sp.star} kind={sp.kind} dept={sp.dept} depts={depts} />
        <div className="mb-4 hidden flex-wrap items-center gap-2 md:flex" data-testid="workflow-filters">
          <Link href={href({ star: sp.star === '1' ? undefined : '1' })} className={chip(sp.star === '1')}>☆だけ</Link>
          <span className="mx-1 h-4 w-px bg-border" />
          <Link href={href({ kind: undefined })} className={chip(!sp.kind)}>すべての種類</Link>
          <Link href={href({ kind: 'approval' })} className={chip(sp.kind === 'approval')}>承認</Link>
          <Link href={href({ kind: 'circulation' })} className={chip(sp.kind === 'circulation')}>回付</Link>
          <span className="mx-1 h-4 w-px bg-border" />
          <Link href={href({ dept: undefined })} className={chip(!sp.dept)}>すべての部署</Link>
          <Link href={href({ dept: 'org' })} className={chip(sp.dept === 'org')}>会社全体</Link>
          {depts.map((d) => (
            <Link key={d.id} href={href({ dept: d.id })} className={chip(sp.dept === d.id)}>{d.name}</Link>
          ))}
        </div>

        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center text-muted-foreground">
            <GitBranch className="mb-3 h-10 w-10 opacity-30" />
            <p className="text-sm font-medium">{all.length === 0 ? 'ワークフローがありません' : '条件に合うワークフローがありません'}</p>
            {all.length === 0 && (
              <Link href={`${listBase}/new`} className={cn(buttonVariants({ variant: 'outline' }), 'mt-4')}>
                最初のワークフローを作る
              </Link>
            )}
          </div>
        ) : (
          <>
          {/* PC: 表 */}
          <div className="hidden overflow-x-auto rounded-lg border md:block">
            <table className="w-full min-w-[720px] text-sm" data-testid="workflow-table">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="w-10 px-2 py-2.5" aria-label="☆" />
                  <th className="px-3 py-2.5 font-medium">ワークフローの名前</th>
                  <th className="px-3 py-2.5 font-medium">種類</th>
                  <th className="px-3 py-2.5 font-medium">使う部署</th>
                  <th className="px-3 py-2.5 text-center font-medium">ステップ</th>
                  <th className="px-3 py-2.5 font-medium">状態</th>
                  <th className="px-3 py-2.5 font-medium">最後に直した日</th>
                  <th className="px-3 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <WorkflowListRow key={r.id} slug={slug} row={r} editHref={`${listBase}/${r.id}`} />
                ))}
              </tbody>
            </table>
          </div>

          {/* スマホ: 1件ずつのカード */}
          <div className="space-y-3 md:hidden" data-testid="workflow-cards">
            {rows.map((r) => (
              <WorkflowListCard key={r.id} slug={slug} row={r} editHref={`${listBase}/${r.id}`} />
            ))}
          </div>
          </>
        )}
      </div>
    </PatrolLayout>
  )
}
