'use client'

/**
 * チェックリスト / ワークフロー一覧の共通行コンポーネント。
 *
 * - 行クリック → 編集ページへ遷移
 * - 📋 コピー / 🗑 削除 ボタン (stopPropagation で行遷移をブロック)
 * - スマホ（md 未満）では、名前を折り返して見せ、ボタンに字を付けたカードを出す
 *
 * Server Component (page.tsx) からインライン関数を props で受け取れないため、
 * `kind` と `templateId` / `slug` を受け取り、内部で server action を呼ぶ。
 */

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Copy, Trash2, ChevronRight, Download, Pencil } from 'lucide-react'
import { Button, buttonVariants } from '../_ui/button'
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

  return (
    <div>
      {/* PC: 1行 */}
      <div
        role="button"
        tabIndex={0}
        onClick={goEdit}
        onKeyDown={(e) => { if (e.key === 'Enter') goEdit() }}
        className={cn(
          'hidden items-center gap-4 rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50 cursor-pointer md:flex',
          pending && 'opacity-60 pointer-events-none',
        )}
      >
        {starred !== undefined && (
          <StarButton slug={slug} targetType={kind} targetId={templateId} initial={starred} />
        )}
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          {icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="font-medium truncate">{name}</p>
            {badge && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {badge}
              </span>
            )}
          </div>
          {description && (
            <p className="text-sm text-muted-foreground truncate">{description}</p>
          )}
        </div>
        <span className={cn(
          'inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
          isActive
            ? 'bg-emerald-100 text-emerald-700'
            : 'bg-muted text-muted-foreground',
        )}>
          {isActive ? '有効' : '無効'}
        </span>
        <Button
          type="button" variant="ghost" size="sm"
          className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
          onClick={handleCopy}
          title="複製"
          aria-label="複製"
        >
          <Copy className="h-3.5 w-3.5" />
        </Button>
        {kind === 'checklist' && (
          <Button
            type="button" variant="ghost" size="sm"
            className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
            onClick={handleExport}
            title="エクスポート"
            aria-label="エクスポート"
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button
          type="button" variant="ghost" size="sm"
          className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
          onClick={handleDelete}
          title="削除"
          aria-label="削除"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </div>

      {/* スマホ: カード */}
      <div className={cn('rounded-lg border bg-card p-4 md:hidden', pending && 'opacity-60 pointer-events-none')}>
        <div className="cursor-pointer" onClick={goEdit}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium break-words">{name}</p>
              {description && <p className="mt-0.5 text-xs text-muted-foreground break-words">{description}</p>}
            </div>
            {starred !== undefined && (
              <StarButton slug={slug} targetType={kind} targetId={templateId} initial={starred} className="h-10 w-10" />
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {badge && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{badge}</span>
            )}
            <span className={cn(
              'rounded-full px-2 py-0.5 text-xs font-medium',
              isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-muted text-muted-foreground',
            )}>
              {isActive ? '有効' : '無効'}
            </span>
          </div>
        </div>
        <Link href={href} className={cn(buttonVariants({ variant: 'outline' }), 'mt-3 h-12 w-full')}>
          <Pencil className="h-4 w-4" />編集
        </Link>
        <div className={cn('mt-2 grid gap-2', kind === 'checklist' ? 'grid-cols-3' : 'grid-cols-2')}>
          <Button type="button" variant="ghost" size="sm" className="h-10 w-full px-1" onClick={handleCopy}>
            <Copy className="h-3.5 w-3.5" />複製
          </Button>
          {kind === 'checklist' && (
            <Button type="button" variant="ghost" size="sm" className="h-10 w-full px-1" onClick={handleExport}>
              <Download className="h-3.5 w-3.5" />書き出し
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" className="h-10 w-full px-1 text-destructive hover:text-destructive" onClick={handleDelete}>
            <Trash2 className="h-3.5 w-3.5" />削除
          </Button>
        </div>
      </div>
    </div>
  )
}
