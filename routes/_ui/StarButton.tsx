'use client'

// ☆ボタン（人ごとのブックマーク） v3.0.0

import { useState, useTransition } from 'react'
import { Star } from 'lucide-react'
import { cn } from './cn'
import { toggleStarAction } from '../bookmarks/actions'

export function StarButton({
  slug, targetType, targetId, initial, className,
}: {
  slug:       string
  targetType: 'workflow' | 'sheet' | 'checklist'
  targetId:   string
  initial:    boolean
  className?: string
}) {
  const [on, setOn] = useState(initial)
  const [pending, start] = useTransition()
  // 同じものの☆が画面に2つある（表の行とカード）ので、片方で変えたら、もう片方も新しい値に合わせる
  const [prevInitial, setPrevInitial] = useState(initial)
  if (prevInitial !== initial) {
    setPrevInitial(initial)
    setOn(initial)
  }
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? '☆を外す' : '☆を付ける'}
      title={on ? '☆を外す' : '☆を付ける（自分だけに見えます）'}
      disabled={pending}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        const next = !on
        setOn(next)
        start(async () => {
          const res = await toggleStarAction(slug, targetType, targetId)
          if (res.error) setOn(!next)
        })
      }}
      className={cn(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-muted disabled:opacity-60',
        className,
      )}
    >
      <Star className={cn('h-4 w-4', on ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground')} />
    </button>
  )
}
