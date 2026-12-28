// 承認の流れ（v3.0.0）の結合テスト：手元の開発DB（Docker の Supabase）に作り物の会社を作って確かめる
//
// 実行: 本体 AppHarbor のフォルダで（.env.local が手元の開発DBを指していること）
//   npx tsx --env-file=.env.local --require ./cartridges/_installed/patrol-navi/tests/stub-server-only.cjs \
//     --test cartridges/_installed/patrol-navi/tests/workflow.integration.test.ts
// 本番には絶対に向けない（URL が 127.0.0.1 / localhost でなければ全部飛ばす）。
// 作った会社・人は最後に消す。名前はすべて作り物。

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { getAdminSupabase } from '@/sdk'
import { rebuildSheetSteps, loadOrgRules } from '../routes/_helpers/stepAssignee'
import { advanceWorkflow, startWorkflow, remandToPrevious } from '../routes/_helpers/workflowProgress'
import { canActOnStep, flowsForDept, type OrgRules } from '../routes/_helpers/assigneeRules'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
const KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(URL_)
const skip = !LOCAL || !KEY ? '手元の開発DB（127.0.0.1）が無いので飛ばす' : false

const tag = `wf${Date.now().toString(36)}`
const PASSWORD = `Mihon-${randomUUID()}`
let db: ReturnType<typeof getAdminSupabase>
let orgId = ''
const dept: Record<string, string> = {}
const user: Record<string, string> = {}
const role: Record<string, string> = {}
let checklistId = ''

async function mkDept(name: string, parent: string | null): Promise<string> {
  const id = randomUUID()
  const label = `d${id.replace(/-/g, '')}`
  const parentPath = parent
    ? ((await db.from('departments').select('path').eq('id', parent).single()).data as { path: string }).path
    : null
  const { error } = await db.from('departments').insert({
    id, organization_id: orgId, parent_id: parent, name, path: parentPath ? `${parentPath}.${label}` : label, display_order: 0,
  })
  if (error) throw error
  return id
}

async function mkUser(key: string, name: string, deptId: string | null, managed: string | null = null) {
  const { data, error } = await db.auth.admin.createUser({
    email: `${tag}-${key}@example.com`,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { displayName: name },
    app_metadata: { organizationId: orgId, orgSlug: tag, orgRole: 'member', platformRole: 'user' },
  })
  if (error || !data.user) throw error ?? new Error('createUser')
  const id = data.user.id
  const { error: pErr } = await db.from('profiles').update({
    organization_id: orgId, display_name: name, department_id: deptId, managed_department_id: managed,
    org_role: 'member', status: 'active',
  }).eq('id', id)
  if (pErr) throw pErr
  user[key] = id
}

type StepSpec = {
  name: string; order: number; type?: string; kind?: string; role?: string; user?: string; dept?: string | null
  scope?: string; mode?: string; remand?: string
}
async function mkFlow(name: string, steps: StepSpec[], opts: { kind?: string; dept?: string | null; child?: boolean; draft?: boolean } = {}) {
  const { data, error } = await db.from('patrol_workflow_templates').insert({
    organization_id: orgId, name, flow_kind: opts.kind ?? 'approval', department_id: opts.dept ?? null,
    include_child_depts: opts.child ?? true, is_draft: opts.draft ?? false, is_active: true,
  }).select('id').single()
  if (error || !data) throw error
  const tid = data.id as string
  if (steps.length > 0) {
    const { error: sErr } = await db.from('patrol_workflow_steps').insert(steps.map((s) => ({
      template_id: tid, step_order: s.order, step_name: s.name, step_type: s.type ?? 'review',
      assignee_kind: s.kind ?? 'role', role_id: s.role ? role[s.role] : null, user_id: s.user ? user[s.user] : null,
      department_id: s.dept ?? null, dept_scope: s.scope ?? 'org', approval_mode: s.mode ?? 'any', remand_to: s.remand ?? 'patroller',
    })))
    if (sErr) throw sErr
  }
  return tid
}

