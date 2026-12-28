'use client'

/**
 * チェックリスト / ワークフロー一覧の共通行コンポーネント。
 *
 * - 行クリック → 編集ページへ遷移
 * - 📋 コピー / 🗑 削除 ボタン (stopPropagation で行遷移をブロック)
 * - 狭い画面（lg 未満）では、名前の下に印と大きなボタンを並べたカードになる。
 *   広い画面の並びは lg:contents で前のまま
 *
 * Server Component (page.tsx) からインライン関数を props で受け取れないため、
 * `kind` と `templateId` / `slug` を受け取り、内部で server action を呼ぶ。
 */

import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Copy, Trash2, ChevronRight, Download, Pencil } from 'lucide-react'
import { Button } from '../_ui/button'
import { StarButton } from '../_ui/StarButton'
import { cn } from '../_ui/cn'
import {
  copyChecklistTemplateAction,
  deleteChecklistTemplateAction,
  exportChecklistTemplateAction,
} from './checklists/actions'
import {
  copyWorkflowTemplateAction,
  deleteWorkflowTemplateAction,
} from './workflows/actions'

type Kind = 'checklist' | 'workflow'

type Props = {
  kind:        Kind
  templateId:  string
  slug:        string
  href:        string
  copyHrefBase:string
  icon:        React.ReactNode
  name:        string
  description: string | null
  badge?:      string
  isActive:    boolean
  starred?:    boolean   // v3.0.0: ☆（人ごと）。undefined なら☆を出さない
}

export function TemplateListRow({
  kind, templateId, slug,
  href, copyHrefBase,
  icon, name, description, badge, isActive, starred,
}: Props) {
  const router = useRouter()
  const [pending, start] = useTransition()

  const goEdit = () => router.push(href)

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (pending) return
    start(async () => {
      const action = kind === 'checklist' ? copyChecklistTemplateAction : copyWorkflowTemplateAction
      const res = await action(templateId, slug)
      if (res.error) {
        alert(`コピー失敗: ${res.error}`)
        return
      }
      if (res.newId) {
        router.push(`${copyHrefBase}/${res.newId}`)
      } else {
        router.refresh()
      }
    })
  }

  const handleExport = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (pending) return
    start(async () => {
      const res = await exportChecklistTemplateAction(templateId, slug)
      if (res.error || !res.csv) {
        alert(`エクスポート失敗: ${res.error ?? '不明なエラー'}`)
        return
      }
      const bom  = '﻿'
      const blob = new Blob([bom + res.csv], { type: 'text/csv;charset=utf-8' })
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href     = url
      a.download = `${res.templateName ?? 'checklist'}.csv`
      a.click()
      URL.revokeObjectURL(url)
    })
  }

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (pending) return
    if (!confirm(
      `「${name}」を削除しますか？\n\n` +
      '※ 既に作成済みのシートには影響しません (シートはスナップショット保持)。\n' +
      '※ 削除はソフト削除なので、DB 上にはレコードが残ります。',
    )) return
    start(async () => {
      const action = kind === 'checklist' ? deleteChecklistTemplateAction : deleteWorkflowTemplateAction
      const res = await action(templateId, slug)
      if (res.error) {
        alert(`削除失敗: ${res.error}`)
        return
      }
      router.refresh()
    })
  }

  // 広い画面では絵だけの小さなボタン、狭い画面では字の付いた押しやすい高さのボタン
  const actionClass = 'h-10 px-1 text-muted-foreground hover:text-foreground lg:h-8 lg:w-8 lg:p-0'
  const actionLabel = 'lg:hidden'

  const activeBadge = (className: string) => (
    <span className={cn(
      'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
      isActive
        ? 'bg-emerald-100 text-emerald-700'
        : 'bg-muted text-muted-foreground',
      className,
    )}>
      {isActive ? '有効' : '無効'}
    </span>
  )

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={goEdit}
      onKeyDown={(e) => { if (e.key === 'Enter') goEdit() }}
      className={cn(
        'flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50 cursor-pointer',
        'lg:flex-nowrap lg:items-center lg:gap-4',
        pending && 'opacity-60 pointer-events-none',
      )}
    >
      {starred !== undefined && (
        <StarButton
          slug={slug} targetType={kind} targetId={templateId} initial={starred}
          className="order-last -mr-2 -mt-2 h-10 w-10 lg:order-none lg:m-0 lg:h-8 lg:w-8"
        />
      )}
      <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary lg:flex">
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
          <p className="w-full font-medium break-words lg:w-auto lg:truncate">{name}</p>
          {badge && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {badge}
            </span>
          )}
          {activeBadge('inline-flex lg:hidden')}
        </div>
        {description && (
          <p className="mt-1 text-sm text-muted-foreground break-words lg:mt-0 lg:truncate">{description}</p>
        )}
      </div>
      {activeBadge('hidden lg:inline-flex')}
      <div className="order-last w-full lg:contents">
        <Button
          type="button" variant="outline"
          className="mb-2 h-11 w-full lg:hidden"
          onClick={(e) => { e.stopPropagation(); goEdit() }}
        >
          <Pencil className="h-4 w-4" />編集
        </Button>
        <div className={cn('grid gap-2 lg:contents', kind === 'checklist' ? 'grid-cols-3' : 'grid-cols-2')}>
          <Button
            type="button" variant="ghost" size="sm"
            className={actionClass}
            onClick={handleCopy}
            title="複製"
            aria-label="複製"
          >
            <Copy className="h-3.5 w-3.5" /><span className={actionLabel}>複製</span>
          </Button>
          {kind === 'checklist' && (
            <Button
              type="button" variant="ghost" size="sm"
              className={actionClass}
              onClick={handleExport}
              title="エクスポート"
              aria-label="エクスポート"
            >
              <Download className="h-3.5 w-3.5" /><span className={actionLabel}>書き出し</span>
            </Button>
          )}
          <Button
            type="button" variant="ghost" size="sm"
            className={cn(actionClass, 'hover:text-destructive')}
            onClick={handleDelete}
            title="削除"
            aria-label="削除"
          >
            <Trash2 className="h-3.5 w-3.5" /><span className={actionLabel}>削除</span>
          </Button>
        </div>
      </div>
      <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground lg:block" />
    </div>
  )
}
