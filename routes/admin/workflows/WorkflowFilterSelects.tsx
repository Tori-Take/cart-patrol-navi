'use client'

// 承認の流れの絞り込み（狭い画面用）。
// 部署が多いと丸いボタンが何段にもなって一覧が下へ押し出されるので、選ぶ欄にまとめる。
// 絞り込みの中身（URL の star・kind・dept）は、広い画面の丸いボタンと同じ

import { useRouter } from 'next/navigation'
import { cn } from '../../_ui/cn'

export function WorkflowFilterSelects({
  listBase, star, kind, dept, depts,
}: {
  listBase: string
  star?:    string
  kind?:    string
  dept?:    string
  depts:    Array<{ id: string; name: string }>
}) {
  const router = useRouter()
  const starOn = star === '1'

  const go = (patch: { star?: string; kind?: string; dept?: string }) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ star, kind, dept, ...patch })) if (v) q.set(k, v)
    const s = q.toString()
    router.push(s ? `${listBase}?${s}` : listBase)
  }

  // 16px より小さい字の欄は、iPhone・iPad が押したときに画面を拡大してしまう
  const selectClass = 'h-10 min-w-0 flex-1 rounded-md border bg-background px-1 text-base'

  return (
    <div className="mb-4 flex items-center gap-2 lg:hidden" data-testid="workflow-filters-narrow">
      <button
        type="button"
        aria-pressed={starOn}
        onClick={() => go({ star: starOn ? undefined : '1' })}
        className={cn(
          'h-10 shrink-0 rounded-md border px-2 text-xs',
          starOn ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted',
        )}
      >
        ☆だけ
      </button>
      <select key={`kind-${kind ?? ''}`} aria-label="種類" defaultValue={kind ?? ''} onChange={(e) => go({ kind: e.target.value || undefined })} className={selectClass}>
        <option value="">すべての種類</option>
        <option value="approval">承認</option>
        <option value="circulation">回付</option>
      </select>
      <select key={`dept-${dept ?? ''}`} aria-label="使う部署" defaultValue={dept ?? ''} onChange={(e) => go({ dept: e.target.value || undefined })} className={selectClass}>
        <option value="">すべての部署</option>
        <option value="org">会社全体</option>
        {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </div>
  )
}