async function mkSheet(templateId: string, patroller: string): Promise<string> {
  const { data, error } = await db.from('patrol_check_sheets').insert({
    organization_id: orgId, checklist_template_id: checklistId, workflow_template_id: templateId,
    patrol_date: '2026-12-22', site_name: '見本の現場', patroller_id: patroller, status: 'draft', current_step: 0,
  }).select('id').single()
  if (error || !data) throw error
  const built = await rebuildSheetSteps(data.id, orgId, templateId, patroller)
  if (built.error) throw new Error(built.error)
  return data.id as string
}

type Row = { id: string; step_order: number; step_name: string; status: string; candidate_ids: string[]; assignee_id: string | null }
async function rows(sheetId: string): Promise<Row[]> {
  const { data } = await db.from('patrol_sheet_steps').select('id, step_order, step_name, status, candidate_ids, assignee_id').eq('sheet_id', sheetId).order('step_order')
  return (data ?? []) as Row[]
}
async function sheetOf(sheetId: string) {
  const { data } = await db.from('patrol_check_sheets').select('status, current_step, flow_kind').eq('id', sheetId).single()
  return data as { status: string; current_step: number; flow_kind: string }
}
/** approveStepAction と同じ書き込み（押せるかを確かめてから） */
async function press(sheetId: string, stepId: string, who: string, org: OrgRules) {
  const sheet = await sheetOf(sheetId)
  const step = (await rows(sheetId)).find((r) => r.id === stepId)!
  const me = org.profiles.find((p) => p.id === who)
  const check = canActOnStep(who, me?.managed_department_id ?? null, sheet, step, org)
  if (!check.ok) return check
  await db.from('patrol_sheet_steps').update({
    status: 'approved', acted_at: new Date().toISOString(), acted_by: who, proxy_for: check.proxyFor, assignee_id: who,
  }).eq('id', stepId).eq('status', 'pending')
  await advanceWorkflow(sheetId, step.step_order)
  return check
}

before(async () => {
  if (skip) return
  db = getAdminSupabase()
  const { data: org, error } = await db.from('organizations').insert({ name: '見本建設（テスト）', slug: tag, status: 'active' }).select('id').single()
  if (error || !org) throw error
  orgId = org.id as string

  dept.hon = await mkDept('本社', null)
  dept.a   = await mkDept('A営業所', dept.hon)
  dept.b   = await mkDept('B営業所', dept.hon)

  await mkUser('pa', '見本 一郎', dept.a)                 // A営業所のパトロール者
  await mkUser('pb', '見本 二郎', dept.b)                 // B営業所のパトロール者
  await mkUser('ka', '見本 三郎', dept.a)                 // A営業所の工事管理者
  await mkUser('kb', '見本 四郎', dept.b)                 // B営業所の工事管理者
  await mkUser('ga', '見本 五郎', dept.a, dept.a)         // A営業所の長（グループ長）
  await mkUser('st', '見本 六子', dept.hon)               // 本社の担当者
  await mkUser('boss', '見本 七子', dept.hon, dept.hon)   // 本社の長（上の部署の長）
  await mkUser('other', '見本 八子', dept.b)              // 関係ない人

  const { data: roles, error: rErr } = await db.from('patrol_workflow_roles').insert([
    { organization_id: orgId, key: 'patroller', label: 'パトロール者', is_system: true, sort_order: 0 },
    { organization_id: orgId, key: 'kouji', label: '工事管理者', is_system: false, sort_order: 1 },
    { organization_id: orgId, key: 'group', label: 'グループ長', is_system: false, sort_order: 2 },
    { organization_id: orgId, key: 'honsha', label: '本社担当者', is_system: false, sort_order: 3 },
    { organization_id: orgId, key: 'nobody', label: '誰もいない役', is_system: false, sort_order: 4 },
  ]).select('id, key')
  if (rErr) throw rErr
  for (const r of roles as Array<{ id: string; key: string }>) role[r.key] = r.id
  await db.from('patrol_workflow_role_bindings').insert([
    { organization_id: orgId, role_id: role.kouji,  user_id: user.ka },
    { organization_id: orgId, role_id: role.kouji,  user_id: user.kb },
    { organization_id: orgId, role_id: role.group,  user_id: user.ga },
    { organization_id: orgId, role_id: role.honsha, user_id: user.st },
    { organization_id: orgId, role_id: role.honsha, user_id: user.boss },
  ])
  const { data: cl } = await db.from('patrol_checklist_templates').insert({ organization_id: orgId, name: '見本チェックリスト' }).select('id').single()
  checklistId = (cl as { id: string }).id
})

