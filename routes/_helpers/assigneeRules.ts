// 承認の流れの決まり（純粋な関数だけ。画面でもサーバーでも使う）
//
// v3.0.0（docs/plan-workflow-builder.md）:
//   - ステップの担当は「押せる人の候補」の集まり（誰か1人／全員）
//   - 担当の決め方: 役（会社全体／提出者と同じ部署／同じか上の部署）・人を直接・部署の長・提出者本人
//   - 流れは提出者の部署で自動で決まる（いちばん近い部署の流れが先頭）
//   - 上の部署の長は、下の部署の人が担当のステップを代わりに押せる

export type AssigneeKind = 'role' | 'user' | 'dept_head' | 'patroller'
export type DeptScope    = 'org' | 'same' | 'same_or_above'
export type ApprovalMode = 'any' | 'all'
export type RemandTo     = 'patroller' | 'previous'
export type FlowKind     = 'approval' | 'circulation'

export type RuleDept    = { id: string; name: string; parent_id: string | null }
export type RuleProfile = {
  id:                    string
  display_name:          string
  department_id:         string | null
  managed_department_id: string | null
}
export type RuleRole    = { id: string; label: string; key?: string }
export type RuleBinding = { role_id: string; user_id: string }

export type RuleStep = {
  step_order:     number
  step_name:      string
  step_type:      string
  assignee_kind:  AssigneeKind
  role_id:        string | null
  user_id:        string | null
  department_id:  string | null
  dept_scope:     DeptScope
  approval_mode:  ApprovalMode
  remand_to:      RemandTo
  // 旧い行（v2.x）の名残。role_id が空のときだけ役の名前で探す
  assignee_role_label?: string | null
}

export type OrgRules = {
  depts:    RuleDept[]
  profiles: RuleProfile[]   // 在籍（active）の人だけ
  roles:    RuleRole[]
  bindings: RuleBinding[]
}

/** 部署の祖先（自分は含まない・近い順） */
export function deptAncestors(deptId: string | null, depts: RuleDept[]): string[] {
  if (!deptId) return []
  const byId = new Map(depts.map((d) => [d.id, d]))
  const out: string[] = []
  const seen = new Set<string>([deptId])
  let cur = byId.get(deptId)?.parent_id ?? null
  while (cur && !seen.has(cur)) {
    out.push(cur)
    seen.add(cur)
    cur = byId.get(cur)?.parent_id ?? null
  }
  return out
}

/** 役の番号（role_id が空なら役の名前で探す） */
function roleIdOf(step: RuleStep, roles: RuleRole[]): string | null {
  if (step.role_id) return step.role_id
  if (step.assignee_role_label) {
    return roles.find((r) => r.label === step.assignee_role_label)?.id ?? null
  }
  return null
}

/** 「パトロール者」役（提出者本人と同じ扱い）か */
export function isPatrollerRole(step: RuleStep, roles: RuleRole[]): boolean {
  if (step.assignee_kind === 'patroller') return true
  if (step.assignee_kind !== 'role') return false
  const rid = roleIdOf(step, roles)
  const role = roles.find((r) => r.id === rid)
  return role?.key === 'patroller'
}

/** そのステップを押せる人の候補（重複なし・在籍の人だけ） */
export function resolveCandidates(
  step: RuleStep,
  patrollerId: string,
  patrollerDeptId: string | null,
  org: OrgRules,
): string[] {
  const active = new Map(org.profiles.map((p) => [p.id, p]))
  if (isPatrollerRole(step, org.roles)) return [patrollerId]

  if (step.assignee_kind === 'user') {
    return step.user_id && active.has(step.user_id) ? [step.user_id] : []
  }

  if (step.assignee_kind === 'dept_head') {
    const deptId = step.department_id ?? patrollerDeptId
    if (!deptId) return []
    return org.profiles.filter((p) => p.managed_department_id === deptId).map((p) => p.id)
  }

  // 役
  const rid = roleIdOf(step, org.roles)
  if (!rid) return []
  const ids = Array.from(new Set(org.bindings.filter((b) => b.role_id === rid).map((b) => b.user_id)))
    .filter((id) => active.has(id))
  if (step.dept_scope === 'org') return ids
  if (!patrollerDeptId) return []
  const allowed = new Set<string>([patrollerDeptId])
  if (step.dept_scope === 'same_or_above') {
    for (const a of deptAncestors(patrollerDeptId, org.depts)) allowed.add(a)
  }
  return ids.filter((id) => {
    const d = active.get(id)?.department_id
    return !!d && allowed.has(d)
  })
}

/** 止めずに進むステップ（お知らせだけ）か */
export function isPassThrough(stepType: string): boolean {
  return stepType === 'notify'
}

export type PlannedStep = {
  step_order:    number
  step_name:     string
  step_type:     string
  candidate_ids: string[]
  approval_mode: ApprovalMode
  remand_to:     RemandTo
  role_label:    string | null
  user_name:     string | null
}

