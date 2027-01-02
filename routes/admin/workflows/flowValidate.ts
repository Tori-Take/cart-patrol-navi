// 承認の流れの入力の決まり（画面とサーバーの両方で使う） v3.0.0

export type FlowStepInput = {
  step_name:     string
  step_type:     'review' | 'comment' | 'notify' | 'final_approve' | 'view'
  assignee_kind: 'role' | 'user' | 'dept_head' | 'patroller'
  role_id:       string | null
  user_id:       string | null
  department_id: string | null
  dept_scope:    'org' | 'same' | 'same_or_above'
  approval_mode: 'any' | 'all'
  remand_to:     'patroller' | 'previous'
  parallel:      boolean          // 前のステップと同時に回す
}

export type FlowInput = {
  name:                string
  description:         string | null
  flow_kind:           'approval' | 'circulation'
  department_id:       string | null
  include_child_depts: boolean
  state:               'draft' | 'active' | 'inactive'
  steps:               FlowStepInput[]
}

const APPROVAL_TYPES = ['review', 'comment', 'notify', 'final_approve'] as const
const CIRCULATION_TYPES = ['view', 'notify'] as const

/** 入力を確かめる（画面でも同じ決まりで止めるが、サーバーでも必ず見る） */
export function validateFlowInput(input: FlowInput): string | null {
  if (!input.name?.trim()) return 'ワークフローの名前を入力してください'
  if (!['approval', 'circulation'].includes(input.flow_kind)) return '種類が正しくありません'
  if (!['draft', 'active', 'inactive'].includes(input.state)) return '状態が正しくありません'
  if (input.state !== 'draft' && input.steps.length === 0) return 'ステップを1つ以上入れてください（作りかけは下書きで保存できます）'
  const allowed: readonly string[] = input.flow_kind === 'circulation' ? CIRCULATION_TYPES : APPROVAL_TYPES
  let order = 0
  const orders: number[] = []
  for (const [i, st] of input.steps.entries()) {
    const n = i + 1
    if (!st.step_name?.trim()) return `${n}番目のステップの名前を入力してください`
    if (!allowed.includes(st.step_type)) {
      return input.flow_kind === 'circulation'
        ? `${n}番目のステップ：回付のワークフローでは「確認」か「お知らせだけ」を選んでください`
        : `${n}番目のステップ：承認のワークフローでは、回付の「確認」は使えません`
    }
    if (!['role', 'user', 'dept_head', 'patroller'].includes(st.assignee_kind)) return `${n}番目のステップの担当が正しくありません`
    if (st.assignee_kind === 'role' && !st.role_id) return `${n}番目のステップ「${st.step_name}」の担当を決めてください`
    if (st.assignee_kind === 'user' && !st.user_id) return `${n}番目のステップ「${st.step_name}」の担当を決めてください`
    if (!['org', 'same', 'same_or_above'].includes(st.dept_scope)) return '担当の範囲が正しくありません'
    if (!['any', 'all'].includes(st.approval_mode)) return '何人要るかが正しくありません'
    if (!['patroller', 'previous'].includes(st.remand_to)) return '差し戻し先が正しくありません'
    order = st.parallel && i > 0 ? order : order + 1
    orders.push(order)
  }
  const last = orders.length > 0 ? Math.max(...orders) : 0
  for (const [i, st] of input.steps.entries()) {
    if (st.step_type === 'final_approve' && orders[i] !== last) {
      return '最終承認は最後のステップにだけ置けます'
    }
  }
  return null
}