after(async () => {
  if (skip || !orgId) return
  const { data: sheets } = await db.from('patrol_check_sheets').select('id').eq('organization_id', orgId)
  const ids = ((sheets ?? []) as Array<{ id: string }>).map((s) => s.id)
  if (ids.length) {
    await db.from('patrol_sheet_steps').delete().in('sheet_id', ids)
    await db.from('patrol_sheet_comments').delete().in('sheet_id', ids)
    await db.from('patrol_check_sheets').delete().in('id', ids)
  }
  await db.from('patrol_bookmarks').delete().eq('organization_id', orgId)
  const { data: tpls } = await db.from('patrol_workflow_templates').select('id').eq('organization_id', orgId)
  const tids = ((tpls ?? []) as Array<{ id: string }>).map((t) => t.id)
  if (tids.length) await db.from('patrol_workflow_steps').delete().in('template_id', tids)
  await db.from('patrol_workflow_templates').delete().eq('organization_id', orgId)
  await db.from('patrol_checklist_templates').delete().eq('organization_id', orgId)
  await db.from('patrol_workflow_role_bindings').delete().eq('organization_id', orgId)
  await db.from('patrol_workflow_roles').delete().eq('organization_id', orgId)
  for (const id of Object.values(user)) {
    await db.from('profiles').update({ department_id: null, managed_department_id: null }).eq('id', id)
    await db.auth.admin.deleteUser(id)
  }
  await db.from('profiles').delete().eq('organization_id', orgId)
  await db.from('departments').update({ parent_id: null }).eq('organization_id', orgId)
  await db.from('departments').delete().eq('organization_id', orgId)
  await db.from('organizations').delete().eq('id', orgId)
})

test('① 同じ役に2人いれば、どちらでも押せる（他の人は押せない）', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('①誰か1人', [{ name: '工事管理者の確認', order: 1, role: 'kouji' }])
  const sid = await mkSheet(tid, user.pa)
  assert.equal(await startWorkflow(sid, orgId).then((r) => r.error), undefined)
  const [r] = await rows(sid)
  assert.deepEqual([...r.candidate_ids].sort(), [user.ka, user.kb].sort())
  assert.equal(canActOnStep(user.other, null, await sheetOf(sid), r, org).ok, false)
  const res = await press(sid, r.id, user.kb, org)
  assert.equal(res.ok, true)
  assert.equal((await sheetOf(sid)).status, 'completed')
})

test('② いまのステップでない人は押せない（先のステップを先に押せない）', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('②順番', [
    { name: '工事管理者の確認', order: 1, role: 'kouji', scope: 'same' },
    { name: '本社の確認', order: 2, role: 'honsha', type: 'final_approve' },
  ])
  const sid = await mkSheet(tid, user.pa)
  await startWorkflow(sid, orgId)
  const rs = await rows(sid)
  // 「同じ部署」なので A営業所の工事管理者だけ
  assert.deepEqual(rs[0].candidate_ids, [user.ka])
  const early = canActOnStep(user.st, null, await sheetOf(sid), rs[1], org)
  assert.equal(early.ok, false)
  assert.equal(early.ok ? '' : early.reason, 'いまのステップではありません')
  assert.equal((await press(sid, rs[0].id, user.ka, org)).ok, true)
  assert.equal((await sheetOf(sid)).current_step, 2)
  assert.equal((await press(sid, rs[1].id, user.st, org)).ok, true)
  assert.equal((await sheetOf(sid)).status, 'completed')
})

test('③ 担当0人のステップがあると提出で止まる（誰でも押せる状態にならない）', { skip }, async () => {
  const tid = await mkFlow('③空', [
    { name: '工事管理者の確認', order: 1, role: 'kouji' },
    { name: '誰もいない確認', order: 2, role: 'nobody' },
  ])
  const sid = await mkSheet(tid, user.pa)
  const res = await startWorkflow(sid, orgId)
  assert.match(res.error ?? '', /②ステップ目「誰もいない確認」の担当がいません/)
  assert.equal((await sheetOf(sid)).status, 'draft')
  const org = await loadOrgRules(orgId)
  const empty = (await rows(sid))[1]
  assert.deepEqual(empty.candidate_ids, [])
  assert.equal(canActOnStep(user.other, null, { status: 'in_progress', current_step: 2 }, empty, org).ok, false)
})

