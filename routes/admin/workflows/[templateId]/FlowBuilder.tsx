'use client'

// 承認の流れの組み立て画面（v3.0.0・docs/plan-workflow-builder.md 2-2）
//
//   左: 組織表 … 役の札・「提出者本人」「提出者の部署の長」の札・部署の木と人
//   右: 流れ   … 名前・種類（承認／回付）・使う部署、その下にステップのカード
//
//   ドラッグ＆ドロップ（ブラウザ標準。新しい部品は入れない）:
//     人 → その人を指名 / 役 → その役の人 / 部署 → その部署の長 / 空いた所 → 新しいステップ
//     カードをつかんで並べ替え（↑↓ボタンもある）
//   指（スマホ）では標準のドラッグが効かないので、カードの「担当を選ぶ」で選ぶ窓を出す
//
//   直している間は画面の中だけ。「保存」でまとめて保存（新しい流れは下書きでも保存できる）

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  ArrowDown, ArrowUp, Building2, Crown, GripVertical, Plus, Trash2, User, UserCheck, Users, X,
  AlertTriangle, Save, Eye,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '../../../_ui/card'
import { Button } from '../../../_ui/button'
import { Input } from '../../../_ui/input'
import { Label } from '../../../_ui/label'
import { cn } from '../../../_ui/cn'
import { saveWorkflowAction } from '../actions'
import { validateFlowInput, type FlowInput, type FlowStepInput } from '../flowValidate'
import {
  planRoute, emptySteps, deptAncestors, stepNumberLabel,
  type OrgRules, type RuleStep,
} from '../../../_helpers/assigneeRules'

export type BuilderStep = FlowStepInput & { key: string }
export type BuilderFlow = Omit<FlowInput, 'steps' | 'description'> & { description: string }

type Assignee = Pick<FlowStepInput, 'assignee_kind' | 'role_id' | 'user_id' | 'department_id'>

const DRAG_ASSIGNEE = 'application/x-patrol-assignee'
const DRAG_CARD     = 'application/x-patrol-card'
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮'
const circled = (n: number) => CIRCLED[n - 1] ?? `${n}.`
const PREVIEW_PATROLLER = '__preview_patroller__'

const TYPE_OPTIONS = {
  approval: [
    { v: 'review',        l: '承認（差し戻しあり）' },
    { v: 'comment',       l: 'コメント必須' },
    { v: 'notify',        l: 'お知らせだけ（止まらない）' },
    { v: 'final_approve', l: '最終承認' },
  ],
  circulation: [
    { v: 'view',   l: '確認（「確認しました」で次へ）' },
    { v: 'notify', l: 'お知らせだけ（止まらない）' },
  ],
} as const

let keySeq = 0
const newKey = () => `new-${Date.now()}-${keySeq++}`

