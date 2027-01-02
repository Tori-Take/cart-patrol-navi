'use client'

// 新しいパトロールを始める画面（v3.0.0）
//   ① チェックリストを選ぶ（☆が先頭）
//   ② 基本情報と承認の流れ: 流れはパトロール者の部署で自動で選ばれ、候補が2つ以上のときだけ選べる。
//      「この順で回ります」で、どのステップが誰に回るかを見せる。担当0人のステップは赤

import { useActionState, useMemo, useState, useEffect } from 'react'
import Link                    from 'next/link'
import { createPatrolSheetAction } from './actions'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../_ui/card'
import { Button } from '../../_ui/button'
import { Input }               from '../../_ui/input'
import { Label }               from '../../_ui/label'
import { cn }                  from '../../_ui/cn'
import { ArrowLeft, CheckCircle2, AlertTriangle, Star } from 'lucide-react'
import { AssigneePickerButton } from '../../_ui/AssigneePicker'
import { StarButton } from '../../_ui/StarButton'
import {
  flowsForDept, planRoute, emptySteps, stepNumberLabel,
  type OrgRules, type RuleStep, type PlannedStep,
} from '../../_helpers/assigneeRules'

export type FlowOption = {
  id:                  string
  name:                string
  description:         string | null
  sort_order:          number
  is_active:           boolean
  is_draft:            boolean
  flow_kind:           'approval' | 'circulation'
  department_id:       string | null
  include_child_depts: boolean
  steps:               RuleStep[]
  starred:             boolean
}

export type ChecklistOption = {
  id:          string
  name:        string
  description: string | null
  sort_order:  number
  starred:     boolean
}

type Step = 1 | 2

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮'

function circled(n: number): string {
  return CIRCLED[n - 1] ?? `${n}.`
}

const SITE_MANAGER_LABEL = '現場責任者'