test('③-2 ステップの無い流れは提出で止まる（誰も見ないまま完了にならない）', { skip }, async () => {
  const tid = await mkFlow('空の流れ', [])
  const sid = await mkSheet(tid, user.pa)
  const res = await startWorkflow(sid, orgId)
  assert.match(res.error ?? '', /ステップがありません/)
  assert.equal((await sheetOf(sid)).status, 'draft')
})

test('④ パトロール者の部署で流れが自動で決まる（近い部署が先・2つ以上なら選べる・下書きは出ない）', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const flows = [
    { id: 'all',   department_id: null,   include_child_depts: true,  is_active: true, is_draft: false, sort_order: 1 },
    { id: 'hon',   department_id: dept.hon, include_child_depts: true,  is_active: true, is_draft: false, sort_order: 2 },
    { id: 'honX',  department_id: dept.hon, include_child_depts: false, is_active: true, is_draft: false, sort_order: 3 },
    { id: 'a',     department_id: dept.a,   include_child_depts: true,  is_active: true, is_draft: false, sort_order: 4 },
    { id: 'draft', department_id: dept.a,   include_child_depts: true,  is_active: true, is_draft: true,  sort_order: 0 },
    { id: 'off',   department_id: dept.a,   include_child_depts: true,  is_active: false, is_draft: false, sort_order: 0 },
  ]
  assert.deepEqual(flowsForDept(flows, dept.a, org.depts).map((f) => f.id), ['a', 'hon', 'all'])
  assert.deepEqual(flowsForDept(flows, dept.b, org.depts).map((f) => f.id), ['hon', 'all'])
  assert.deepEqual(flowsForDept(flows, dept.hon, org.depts).map((f) => f.id), ['hon', 'honX', 'all'])
  assert.deepEqual(flowsForDept([flows[3]], dept.b, org.depts).map((f) => f.id), [])
})

test('⑤「全員」のステップは全員そろうまで次へ進まない', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('⑤全員', [{ name: '本社の最終承認', order: 1, role: 'honsha', type: 'final_approve', mode: 'all' }])
  const sid = await mkSheet(tid, user.pa)
  await startWorkflow(sid, orgId)
  const rs = await rows(sid)
  assert.equal(rs.length, 2)
  assert.equal((await press(sid, rs.find((r) => r.candidate_ids[0] === user.st)!.id, user.st, org)).ok, true)
  assert.equal((await sheetOf(sid)).status, 'in_progress')
  // 同じ人がもう1行を押すことはできない
  const other = rs.find((r) => r.candidate_ids[0] === user.boss)!
  assert.equal(canActOnStep(user.st, null, await sheetOf(sid), other, org).ok, false)
  assert.equal((await press(sid, other.id, user.boss, org)).ok, true)
  assert.equal((await sheetOf(sid)).status, 'completed')
})

test('⑥ 差し戻し：1つ前のステップへ戻る／最初のステップなら提出者へ', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('⑥差戻し', [
    { name: '工事管理者の確認', order: 1, role: 'kouji', scope: 'same', remand: 'previous' },
    { name: 'グループ長の確認', order: 2, role: 'group', remand: 'previous' },
  ])
  const sid = await mkSheet(tid, user.pa)
  await startWorkflow(sid, orgId)
  const rs = await rows(sid)
  await press(sid, rs[0].id, user.ka, org)
  assert.equal((await sheetOf(sid)).current_step, 2)
  assert.equal(await remandToPrevious(sid, 2), true)
  const after = await sheetOf(sid)
  assert.equal(after.current_step, 1)
  assert.equal(after.status, 'in_progress')
  assert.ok((await rows(sid)).every((r) => r.status === 'pending'))
  // 最初のステップには「1つ前」が無い → 提出者へ（呼び出し側が remanded にする）
  assert.equal(await remandToPrevious(sid, 1), false)
})