export function FlowBuilder({
  slug, templateId, initialFlow, initialSteps, org,
}: {
  slug:         string
  templateId:   string | null
  initialFlow:  BuilderFlow
  initialSteps: BuilderStep[]
  org:          OrgRules
}) {
  const router = useRouter()
  const [flow, setFlow] = useState<BuilderFlow>(initialFlow)
  const [steps, setSteps] = useState<BuilderStep[]>(initialSteps)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pickerFor, setPickerFor] = useState<number | 'new' | null>(null)
  const [dragOver, setDragOver] = useState<number | 'end' | null>(null)
  const [previewDept, setPreviewDept] = useState<string>(initialFlow.department_id ?? org.depts[0]?.id ?? '')
  const [saving, startSave] = useTransition()

  const deptName = useMemo(() => new Map(org.depts.map((d) => [d.id, d.name])), [org.depts])
  const roleLabel = useMemo(() => new Map(org.roles.map((r) => [r.id, r.label])), [org.roles])
  const personName = useMemo(() => new Map(org.profiles.map((p) => [p.id, p.display_name])), [org.profiles])

  // 直したまま閉じようとしたら確かめる
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  const touch = () => { setDirty(true); setNotice(null) }
  const updateFlow = (patch: Partial<BuilderFlow>) => { setFlow((f) => ({ ...f, ...patch })); touch() }
  const updateStep = (i: number, patch: Partial<BuilderStep>) => {
    setSteps((arr) => arr.map((s, j) => (j === i ? { ...s, ...patch } : s)))
    touch()
  }

  const isCirc = flow.flow_kind === 'circulation'

  // 種類を変えたら、ステップの種類もそろえる
  const changeKind = (kind: 'approval' | 'circulation') => {
    setFlow((f) => ({ ...f, flow_kind: kind }))
    setSteps((arr) => arr.map((s) => ({
      ...s,
      step_type: kind === 'circulation'
        ? (s.step_type === 'notify' ? 'notify' : 'view')
        : (s.step_type === 'view' ? 'review' : s.step_type),
      remand_to: kind === 'circulation' ? 'patroller' : s.remand_to,
    })))
    touch()
  }

  const assigneeLabel = (a: Assignee & { dept_scope?: string }): string => {
    switch (a.assignee_kind) {
      case 'patroller': return '提出者本人'
      case 'user':      return a.user_id ? `${personName.get(a.user_id) ?? '（いない人）'}さん` : '（未設定）'
      case 'dept_head': return a.department_id ? `${deptName.get(a.department_id) ?? '（消えた部署）'}の長` : '提出者の部署の長'
      case 'role': {
        if (!a.role_id) return '（未設定）'
        const scope = a.dept_scope === 'same' ? '・提出者と同じ部署' : a.dept_scope === 'same_or_above' ? '・同じか上の部署' : ''
        return `役「${roleLabel.get(a.role_id) ?? '（消えた役）'}」${scope}`
      }
    }
  }

  const defaultName = (a: Assignee): string => {
    const suffix = isCirc ? 'が確認' : 'の承認'
    switch (a.assignee_kind) {
      case 'patroller': return `提出者${suffix}`
      case 'user':      return `${personName.get(a.user_id ?? '') ?? '担当'}${suffix}`
      case 'dept_head': return `${a.department_id ? deptName.get(a.department_id) ?? '' : '部署'}の長${suffix}`
      case 'role':      return `${roleLabel.get(a.role_id ?? '') ?? '担当'}${suffix}`
    }
  }

  const newStep = (a: Assignee): BuilderStep => ({
    key:           newKey(),
    step_name:     defaultName(a),
    step_type:     isCirc ? 'view' : 'review',
    assignee_kind: a.assignee_kind,
    role_id:       a.role_id ?? null,
    user_id:       a.user_id ?? null,
    department_id: a.department_id ?? null,
    dept_scope:    'org',
    approval_mode: 'any',
    remand_to:     'patroller',
    parallel:      false,
  })

  const applyAssignee = (target: number | 'new', a: Assignee) => {
    if (target === 'new') {
      setSteps((arr) => {
        // 最終承認の後ろには足せないので、最終承認の前に入れる
        const lastFinal = arr.findIndex((s) => s.step_type === 'final_approve')
        if (lastFinal >= 0) return [...arr.slice(0, lastFinal), newStep(a), ...arr.slice(lastFinal)]
        return [...arr, newStep(a)]
      })
      touch()
    } else {
      updateStep(target, {
        assignee_kind: a.assignee_kind,
        role_id:       a.role_id ?? null,
        user_id:       a.user_id ?? null,
        department_id: a.department_id ?? null,
      })
    }
  }

  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return
    setSteps((arr) => {
      const next = [...arr]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      if (next[0]) next[0] = { ...next[0], parallel: false }
      return next
    })
    touch()
  }

  const remove = (i: number) => {
    setSteps((arr) => {
      const next = arr.filter((_, j) => j !== i)
      if (next[0]) next[0] = { ...next[0], parallel: false }
      return next
    })
    touch()
  }

  // ─── ドラッグ＆ドロップ ─────────────────────────────
  const startAssigneeDrag = (e: React.DragEvent, a: Assignee) => {
    e.dataTransfer.setData(DRAG_ASSIGNEE, JSON.stringify(a))
    e.dataTransfer.setData('text/plain', defaultName(a))
    e.dataTransfer.effectAllowed = 'copy'
  }
  const onDropAt = (e: React.DragEvent, target: number | 'end') => {
    e.preventDefault()
    setDragOver(null)
    const a = e.dataTransfer.getData(DRAG_ASSIGNEE)
    if (a) {
      applyAssignee(target === 'end' ? 'new' : target, JSON.parse(a) as Assignee)
      return
    }
    const card = e.dataTransfer.getData(DRAG_CARD)
    if (card !== '') {
      const from = Number(card)
      move(from, target === 'end' ? steps.length - 1 : target)
    }
  }
  const allowDrop = (e: React.DragEvent, target: number | 'end') => {
    const types = Array.from(e.dataTransfer.types)
    if (types.includes(DRAG_ASSIGNEE) || types.includes(DRAG_CARD)) {
      e.preventDefault()
      if (dragOver !== target) setDragOver(target)
    }
  }

  // ─── 試しに見る ─────────────────────────────────────
  const ruleSteps: RuleStep[] = useMemo(() => {
    let order = 0
    return steps.map((s, i) => {
      order = s.parallel && i > 0 ? order : order + 1
      return { ...s, step_order: order }
    })
  }, [steps])
  const previewOrg: OrgRules = useMemo(() => ({
    ...org,
    profiles: [...org.profiles, { id: PREVIEW_PATROLLER, display_name: '提出者本人', department_id: previewDept || null, managed_department_id: null }],
  }), [org, previewDept])
  const preview = useMemo(
    () => planRoute(ruleSteps, PREVIEW_PATROLLER, previewDept || null, previewOrg),
    [ruleSteps, previewDept, previewOrg],
  )
  const previewName = (id: string) => (id === PREVIEW_PATROLLER ? '提出者本人' : personName.get(id) ?? '—')

  // 使う部署（と下の部署）ごとに、担当0人のステップがないか
  const scopeDepts = useMemo(() => {
    if (!flow.department_id) return org.depts
    return org.depts.filter((d) =>
      d.id === flow.department_id || (flow.include_child_depts && deptAncestors(d.id, org.depts).includes(flow.department_id!)),
    )
  }, [flow.department_id, flow.include_child_depts, org.depts])
  const warnings = useMemo(() => {
    const out: string[] = []
    for (const d of scopeDepts) {
      const plan = planRoute(ruleSteps, PREVIEW_PATROLLER, d.id, { ...previewOrg, profiles: previewOrg.profiles.map((p) => p.id === PREVIEW_PATROLLER ? { ...p, department_id: d.id } : p) })
      const empty = emptySteps(plan)
      if (empty.length > 0) {
        const orders = plan.map((p) => p.step_order)
        out.push(`${d.name}の人が出すと ${empty.map((e) => `${circled(stepNumberLabel(e.step_order, orders))}「${e.step_name}」`).join('・')} の担当がいません`)
      }
    }
    return out
  }, [scopeDepts, ruleSteps, previewOrg])

  // ─── 保存 ───────────────────────────────────────────
  const save = (state: FlowInput['state'], thenList: boolean) => {
    const input: FlowInput = {
      ...flow,
      description: flow.description || null,
      state,
      steps: steps.map(({ key: _key, ...s }) => s),
    }
    const bad = validateFlowInput(input)
    if (bad) { setError(bad); return }
    setError(null)
    startSave(async () => {
      const res = await saveWorkflowAction(slug, templateId, input)
      if (res.error) { setError(res.error); return }
      setDirty(false)
      setFlow((f) => ({ ...f, state }))
      if (thenList) {
        router.push(`/org/${slug}/apps/patrol-navi/admin/workflows`)
      } else if (!templateId && res.id) {
        router.replace(`/org/${slug}/apps/patrol-navi/admin/workflows/${res.id}`)
        setNotice('保存しました')
      } else {
        setNotice(warnings.length > 0 ? '保存しました（担当がいないステップがあります。下の注意を見てください）' : '保存しました')
        router.refresh()
      }
    })
  }

  const stepOrders = ruleSteps.map((s) => s.step_order)

  // 保存のボタンと知らせは、画面の上と（スマホでは）いちばん下の両方に出す
  const saveButtons = (idSuffix: '' | '-bottom') => (
    <>
      {dirty && <span className="text-xs text-amber-700">まだ保存していない直しがあります</span>}
      {flow.state === 'draft' ? (
        <>
          <Button variant="outline" disabled={saving} onClick={() => save('draft', false)} data-testid={`save-draft${idSuffix}`}>
            <Save className="h-4 w-4" />下書きで保存
          </Button>
          <Button disabled={saving} onClick={() => save('active', true)} data-testid={`save-active${idSuffix}`}>
            保存して使う
          </Button>
        </>
      ) : (
        <>
          <Button variant="outline" disabled={saving} onClick={() => save(flow.state, false)} data-testid={`save${idSuffix}`}>
            <Save className="h-4 w-4" />保存
          </Button>
          <Button disabled={saving} onClick={() => save(flow.state, true)} data-testid={`save-close${idSuffix}`}>
            保存して一覧へ
          </Button>
        </>
      )}
    </>
  )
  const messages = (
    <>
      {error && (
        <div className="rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">{error}</div>
      )}
      {notice && (
        <div className="rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800" role="status">{notice}</div>
      )}
    </>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{templateId ? 'ワークフローを直す' : '新しいワークフロー'}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {saveButtons('')}
        </div>
      </div>

      {messages}

      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        {/* ─── 左：組織表 ─── */}
        <Card className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto" data-testid="org-panel">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">組織表</CardTitle>
            <p className="text-xs text-muted-foreground">
              <span className="hidden lg:inline">右のステップへドラッグして担当を決めます。空いた所へ落とすと新しいステップ</span>
              <span className="lg:hidden">ステップの「担当を選ぶ」から選べます</span>
            </p>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">役</p>
              <div className="flex flex-wrap gap-1.5">
                {org.roles.map((r) => (
                  <span
                    key={r.id}
                    draggable
                    onDragStart={(e) => startAssigneeDrag(e, { assignee_kind: 'role', role_id: r.id, user_id: null, department_id: null })}
                    className="cursor-grab rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs text-violet-800 active:cursor-grabbing"
                    data-testid={`chip-role-${r.label}`}
                  >
                    <Users className="mr-1 inline h-3 w-3" />{r.label}
                  </span>
                ))}
                {org.roles.length === 0 && <span className="text-xs text-muted-foreground">役がありません（管理メニュー→役割）</span>}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">提出者から決まる</p>
              <div className="flex flex-wrap gap-1.5">
                <span
                  draggable
                  onDragStart={(e) => startAssigneeDrag(e, { assignee_kind: 'patroller', role_id: null, user_id: null, department_id: null })}
                  className="cursor-grab rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs text-emerald-800"
                >
                  <UserCheck className="mr-1 inline h-3 w-3" />提出者本人
                </span>
                <span
                  draggable
                  onDragStart={(e) => startAssigneeDrag(e, { assignee_kind: 'dept_head', role_id: null, user_id: null, department_id: null })}
                  className="cursor-grab rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-800"
                  data-testid="chip-patroller-dept-head"
                >
                  <Crown className="mr-1 inline h-3 w-3" />提出者の部署の長
                </span>
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">部署と人</p>
              <DeptTree
                org={org}
                onDragDept={(e, id) => startAssigneeDrag(e, { assignee_kind: 'dept_head', role_id: null, user_id: null, department_id: id })}
                onDragUser={(e, id) => startAssigneeDrag(e, { assignee_kind: 'user', role_id: null, user_id: id, department_id: null })}
              />
            </div>
          </CardContent>
        </Card>

        {/* ─── 右：流れ ─── */}
        <div className="space-y-4">
          <Card>
            <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="flow-name">ワークフローの名前 <span className="text-destructive">*</span></Label>
                <Input id="flow-name" value={flow.name} onChange={(e) => updateFlow({ name: e.target.value })} placeholder="例：営業所用：支店までの4ステップ" />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="flow-desc">説明（任意）</Label>
                <Input id="flow-desc" value={flow.description} onChange={(e) => updateFlow({ description: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>種類</Label>
                <div className="flex gap-2" role="radiogroup">
                  {([['approval', '承認', '承認・差し戻しがある'], ['circulation', '回付', '回して確認してもらうだけ']] as const).map(([v, l, d]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={flow.flow_kind === v}
                      onClick={() => changeKind(v)}
                      className={cn(
                        'flex-1 rounded-lg border px-3 py-2 text-left text-sm',
                        flow.flow_kind === v ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
                      )}
                    >
                      <span className="font-medium">{l}</span>
                      <span className="block text-[11px] text-muted-foreground">{d}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="flow-dept">使う部署</Label>
                <select
                  id="flow-dept"
                  value={flow.department_id ?? ''}
                  onChange={(e) => updateFlow({ department_id: e.target.value || null })}
                  className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                >
                  <option value="">会社全体（誰でも使える）</option>
                  {org.depts.map((d) => (
                    <option key={d.id} value={d.id}>{'　'.repeat(deptAncestors(d.id, org.depts).length)}{d.name}</option>
                  ))}
                </select>
                {flow.department_id && (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={flow.include_child_depts}
                      onChange={(e) => updateFlow({ include_child_depts: e.target.checked })}
                    />
                    下の部署の人も使う
                  </label>
                )}
              </div>
              {flow.state !== 'draft' && (
                <div className="space-y-1.5">
                  <Label htmlFor="flow-state">状態</Label>
                  <select
                    id="flow-state"
                    value={flow.state}
                    onChange={(e) => updateFlow({ state: e.target.value as FlowInput['state'] })}
                    className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                  >
                    <option value="active">使う</option>
                    <option value="inactive">使わない（パトロールを始めるときに出ない）</option>
                  </select>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ステップのカード */}
          <div className="space-y-2" data-testid="step-list">
            {steps.length === 0 && (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                ステップがまだありません。左の組織表から落とすか、下の「＋ ステップを追加」を押してください
              </p>
            )}
            {steps.map((s, i) => {
              const n = stepNumberLabel(ruleSteps[i].step_order, stepOrders)
              const canMulti = s.assignee_kind === 'role' || s.assignee_kind === 'dept_head'
              const stepLabel = s.parallel ? '同時に' : `${circled(n)}ステップ`
              const moveButtons = (size: 'icon-xs' | 'icon-lg') => (
                <>
                  <Button variant="ghost" size={size} onClick={() => move(i, i - 1)} disabled={i === 0} aria-label="上へ"><ArrowUp /></Button>
                  <Button variant="ghost" size={size} onClick={() => move(i, i + 1)} disabled={i === steps.length - 1} aria-label="下へ"><ArrowDown /></Button>
                  <Button variant="ghost" size={size} onClick={() => remove(i)} aria-label="削除" className="text-destructive"><Trash2 /></Button>
                </>
              )
              return (
                <div
                  key={s.key}
                  onDragOver={(e) => allowDrop(e, i)}
                  onDragLeave={() => setDragOver(null)}
                  onDrop={(e) => onDropAt(e, i)}
                  className={cn(
                    'rounded-lg border bg-background p-3 shadow-sm transition-colors',
                    s.parallel && 'ml-6 border-l-4 border-l-sky-300',
                    dragOver === i && 'border-primary bg-primary/5 ring-2 ring-primary/30',
                  )}
                  data-testid="step-card"
                >
                  {/* スマホ: 番号と並べ替えのボタンを上の段に置き、下の欄にカードの幅を全部使う */}
                  <div className="mb-2 flex items-center justify-between md:hidden">
                    <span className="text-sm font-bold text-primary">{stepLabel}</span>
                    <div className="flex gap-1">{moveButtons('icon-lg')}</div>
                  </div>
                  <div className="flex items-start gap-2">
                    <span
                      draggable
                      onDragStart={(e) => { e.dataTransfer.setData(DRAG_CARD, String(i)); e.dataTransfer.effectAllowed = 'move' }}
                      className="mt-1 hidden cursor-grab text-muted-foreground sm:block"
                      title="つかんで並べ替え"
                    >
                      <GripVertical className="h-4 w-4" />
                    </span>
                    <span className="mt-1 hidden w-20 shrink-0 whitespace-nowrap text-sm font-bold text-primary md:block">
                      {stepLabel}
                    </span>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="grid grid-cols-1 flex-wrap gap-2 md:flex">
                        <Input
                          value={s.step_name}
                          onChange={(e) => updateStep(i, { step_name: e.target.value })}
                          className="h-8 min-w-[12rem] flex-1"
                          aria-label={`${i + 1}番目のステップの名前`}
                        />
                        <select
                          value={s.step_type}
                          onChange={(e) => updateStep(i, { step_type: e.target.value as FlowStepInput['step_type'] })}
                          className="h-8 rounded-md border bg-background px-2 text-sm"
                          aria-label="ステップの種類"
                        >
                          {TYPE_OPTIONS[flow.flow_kind].map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-xs text-muted-foreground">このステップの担当</span>
                        <span className={cn(
                          'rounded px-2 py-0.5 text-xs font-medium',
                          (s.assignee_kind === 'role' && !s.role_id) || (s.assignee_kind === 'user' && !s.user_id)
                            ? 'bg-destructive/10 text-destructive' : 'bg-muted',
                        )} data-testid="step-assignee">
                          {assigneeLabel(s)}
                        </span>
                        <Button variant="outline" size="xs" onClick={() => setPickerFor(i)}>担当を選ぶ</Button>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
                        {s.assignee_kind === 'role' && (
                          <label className="flex items-center gap-1">
                            どこの人から
                            <select
                              value={s.dept_scope}
                              onChange={(e) => updateStep(i, { dept_scope: e.target.value as FlowStepInput['dept_scope'] })}
                              className="h-7 rounded border bg-background px-1"
                            >
                              <option value="org">会社全体</option>
                              <option value="same">提出者と同じ部署</option>
                              <option value="same_or_above">提出者と同じか上の部署</option>
                            </select>
                          </label>
                        )}
                        {canMulti && (
                          <label className="flex items-center gap-1">
                            何人要るか
                            <select
                              value={s.approval_mode}
                              onChange={(e) => updateStep(i, { approval_mode: e.target.value as FlowStepInput['approval_mode'] })}
                              className="h-7 rounded border bg-background px-1"
                            >
                              <option value="any">誰か1人でよい</option>
                              <option value="all">全員が必要</option>
                            </select>
                          </label>
                        )}
                        {!isCirc && s.step_type !== 'notify' && (
                          <label className="flex items-center gap-1">
                            差し戻し先
                            <select
                              value={s.remand_to}
                              onChange={(e) => updateStep(i, { remand_to: e.target.value as FlowStepInput['remand_to'] })}
                              className="h-7 rounded border bg-background px-1"
                            >
                              <option value="patroller">提出者へ（最初から）</option>
                              <option value="previous">1つ前のステップへ</option>
                            </select>
                          </label>
                        )}
                        {i > 0 && (
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={s.parallel}
                              onChange={(e) => updateStep(i, { parallel: e.target.checked })}
                            />
                            前のステップと同時に回す
                          </label>
                        )}
                      </div>
                    </div>
                    <div className="hidden shrink-0 flex-col gap-1 md:flex">{moveButtons('icon-xs')}</div>
                  </div>
                </div>
              )
            })}

            <div
              onDragOver={(e) => allowDrop(e, 'end')}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => onDropAt(e, 'end')}
              className={cn(
                'flex items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 text-sm text-muted-foreground',
                dragOver === 'end' && 'border-primary bg-primary/5 text-primary',
              )}
              data-testid="drop-new"
            >
              <span className="hidden lg:inline">ここへ落とすと新しいステップ</span>
              <span className="hidden lg:inline">／</span>
              <Button variant="outline" size="sm" onClick={() => setPickerFor('new')} data-testid="add-step">
                <Plus className="h-4 w-4" />ステップを追加
              </Button>
            </div>
          </div>

          {/* 試しに見る */}
          <Card data-testid="preview">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base"><Eye className="h-4 w-4" />試しに見る</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <label className="flex flex-wrap items-center gap-2">
                <select
                  value={previewDept}
                  onChange={(e) => setPreviewDept(e.target.value)}
                  className="h-8 rounded-md border bg-background px-2"
                  aria-label="試しに見る部署"
                >
                  {org.depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                の人が出すと
              </label>
              {preview.length === 0 ? (
                <p className="text-muted-foreground">ステップがありません</p>
              ) : (
                <ol className="space-y-1">
                  {preview.map((p, i) => {
                    const empty = p.candidate_ids.length === 0 && p.step_type !== 'notify'
                    const parallel = i > 0 && preview[i - 1].step_order === p.step_order
                    return (
                      <li key={i} className={cn('rounded px-2 py-1', empty && 'bg-destructive/10 text-destructive')}>
                        <span className="font-medium">{parallel ? '　同時に' : circled(stepNumberLabel(p.step_order, stepOrders))}</span>{' '}
                        {p.step_name}：
                        {empty ? (
                          <span className="font-medium"><AlertTriangle className="mr-0.5 inline h-3 w-3" />担当がいません</span>
                        ) : p.approval_mode === 'all' ? (
                          `${p.candidate_ids.map(previewName).join('・')}（全員）`
                        ) : p.candidate_ids.length === 1 ? (
                          previewName(p.candidate_ids[0])
                        ) : (
                          `${previewName(p.candidate_ids[0])}（または${p.candidate_ids.slice(1).map(previewName).join('・')}）`
                        )}
                      </li>
                    )
                  })}
                </ol>
              )}
              {warnings.length > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800" data-testid="preview-warnings">
                  <p className="mb-1 font-medium">注意（保存はできます）</p>
                  <ul className="list-disc space-y-0.5 pl-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                上の部署の長は、下の部署の人が担当のステップを代わりに押せます（記録に「代わり」と残ります）
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* スマホ: ステップを作り終えた所からも保存できるように、下にも出す */}
      <div className="space-y-3 md:hidden" data-testid="save-area-bottom">
        {messages}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {saveButtons('-bottom')}
        </div>
      </div>

      {pickerFor !== null && (
        <AssigneePicker
          org={org}
          title={pickerFor === 'new' ? '新しいステップの担当を選ぶ' : 'このステップの担当を選ぶ'}
          onClose={() => setPickerFor(null)}
          onPick={(a) => { applyAssignee(pickerFor, a); setPickerFor(null) }}
        />
      )}
    </div>
  )
}

// ─── 部署の木と人（ドラッグの元） ──────────────────────────────
function DeptTree({
  org, onDragDept, onDragUser,
}: {
  org: OrgRules
  onDragDept: (e: React.DragEvent, id: string) => void
  onDragUser: (e: React.DragEvent, id: string) => void
}) {
  const children = (parent: string | null) => org.depts.filter((d) => (d.parent_id ?? null) === parent)
  const roots = org.depts.filter((d) => !d.parent_id || !org.depts.some((x) => x.id === d.parent_id))
  const render = (d: OrgRules['depts'][number], depth: number): React.ReactNode => {
    const people = org.profiles.filter((p) => p.department_id === d.id)
    return (
      <li key={d.id}>
        <div
          draggable
          onDragStart={(e) => onDragDept(e, d.id)}
          className="flex cursor-grab items-center gap-1 rounded px-1 py-0.5 font-medium hover:bg-muted"
          style={{ paddingLeft: depth * 12 + 4 }}
          title="ステップへ落とすと、この部署の長が担当"
          data-testid={`tree-dept-${d.name}`}
        >
          <Building2 className="h-3.5 w-3.5 text-muted-foreground" />{d.name}
        </div>
        <ul>
          {people.map((p) => (
            <li
              key={p.id}
              draggable
              onDragStart={(e) => onDragUser(e, p.id)}
              className="flex cursor-grab items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-muted"
              style={{ paddingLeft: depth * 12 + 22 }}
              data-testid={`tree-user-${p.display_name}`}
            >
              {p.managed_department_id === d.id ? <Crown className="h-3 w-3 text-amber-600" /> : <User className="h-3 w-3 text-muted-foreground" />}
              {p.display_name}
            </li>
          ))}
          {children(d.id).map((c) => render(c, depth + 1))}
        </ul>
      </li>
    )
  }
  const noDept = org.profiles.filter((p) => !p.department_id)
  return (
    <ul className="space-y-0.5">
      {roots.map((d) => render(d, 0))}
      {noDept.length > 0 && (
        <li>
          <div className="px-1 py-0.5 text-xs text-muted-foreground">部署なし</div>
          <ul>
            {noDept.map((p) => (
              <li key={p.id} draggable onDragStart={(e) => onDragUser(e, p.id)} className="flex cursor-grab items-center gap-1 rounded py-0.5 pl-5 text-xs hover:bg-muted">
                <User className="h-3 w-3 text-muted-foreground" />{p.display_name}
              </li>
            ))}
          </ul>
        </li>
      )}
    </ul>
  )
}

// ─── 担当を選ぶ窓（スマホ・ボタンから）：役／人／部署／そのほか ─────────
function AssigneePicker({
  org, title, onClose, onPick,
}: {
  org: OrgRules
  title: string
  onClose: () => void
  onPick: (a: Assignee) => void
}) {
  const [tab, setTab] = useState<'role' | 'user' | 'dept' | 'other'>('role')
  const [q, setQ] = useState('')
  const deptName = new Map(org.depts.map((d) => [d.id, d.name]))
  const base = { role_id: null, user_id: null, department_id: null }
  const item = 'flex w-full items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-muted'
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="dialog" aria-label={title}>
      <div
        className="max-h-[85vh] w-full overflow-hidden rounded-t-2xl bg-background shadow-xl sm:max-w-md sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        data-testid="assignee-picker"
      >
        <div className="flex items-center justify-between border-b px-4 py-3">
          <p className="font-medium">{title}</p>
          <button type="button" onClick={onClose} aria-label="閉じる" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex border-b text-sm">
          {([['role', '役'], ['user', '人'], ['dept', '部署'], ['other', 'そのほか']] as const).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cn('flex-1 py-2.5', tab === k ? 'border-b-2 border-primary font-medium text-primary' : 'text-muted-foreground')}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="max-h-[60vh] space-y-1.5 overflow-y-auto p-3">
          {tab === 'role' && org.roles.map((r) => (
            <button key={r.id} type="button" className={item} onClick={() => onPick({ ...base, assignee_kind: 'role', role_id: r.id })}>
              <Users className="h-4 w-4 text-violet-600" />{r.label}
            </button>
          ))}
          {tab === 'user' && (
            <>
              <Input placeholder="名前でさがす" value={q} onChange={(e) => setQ(e.target.value)} className="mb-1" />
              {org.profiles.filter((p) => !q || p.display_name.includes(q)).map((p) => (
                <button key={p.id} type="button" className={item} onClick={() => onPick({ ...base, assignee_kind: 'user', user_id: p.id })}>
                  <User className="h-4 w-4 text-muted-foreground" />{p.display_name}
                  <span className="ml-auto text-xs text-muted-foreground">{p.department_id ? deptName.get(p.department_id) : ''}</span>
                </button>
              ))}
            </>
          )}
          {tab === 'dept' && org.depts.map((d) => (
            <button key={d.id} type="button" className={item} onClick={() => onPick({ ...base, assignee_kind: 'dept_head', department_id: d.id })}>
              <Building2 className="h-4 w-4 text-muted-foreground" />{d.name}の長
            </button>
          ))}
          {tab === 'other' && (
            <>
              <button type="button" className={item} onClick={() => onPick({ ...base, assignee_kind: 'patroller' })}>
                <UserCheck className="h-4 w-4 text-emerald-600" />提出者本人
              </button>
              <button type="button" className={item} onClick={() => onPick({ ...base, assignee_kind: 'dept_head' })}>
                <Crown className="h-4 w-4 text-amber-600" />提出者の部署の長
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
