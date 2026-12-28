'use client'

// 承認の流れの管理画面の1件（v3.0.0）
//   WorkflowListRow  … 広い画面の表の1行
//   WorkflowListCard … 狭い画面（スマホ・縦のタブレット）の1枚のカード
// どちらを出すかは page.tsx が画面の幅（lg）で決める

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Copy, Trash2, Pencil, Power } from 'lucide-react'
import { Button, buttonVariants } from '../../_ui/button'
import { cn } from '../../_ui/cn'
import { StarButton } from '../../_ui/StarButton'
import {
  copyWorkflowTemplateAction,
  deleteWorkflowTemplateAction,
  setWorkflowActiveAction,
} from './actions'

export type WorkflowRowData = {
  id:          string
  name:        string
  description: string | null
  kind:        'approval' | 'circulation'
  deptLabel:   string
  deptId:      string | null
  steps:       number
  state:       'draft' | 'active' | 'inactive'
  updatedAt:   string
  starred:     boolean
}

const STATE_LABEL = { draft: '下書き', active: '使う', inactive: '使わない' } as const
const STATE_CLASS = {
  draft:    'bg-amber-100 text-amber-800',
  active:   'bg-emerald-100 text-emerald-700',
  inactive: 'bg-muted text-muted-foreground',
} as const

type Props = { slug: string; row: WorkflowRowData; editHref: string }

/** 表の行とカードで同じ動きにするための、複製・使う⇔使わない・削除 */
function useWorkflowActions({ slug, row, editHref }: Props) {
  const router = useRouter()
  const [pending, start] = useTransition()

  const run = (fn: () => Promise<{ error?: string; newId?: string }>, after?: (r: { newId?: string }) => void) => {
    if (pending) return
    start(async () => {
      const res = await fn()
      if (res.error) { alert(res.error); return }
      if (after) after(res)
      else router.refresh()
    })
  }

  return {
    pending,
    openEdit: () => router.push(editHref),
    copy: () => run(
      () => copyWorkflowTemplateAction(row.id, slug),
      (r) => r.newId && router.push(`${editHref.replace(/[^/]+$/, '')}${r.newId}`),
    ),
    toggleActive: () => run(() => setWorkflowActiveAction(slug, row.id, row.state !== 'active')),
    remove: () => {
      if (!confirm(`「${row.name}」を削除しますか？`)) return
      run(() => deleteWorkflowTemplateAction(row.id, slug))
    },
  }
}

function KindBadge({ kind }: { kind: WorkflowRowData['kind'] }) {
  return (
    <span className={cn(
      'rounded px-1.5 py-0.5 text-xs font-medium',
      kind === 'circulation' ? 'bg-sky-100 text-sky-700' : 'bg-violet-100 text-violet-700',
    )}>
      {kind === 'circulation' ? '回付' : '承認'}
    </span>
  )
}

function StateBadge({ state }: { state: WorkflowRowData['state'] }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATE_CLASS[state])}>
      {STATE_LABEL[state]}
    </span>
  )
}

const toggleTitle = (state: WorkflowRowData['state']) =>
  state === 'active' ? '使わないにする（パトロールを始めるときに出なくなります）' : '使うにする'

export function WorkflowListRow(props: Props) {
  const { slug, row } = props
  const { pending, openEdit, copy, toggleActive, remove } = useWorkflowActions(props)

  return (
    <tr
      className={cn('cursor-pointer transition-colors hover:bg-muted/30', pending && 'opacity-60')}
      onClick={openEdit}
      data-testid="workflow-row"
    >
      <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
        <StarButton slug={slug} targetType="workflow" targetId={row.id} initial={row.starred} />
      </td>
      <td className="px-3 py-2">
        <p className="font-medium">{row.name}</p>
        {row.description && <p className="text-xs text-muted-foreground">{row.description}</p>}
      </td>
      <td className="px-3 py-2">
        <KindBadge kind={row.kind} />
      </td>
      <td className="px-3 py-2 text-xs">{row.deptLabel}</td>
      <td className="px-3 py-2 text-center">{row.steps}</td>
      <td className="px-3 py-2">
        <StateBadge state={row.state} />
      </td>
      <td className="px-3 py-2 text-xs text-muted-foreground">
        {new Date(row.updatedAt).toLocaleDateString('ja-JP')}
      </td>
      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={openEdit} title="編集">
            <Pencil className="h-3.5 w-3.5" />編集
          </Button>
          <Button
            variant="ghost" size="sm" title="複製（下書きでできます）" disabled={pending}
            onClick={copy}
          >
            <Copy className="h-3.5 w-3.5" />複製
          </Button>
          {row.state !== 'draft' && (
            <Button
              variant="ghost" size="sm" disabled={pending}
              title={toggleTitle(row.state)}
              onClick={toggleActive}
            >
              <Power className="h-3.5 w-3.5" />{row.state === 'active' ? '使わない' : '使う'}
            </Button>
          )}
          <Button
            variant="ghost" size="sm" disabled={pending}
            className="text-destructive hover:text-destructive" title="削除"
            onClick={remove}
          >
            <Trash2 className="h-3.5 w-3.5" />削除
          </Button>
        </div>
      </td>
    </tr>
  )
}

export function WorkflowListCard(props: Props) {
  const { slug, row, editHref } = props
  const { pending, openEdit, copy, toggleActive, remove } = useWorkflowActions(props)
  // 指で押すので、表のボタンより高くする
  const subButton = 'h-10 w-full px-1'

  return (
    <div
      className={cn('rounded-lg border bg-card p-4', pending && 'opacity-60')}
      data-testid="workflow-card"
    >
      <div className="cursor-pointer" onClick={openEdit}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium break-words">{row.name}</p>
            {row.description && (
              <p className="mt-0.5 text-xs text-muted-foreground break-words">{row.description}</p>
            )}
          </div>
          <StarButton
            slug={slug} targetType="workflow" targetId={row.id} initial={row.starred}
            className="-mr-2 -mt-2 h-10 w-10"
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <KindBadge kind={row.kind} />
          <StateBadge state={row.state} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {row.deptLabel}・{row.steps}ステップ・{new Date(row.updatedAt).toLocaleDateString('ja-JP')}に直した
        </p>
      </div>

      <Link href={editHref} className={cn(buttonVariants({ variant: 'outline' }), 'mt-3 h-11 w-full')}>
        <Pencil className="h-4 w-4" />編集
      </Link>
      <div className={cn('mt-2 grid gap-2', row.state === 'draft' ? 'grid-cols-2' : 'grid-cols-3')}>
        <Button variant="ghost" size="sm" className={subButton} title="複製（下書きでできます）" disabled={pending} onClick={copy}>
          <Copy className="h-3.5 w-3.5" />複製
        </Button>
        {row.state !== 'draft' && (
          <Button variant="ghost" size="sm" className={subButton} title={toggleTitle(row.state)} disabled={pending} onClick={toggleActive}>
            <Power className="h-3.5 w-3.5" />{row.state === 'active' ? '使わない' : '使う'}
          </Button>
        )}
        <Button
          variant="ghost" size="sm" title="削除" disabled={pending} onClick={remove}
          className={cn(subButton, 'text-destructive hover:text-destructive')}
        >
          <Trash2 className="h-3.5 w-3.5" />削除
        </Button>
      </div>
    </div>
  )
}