test('⑦ 回付は「確認しました」で最後まで回り、回付済み（flow_kind=circulation）になる', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('⑦回付', [
    { name: '工事管理者が見る', order: 1, role: 'kouji', scope: 'same', type: 'view' },
    { name: 'お知らせ', order: 2, role: 'group', type: 'notify' },
    { name: '本社が見る', order: 3, role: 'honsha', type: 'view' },
  ], { kind: 'circulation' })
  const sid = await mkSheet(tid, user.pa)
  await startWorkflow(sid, orgId)
  assert.equal((await sheetOf(sid)).flow_kind, 'circulation')
  const rs = await rows(sid)
  await press(sid, rs[0].id, user.ka, org)
  // お知らせだけのステップは止まらずに通り過ぎる
  assert.equal((await sheetOf(sid)).current_step, 3)
  await press(sid, rs[2].id, user.st, org)
  const s = await sheetOf(sid)
  assert.equal(s.status, 'completed')
  assert.equal(s.flow_kind, 'circulation')
})

test('⑧ 上の部署の長は代わりに押せる（誰の代わりかが残る）・同じ部署の長は代われない', { skip }, async () => {
  const org = await loadOrgRules(orgId)
  const tid = await mkFlow('⑧代理', [{ name: '工事管理者の確認', order: 1, role: 'kouji', scope: 'same' }])
  const sid = await mkSheet(tid, user.pa)
  await startWorkflow(sid, orgId)
  const [r] = await rows(sid)
  // A営業所の長（同じ部署）は候補でなければ代われない
  assert.equal(canActOnStep(user.ga, dept.a, await sheetOf(sid), r, org).ok, false)
  const res = await press(sid, r.id, user.boss, org)
  assert.equal(res.ok, true)
  assert.equal(res.ok && res.proxyFor, user.ka)
  const { data } = await db.from('patrol_sheet_steps').select('acted_by, proxy_for').eq('id', r.id).single()
  assert.deepEqual(data, { acted_by: user.boss, proxy_for: user.ka })
})

test('⑨ ☆は自分のだけ見える（表の鍵）', { skip }, async () => {
  const tid = await mkFlow('⑨☆', [])
  await db.from('patrol_bookmarks').insert([
    { organization_id: orgId, user_id: user.pa, target_type: 'workflow', target_id: tid },
    { organization_id: orgId, user_id: user.pb, target_type: 'workflow', target_id: tid },
  ])
  // ブラウザと同じ「公開の鍵＋本人のログイン」で読む
  const tok = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${tag}-pa@example.com`, password: PASSWORD }),
  }).then((r) => r.json() as Promise<{ access_token?: string }>)
  assert.ok(tok.access_token)
  const h = { apikey: ANON, Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' }
  const read = await fetch(`${URL_}/rest/v1/patrol_bookmarks?select=user_id`, { headers: h }).then((r) => r.json() as Promise<Array<{ user_id: string }>>)
  assert.deepEqual(read.map((r) => r.user_id), [user.pa])
  // ブラウザからは書けない（書くのはサーバーだけ）
  const w = await fetch(`${URL_}/rest/v1/patrol_bookmarks`, {
    method: 'POST', headers: h,
    body: JSON.stringify({ organization_id: orgId, user_id: user.pa, target_type: 'sheet', target_id: tid }),
  })
  assert.ok(w.status >= 400)
})

test('⑩ 部署の長（提出者の部署の長／決めた部署の長）・人を直接・提出者本人', { skip }, async () => {
  const tid = await mkFlow('⑩いろいろ', [
    { name: '本人の確認', order: 1, kind: 'patroller' },
    { name: '部署の長の確認', order: 2, kind: 'dept_head' },
    { name: '本社の長の確認', order: 3, kind: 'dept_head', dept: dept.hon },
    { name: '六子さんの確認', order: 4, kind: 'user', user: 'st' },
  ])
  const sid = await mkSheet(tid, user.pa)
  const rs = await rows(sid)
  assert.deepEqual(rs.map((r) => r.candidate_ids), [[user.pa], [user.ga], [user.boss], [user.st]])
  // B営業所の人が出すと、B営業所には長がいないので②が空 → 提出で止まる
  const sid2 = await mkSheet(tid, user.pb)
  assert.match((await startWorkflow(sid2, orgId)).error ?? '', /②ステップ目「部署の長の確認」/)
})
