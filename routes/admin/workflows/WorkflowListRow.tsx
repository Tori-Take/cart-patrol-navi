'use client'

// 承認の流れの管理画面の1行（v3.0.0）

import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Copy, Trash2, Pencil, Power } from 'lucide-react'
import { Button } from '../../_ui/button'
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

export function WorkflowListRow({ slug, row, editHref }: { slug: string; row: WorkflowRowData; editHref: string }) {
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

  return (
    <tr
      className={cn('cursor-pointer transition-colors hover:bg-muted/30', pending && 'opacity-60')}
      onClick={() => router.push(editHref)}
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
        <span className={cn(
          'rounded px-1.5 py-0.5 text-xs font-medium',
          row.kind === 'circulation' ? 'bg-sky-100 text-sky-700' : 'bg-violet-100 text-violet-700',
        )}>
          {row.kind === 'circulation' ? '回付' : '承認'}
        </span>
      </td>
      <td className="px-3 py-2 text-xs">{row.deptLabel}</td>
      <td className="px-3 py-2 text-center">{row.steps}</td>
      <td className="px-3 py-2">
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATE_CLASS[row.state])}>
          {STATE_LABEL[row.state]}
        </span>
      </td>
      <td className="px-3 py-2 text-xs text-muted-foreground">
        {new Date(row.updatedAt).toLocaleDateString('ja-JP')}
      </td>
      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => router.push(editHref)} title="編集">
            <Pencil className="h-3.5 w-3.5" />編集
          </Button>
          <Button
            variant="ghost" size="sm" title="複製（下書きでできます）" disabled={pending}
            onClick={() => run(() => copyWorkflowTemplateAction(row.id, slug), (r) => r.newId && router.push(`${editHref.replace(/[^/]+$/, '')}${r.newId}`))}
          >
            <Copy className="h-3.5 w-3.5" />複製
          </Button>
          {row.state !== 'draft' && (
            <Button
              variant="ghost" size="sm" disabled={pending}
              title={row.state === 'active' ? '使わないにする（パトロールを始めるときに出なくなります）' : '使うにする'}
              onClick={() => run(() => setWorkflowActiveAction(slug, row.id, row.state !== 'active'))}
            >
              <Power className="h-3.5 w-3.5" />{row.state === 'active' ? '使わない' : '使う'}
            </Button>
          )}
          <Button
            variant="ghost" size="sm" disabled={pending}
            className="text-destructive hover:text-destructive" title="削除"
            onClick={() => {
              if (!confirm(`「${row.name}」を削除しますか？`)) return
              run(() => deleteWorkflowTemplateAction(row.id, slug))
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />削除
          </Button>
        </div>
      </td>
    </tr>
  )
}
