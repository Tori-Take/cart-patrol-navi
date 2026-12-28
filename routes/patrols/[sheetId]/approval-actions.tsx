'use client'

import { useState, useTransition } from 'react'
import { Button }     from '../../_ui/button'
import { Textarea }   from '../../_ui/textarea'
import { Label }      from '../../_ui/label'
import { CheckCircle2, MessageSquare, ShieldCheck, AlertCircle, AtSign, Eye, RotateCcw } from 'lucide-react'
import { approveStepAction, remandSheetAction } from './actions'
import type { PatrolWorkflowStepType } from '../../_types'

interface ApprovalActionsProps {
  slug:     string
  sheetId:  string
  stepId:   string
  stepName: string
  stepType: PatrolWorkflowStepType
  initialComment?: string
  isCirculation?: boolean          // v3.0.0: 回付の流れ（「確認しました」だけ）
  proxyForName?:  string | null    // v3.0.0: 上の部署の長として代わりに押すとき、誰の代わりか
}

export function ApprovalActions({
  slug,
  sheetId,
  stepId,
  stepName,
  stepType,
  initialComment = '',
  isCirculation = false,
  proxyForName = null,
}: ApprovalActionsProps) {
  const [comment,     setComment]     = useState(initialComment)
  const [error,       setError]       = useState<string | null>(null)
  const [isPending,   startTransition] = useTransition()

  const isComment = stepType === 'comment'
  const isFinal   = stepType === 'final_approve' || (stepType as string) === 'approve'  // v1 互換
  const isNotify  = stepType === 'notify'
  const isView    = isCirculation || stepType === 'view'

  const canRemand = !isComment && !isNotify && !isView

  const handleApprove = () => {
    if (isComment && !comment.trim()) {
      setError('コメントを入力してください')
      return
    }
    setError(null)
    startTransition(async () => {
      const res = await approveStepAction(slug, sheetId, stepId, comment)
      if (res?.error) setError(res.error)
    })
  }

  const handleRemand = () => {
    if (!comment.trim()) {
      setError('差戻し理由を入力してください')
      return
    }
    setError(null)
    startTransition(async () => {
      const res = await remandSheetAction(slug, sheetId, stepId, comment)
      if (res?.error) setError(res.error)
    })
  }

  // 「意見を求める」: コメントスレッドにスクロール（ユーザーが @mention 付きで投稿する）
  const handleAskOpinion = () => {
    setError(null)
    const el = document.querySelector('[data-comments-panel]')
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setTimeout(() => {
        const textarea = document.getElementById('comment-body') as HTMLTextAreaElement | null
        textarea?.focus()
      }, 400)
    }
  }

  // ステップ種別ごとのラベル
  const primaryLabel  = isView    ? '確認しました'
                      : isComment ? 'コメントを投稿'
                      : isFinal   ? '最終承認する（シート完了）'
                      : isNotify  ? '閲覧しました'
                                  : '承認する'
  const PrimaryIcon   = isView    ? Eye
                      : isComment ? MessageSquare
                      : isFinal   ? ShieldCheck
                      : isNotify  ? Eye
                                  : CheckCircle2
  const commentRequired = isComment

  const typeBadgeText = isView    ? '回付'
                      : isComment ? 'コメント'
                      : isFinal   ? '最終承認'
                      : isNotify  ? '閲覧記録'
                                  : '承認'

  return (
    <div className="space-y-4">
      <p className="text-sm font-medium">
        現在のステップ：<span className="text-primary">{stepName}</span>
        <span className="ml-2 inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
          {typeBadgeText}
        </span>
      </p>
      {proxyForName && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          上の部署の長として、<span className="font-medium">{proxyForName}さんの代わり</span>に押します。記録に「代わり」と残ります。
        </p>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {!isNotify && (
        <div className="space-y-1.5">
          <Label htmlFor="approvalComment">
            コメント
            {commentRequired ? (
              <span className="ml-2 text-xs font-normal text-destructive">必須</span>
            ) : (
              <span className="ml-2 text-xs font-normal text-muted-foreground">任意</span>
            )}
          </Label>
          <Textarea
            id="approvalComment"
            value={comment}
            onChange={e => setComment(e.target.value)}
            placeholder={isView ? '気になる点があれば書いてください（任意）。書いても止まらず次へ回ります' : isComment ? 'コメント・所感・指示を入力...' : '承認時のコメント（任意）、差戻し時は理由を入力...'}
            rows={3}
            disabled={isPending}
          />
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <Button
          onClick={handleApprove}
          disabled={isPending}
          className="flex-1"
        >
          <PrimaryIcon className="mr-1.5 h-4 w-4" />
          {isPending ? '処理中...' : primaryLabel}
        </Button>
        {canRemand && (
          <Button
            variant="destructive"
            onClick={handleRemand}
            disabled={isPending}
            className="flex-1"
          >
            <RotateCcw className="mr-1.5 h-4 w-4" />
            {isPending ? '処理中...' : '差戻し'}
          </Button>
        )}
        {!isNotify && (
          <Button
            variant="outline"
            onClick={handleAskOpinion}
            disabled={isPending}
            className="flex-1"
          >
            <AtSign className="mr-1.5 h-4 w-4" />
            意見を求める
          </Button>
        )}
      </div>

      {!isNotify && (
        <p className="text-xs text-muted-foreground">
          {isView
            ? '💡 「確認しました」を押すと次の人へ回ります。回付は差し戻しのない流れです。'
            : isComment
            ? '💡 コメントを入力して投稿すると、ワークフローが自動で次へ進みます。'
            : `💡 「意見を求める」でスレッドに移動して @mention で質問できます。差戻しにはコメント（理由）が必須です。`
          }
        </p>
      )}
    </div>
  )
}