/** 流れのステップ全部の候補を決める（画面の「この順で回ります」・提出時の控えの元） */
export function planRoute(
  steps: RuleStep[],
  patrollerId: string,
  patrollerDeptId: string | null,
  org: OrgRules,
): PlannedStep[] {
  const roleLabel = (s: RuleStep) => {
    const rid = roleIdOf(s, org.roles)
    return org.roles.find((r) => r.id === rid)?.label ?? s.assignee_role_label ?? null
  }
  const userName = (s: RuleStep) =>
    s.assignee_kind === 'user' && s.user_id
      ? org.profiles.find((p) => p.id === s.user_id)?.display_name ?? null
      : null
  return [...steps]
    .sort((a, b) => a.step_order - b.step_order)
    .map((s) => ({
      step_order:    s.step_order,
      step_name:     s.step_name,
      step_type:     s.step_type,
      candidate_ids: resolveCandidates(s, patrollerId, patrollerDeptId, org),
      approval_mode: s.approval_mode,
      remand_to:     s.remand_to,
      role_label:    roleLabel(s),
      user_name:     userName(s),
    }))
}

/** 担当が0人のステップ（お知らせだけのステップは数えない） */
export function emptySteps(plan: PlannedStep[]): PlannedStep[] {
  return plan.filter((p) => !isPassThrough(p.step_type) && p.candidate_ids.length === 0)
}

/** ステップの番号（画面表示の「①ステップ目」用）。同時に回るものは同じ番号 */
export function stepNumberLabel(order: number, orders: number[]): number {
  const uniq = Array.from(new Set(orders)).sort((a, b) => a - b)
  return uniq.indexOf(order) + 1
}

export type FlowCandidate = {
  id:                  string
  department_id:       string | null
  include_child_depts: boolean
  is_active:           boolean
  is_draft:            boolean
  sort_order:          number
}

/**
 * 提出者の部署で使える流れ（近い順）。
 *   - 下書き・使わないは出さない
 *   - 部署が空の流れ（会社全体）は誰でも使える（いちばん遠い扱い）
 *   - 部署つきの流れは、提出者の部署そのもの、または「下の部署も」の上の部署
 */
export function flowsForDept<T extends FlowCandidate>(
  flows: T[],
  patrollerDeptId: string | null,
  depts: RuleDept[],
): T[] {
  const chain = patrollerDeptId ? [patrollerDeptId, ...deptAncestors(patrollerDeptId, depts)] : []
  const distance = (f: T): number | null => {
    if (!f.department_id) return 1000
    const i = chain.indexOf(f.department_id)
    if (i < 0) return null
    if (i > 0 && !f.include_child_depts) return null
    return i
  }
  return flows
    .filter((f) => f.is_active && !f.is_draft)
    .map((f) => ({ f, d: distance(f) }))
    .filter((x): x is { f: T; d: number } => x.d !== null)
    .sort((a, b) => a.d - b.d || a.f.sort_order - b.f.sort_order)
    .map((x) => x.f)
}

/**
 * 代わりに押せるか: 押す人が部署の長をしている部署が、候補の誰かの所属部署の「上の部署」なら代われる。
 * 戻り値は「誰の代わりか」（候補の1人）。代われなければ null
 */
export function proxyTarget(
  actorManagedDeptId: string | null,
  candidateIds: string[],
  org: Pick<OrgRules, 'profiles' | 'depts'>,
): string | null {
  if (!actorManagedDeptId) return null
  for (const cid of candidateIds) {
    const dept = org.profiles.find((p) => p.id === cid)?.department_id ?? null
    if (!dept) continue
    if (deptAncestors(dept, org.depts).includes(actorManagedDeptId)) return cid
  }
  return null
}

export type SheetStepLike = {
  step_order:    number
  status:        string
  candidate_ids?: string[] | null
  assignee_id:    string | null
}

/**
 * いまこの人がこのステップを押せるか。
 *   - 記録が進行中・いまのステップ・まだ押されていない
 *   - 候補に入っている → 本人として
 *   - 上の部署の長 → 代わりとして（proxyFor に誰の代わりか）
 *   - 候補が空のステップは誰も押せない（v2.x の「誰でも押せる」はやめた）
 */
export function canActOnStep(
  actorId: string,
  actorManagedDeptId: string | null,
  sheet: { status: string; current_step: number },
  step: SheetStepLike,
  org: Pick<OrgRules, 'profiles' | 'depts'>,
): { ok: true; proxyFor: string | null } | { ok: false; reason: string } {
  if (sheet.status !== 'in_progress') return { ok: false, reason: '進行中ではありません' }
  if (step.step_order !== sheet.current_step) return { ok: false, reason: 'いまのステップではありません' }
  if (step.status !== 'pending') return { ok: false, reason: 'このステップは処理済みです' }
  const cands = candidatesOf(step)
  if (cands.includes(actorId)) return { ok: true, proxyFor: null }
  const target = proxyTarget(actorManagedDeptId, cands, org)
  if (target) return { ok: true, proxyFor: target }
  return { ok: false, reason: 'このステップの担当ではありません' }
}

/** 記録のステップの候補（v2.x の行は assignee_id だけ） */
export function candidatesOf(step: { candidate_ids?: string[] | null; assignee_id: string | null }): string[] {
  const c = step.candidate_ids ?? []
  if (c.length > 0) return c
  return step.assignee_id ? [step.assignee_id] : []
}
