// 流れの保存の書き込み順（v3.0.1）
//
// 以前は「前のステップを全部消してから、新しいものを入れる」順だったため、入れる所で
// 断られると、作ってあった流れのステップが空になっていた。
// いまは「新しいものを入れる → 流れの本体を直す → 前のものを消す」。どこで止まっても
// 入れた分だけを取り消し、前の流れが残る。

type DbError = { message: string } | null

/** 表への書き込み（actions.ts が本物の DB を、試験が作り物を渡す） */
export type SaveStepsDb = {
  listStepIds:   () => Promise<{ ids: string[]; error: DbError }>
  insertSteps:   () => Promise<{ ids: string[]; error: DbError }>
  updateHeader:  () => Promise<{ error: DbError }>
  /** 流れの本体を、直す前の値に戻す */
  restoreHeader: () => Promise<unknown>
  deleteSteps:   (ids: string[]) => Promise<{ error: DbError }>
}

/** 失敗したらその理由を返す（前のステップは残っている）。うまくいけば空 */
export async function replaceSteps(db: SaveStepsDb): Promise<{ error?: string }> {
  const before = await db.listStepIds()
  if (before.error) return { error: before.error.message }

  const added = await db.insertSteps()
  if (added.error) return { error: added.error.message }

  const undo = async (reason: string) => {
    if (added.ids.length > 0) await db.deleteSteps(added.ids)
    return { error: reason }
  }

  // 本体（種類・部署など）を直すのは、新しいステップが入ったと分かってから
  const header = await db.updateHeader()
  if (header.error) return undo(header.error.message)

  if (before.ids.length > 0) {
    const removed = await db.deleteSteps(before.ids)
    if (removed.error) {
      await db.restoreHeader()
      return undo(removed.error.message)
    }
  }
  return {}
}