export function NewPatrolClient({
  slug,
  org,
  flows,
  checklists,
  currentUserDeptId,
  currentUserId,
}: {
  slug:              string
  org:               OrgRules
  flows:             FlowOption[]
  checklists:        ChecklistOption[]
  currentUserDeptId: string | null
  currentUserId:     string
}) {
  const boundAction = createPatrolSheetAction.bind(null, slug)
  const [state, action, isPending] = useActionState(boundAction, {})

  const [currentStep, setCurrentStep] = useState<Step>(1)
  const [selectedChecklistId, setSelectedChecklistId] = useState('')
  const [patrollerId, setPatrollerId] = useState(currentUserId)
  const [siteName, setSiteName] = useState('')
  const [crewName, setCrewName] = useState('')
  const [crewNameDirty, setCrewNameDirty] = useState(false)
  // 「現場責任者」の役のステップだけ、1人に絞れる（step_order → user id）
  const [narrowTo, setNarrowTo] = useState<Record<number, string>>({})

  const deptName = useMemo(() => new Map(org.depts.map((d) => [d.id, d.name])), [org.depts])
  const users = useMemo(
    () => org.profiles.map((p) => ({
      id: p.id,
      department_id: p.department_id,
      display_name: p.department_id && deptName.get(p.department_id)
        ? `${p.display_name}（${deptName.get(p.department_id)}）`
        : p.display_name,
    })),
    [org.profiles, deptName],
  )
  const nameOf = (id: string) => org.profiles.find((p) => p.id === id)?.display_name ?? '—'

  const patrollerDeptId = org.profiles.find((p) => p.id === patrollerId)?.department_id ?? null

  // パトロール者の部署で使える流れ（近い順）。☆は同じ近さの中で先に
  const usableFlows = useMemo(() => {
    const near = flowsForDept(flows, patrollerDeptId, org.depts)
    const order = new Map(near.map((f, i) => [f.id, i]))
    return [...near].sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1
      return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
    })
  }, [flows, patrollerDeptId, org.depts])
  const closestFlowId = useMemo(() => flowsForDept(flows, patrollerDeptId, org.depts)[0]?.id ?? '', [flows, patrollerDeptId, org.depts])

  const [selectedWorkflowId, setSelectedWorkflowId] = useState('')
  // パトロール者が変わって、いま選んでいる流れが使えなくなったら、いちばん近い流れに戻す
  useEffect(() => {
    if (!usableFlows.some((f) => f.id === selectedWorkflowId)) {
      setSelectedWorkflowId(closestFlowId)
      setNarrowTo({})
    }
  }, [usableFlows, selectedWorkflowId, closestFlowId])

  const selectedFlow = flows.find((f) => f.id === selectedWorkflowId) ?? null
  const plan: PlannedStep[] = useMemo(() => {
    if (!selectedFlow) return []
    return planRoute(selectedFlow.steps, patrollerId, patrollerDeptId, org).map((p) => {
      const pick = narrowTo[p.step_order]
      return pick ? { ...p, candidate_ids: [pick], approval_mode: 'any' as const } : p
    })
  }, [selectedFlow, patrollerId, patrollerDeptId, org, narrowTo])
  const empties = emptySteps(plan)
  const orders = plan.map((p) => p.step_order)
  const siteManagerStep = plan.find((p) => p.role_label === SITE_MANAGER_LABEL)

  // 現場責任者の名前から「○○クルー」を自動で入れる（手で直す前だけ）
  useEffect(() => {
    if (crewNameDirty) return
    const id = siteManagerStep?.candidate_ids.length === 1 ? siteManagerStep.candidate_ids[0] : ''
    const base = id ? nameOf(id).replace(/[（(][^（()]*[)）]\s*$/, '').trim() : ''
    setCrewName(base ? `${base}クルー` : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteManagerStep?.candidate_ids.join(','), crewNameDirty])

  const sortedChecklists = [...checklists].sort((a, b) =>
    a.starred !== b.starred ? (a.starred ? -1 : 1) : a.sort_order - b.sort_order,
  )

  const base = `/org/${slug}/apps/patrol-navi/patrols`
  const isCirculation = selectedFlow?.flow_kind === 'circulation'
  const canSubmit = !!siteName.trim() && !!selectedFlow && empties.length === 0

  return (
    <div className="max-w-2xl p-4 sm:p-8">
      <Link
        href={base}
        className="mb-6 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        パトロール一覧に戻る
      </Link>

      <h1 className="mb-2 text-2xl font-bold">新規パトロール</h1>

      {/* ステッパー */}
      <div className="mb-8 flex items-center gap-2 text-sm">
        {[
          { n: 1, label: 'チェックリスト選択' },
          { n: 2, label: '基本情報とワークフロー' },
        ].map((s, i) => (
          <div key={s.n} className="flex items-center gap-2">
            {i > 0 && <span className="text-muted-foreground">›</span>}
            <div className={cn(
              'flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium',
              currentStep === s.n
                ? 'bg-primary text-primary-foreground'
                : currentStep > s.n
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-muted text-muted-foreground'
            )}>
              {currentStep > s.n ? <CheckCircle2 className="h-3 w-3" /> : <span>{s.n}</span>}
              {s.label}
            </div>
          </div>
        ))}
      </div>

      {state.error && (
        <div className="mb-6 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {state.error}
        </div>
      )}

      {/* ─── ① チェックリスト ─── */}
      {currentStep === 1 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">チェックリストを選ぶ</CardTitle>
            <CardDescription>☆を付けたものが上に出ます</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {sortedChecklists.length === 0 ? (
              <p className="text-sm text-muted-foreground">チェックリストがありません</p>
            ) : (
              sortedChecklists.map(t => (
                <div
                  key={t.id}
                  className={cn(
                    'flex items-start gap-2 rounded-lg border p-3 transition-colors',
                    selectedChecklistId === t.id ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                  )}
                >
                  <StarButton slug={slug} targetType="checklist" targetId={t.id} initial={t.starred} />
                  <label className="flex flex-1 cursor-pointer items-start gap-3 py-1">
                    <input
                      type="radio"
                      name="checklistTemplate"
                      value={t.id}
                      checked={selectedChecklistId === t.id}
                      onChange={() => { setSelectedChecklistId(t.id); setCurrentStep(2) }}
                      className="mt-0.5 accent-primary"
                    />
                    <div>
                      <p className="font-medium">{t.name}</p>
                      {t.description && <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>}
                    </div>
                  </label>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}

      {/* ─── ② 基本情報と承認の流れ ─── */}
      {currentStep === 2 && (
        <form action={action} className="space-y-4">
          <input type="hidden" name="checklistTemplateId" value={selectedChecklistId} />
          <input type="hidden" name="workflowTemplateId"  value={selectedWorkflowId} />
          <input type="hidden" name="patrollerId" value={patrollerId} />
          {Object.entries(narrowTo).map(([order, uid]) => (
            <input key={order} type="hidden" name={`assignee_${order}`} value={uid} />
          ))}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">基本情報</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label>パトロール者 <span className="text-destructive">*</span></Label>
                <AssigneePickerButton
                  value={patrollerId}
                  onChange={setPatrollerId}
                  departments={org.depts}
                  users={users}
                  currentUserDeptId={currentUserDeptId}
                  currentUserId={currentUserId}
                  valueMode="id"
                  showSentinel={false}
                  showRoles={false}
                  placeholder="パトロール者を選択"
                  storageKey="new-sheet-patroller"
                  disabled={isPending}
                />
                <p className="text-[11px] text-muted-foreground">
                  代理入力の場合は変更してください（ワークフローはパトロール者の部署で決まります）
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="patrolDate">実施日 <span className="text-destructive">*</span></Label>
                <Input
                  id="patrolDate"
                  name="patrolDate"
                  type="date"
                  required
                  disabled={isPending}
                  defaultValue={(() => {
                    const d = new Date()
                    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                  })()}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="siteName">現場名 <span className="text-destructive">*</span></Label>
                <Input
                  id="siteName"
                  name="siteName"
                  placeholder="例：○○市△△　00ア123"
                  required
                  disabled={isPending}
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  className="bg-amber-50 hover:bg-amber-100 focus:bg-background"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="crewName">
                  クルー名
                  <span className="ml-2 text-xs font-normal text-muted-foreground">任意</span>
                </Label>
                <Input
                  id="crewName"
                  name="crewName"
                  placeholder="例：○○クルー"
                  disabled={isPending}
                  value={crewName}
                  onChange={(e) => { setCrewName(e.target.value); setCrewNameDirty(true) }}
                  className="bg-amber-50 hover:bg-amber-100 focus:bg-background"
                />
              </div>
            </CardContent>
          </Card>

          {/* 承認の流れ */}
          <Card className={empties.length > 0 ? 'border-destructive/40' : undefined} data-testid="route-card">
            <CardHeader>
              <CardTitle className="text-base">{isCirculation ? 'ワークフロー（回付）' : 'ワークフロー（承認）'}</CardTitle>
              <CardDescription>
                {usableFlows.length === 0
                  ? 'パトロール者の部署で使えるワークフローがありません。管理者に知らせてください'
                  : usableFlows.length === 1
                  ? 'パトロール者の部署に合うワークフローを自動で選びました'
                  : 'パトロール者の部署に合うワークフローが2つ以上あります。使うワークフローを選んでください'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {usableFlows.length > 1 && (
                <div className="space-y-2">
                  {usableFlows.map((f) => (
                    <label
                      key={f.id}
                      className={cn(
                        'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm',
                        selectedWorkflowId === f.id ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
                      )}
                    >
                      <input
                        type="radio"
                        name="flowPick"
                        checked={selectedWorkflowId === f.id}
                        onChange={() => { setSelectedWorkflowId(f.id); setNarrowTo({}) }}
                        className="accent-primary"
                      />
                      {f.starred && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />}
                      <span className="font-medium">{f.name}</span>
                      <span className="ml-auto text-[11px] text-muted-foreground">
                        {f.flow_kind === 'circulation' ? '回付' : '承認'}
                        {f.id === closestFlowId && '・いちばん近い部署'}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {usableFlows.length === 1 && selectedFlow && (
                <p className="text-sm font-medium">{selectedFlow.name}</p>
              )}

              {plan.length > 0 && (
                <div className="space-y-1.5" data-testid="route-preview">
                  <p className="text-xs font-medium text-muted-foreground">
                    {isCirculation ? 'この順に回して確認してもらいます' : 'この順で回ります'}
                  </p>
                  <ol className="space-y-1.5">
                    {plan.map((p, i) => {
                      const n = stepNumberLabel(p.step_order, orders)
                      const parallel = i > 0 && plan[i - 1].step_order === p.step_order
                      const isEmpty = p.candidate_ids.length === 0 && p.step_type !== 'notify'
                      const people = p.candidate_ids.length === 0
                        ? '担当がいません'
                        : p.approval_mode === 'all'
                        ? `${p.candidate_ids.map(nameOf).join('・')}（全員）`
                        : p.candidate_ids.length === 1
                        ? nameOf(p.candidate_ids[0])
                        : `${nameOf(p.candidate_ids[0])}（または${p.candidate_ids.slice(1).map(nameOf).join('・')}）`
                      const isSiteManager = p.role_label === SITE_MANAGER_LABEL
                      const fullCands = isSiteManager && selectedFlow
                        ? planRoute(selectedFlow.steps, patrollerId, patrollerDeptId, org).find((x) => x.step_order === p.step_order)?.candidate_ids ?? []
                        : []
                      return (
                        <li
                          key={`${p.step_order}-${i}`}
                          className={cn(
                            'rounded-md border px-3 py-2 text-sm',
                            isEmpty ? 'border-destructive/50 bg-destructive/5' : 'bg-muted/20',
                          )}
                        >
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-medium">
                              {parallel ? '　同時に ' : `${circled(n)} `}{p.step_name}
                            </span>
                            {p.role_label && (
                              <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] text-violet-700">{p.role_label}</span>
                            )}
                            <span className={cn('text-xs', isEmpty ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                              {isEmpty && <AlertTriangle className="mr-0.5 inline h-3 w-3" />}
                              {people}
                            </span>
                          </div>
                          {isSiteManager && fullCands.length > 1 && (
                            <div className="mt-1.5 flex items-center gap-2 text-xs">
                              <span className="text-muted-foreground">1人に決める（任意）</span>
                              <select
                                value={narrowTo[p.step_order] ?? ''}
                                onChange={(e) => setNarrowTo((prev) => {
                                  const next = { ...prev }
                                  if (e.target.value) next[p.step_order] = e.target.value
                                  else delete next[p.step_order]
                                  return next
                                })}
                                className="h-7 rounded border bg-background px-2"
                              >
                                <option value="">決めない（誰か1人）</option>
                                {fullCands.map((c) => <option key={c} value={c}>{nameOf(c)}</option>)}
                              </select>
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ol>
                  {empties.length > 0 && (
                    <p className="text-xs font-medium text-destructive">
                      {empties.map((e) => `${circled(stepNumberLabel(e.step_order, orders))}ステップ目「${e.step_name}」`).join('・')}
                      の担当がいません。管理者に知らせてください（このままでは始められません）
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <div className="flex justify-between">
            <Button type="button" variant="outline" onClick={() => setCurrentStep(1)} disabled={isPending}>
              <ArrowLeft className="mr-1 h-4 w-4" />
              戻る
            </Button>
            <Button type="submit" disabled={isPending || !canSubmit}>
              {isPending ? '作成中...' : 'パトロール開始'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
