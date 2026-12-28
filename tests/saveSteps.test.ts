// 流れの保存の書き込み順の試験（DB は要らない）
// 実行: 本体 AppHarbor のフォルダで npx tsx --test cartridges/_installed/patrol-navi/tests/saveSteps.test.ts

import test from 'node:test'
import assert from 'node:assert/strict'
import { replaceSteps, type SaveStepsDb } from '../routes/admin/workflows/saveSteps'

type FailAt = 'list' | 'insert' | 'header' | 'delete' | null

/** 表の代わり。failAt の所で1度だけ断る */
function fakeDb(steps: string[], next: string[], failAt: FailAt = null) {
  const state = { steps: [...steps], header: '前' }
  let deletes = 0
  const no = (at: FailAt) => (failAt === at ? { message: `${at} で断られた` } : null)
  const db: SaveStepsDb = {
    listStepIds: async () => ({ ids: no('list') ? [] : [...state.steps], error: no('list') }),
    insertSteps: async () => {
      if (no('insert')) return { ids: [], error: no('insert') }
      state.steps.push(...next)
      return { ids: next, error: null }
    },
    updateHeader: async () => {
      if (no('header')) return { error: no('header') }
      state.header = '後'
      return { error: null }
    },
    restoreHeader: async () => { state.header = '前' },
    deleteSteps: async (ids) => {
      deletes += 1
      if (failAt === 'delete' && deletes === 1) return { error: no('delete') }
      state.steps = state.steps.filter((s) => !ids.includes(s))
      return { error: null }
    },
  }
  return { db, state }
}

test('保存できたら、新しいステップだけになる', async () => {
  const { db, state } = fakeDb(['旧1', '旧2'], ['新1'])
  assert.deepEqual(await replaceSteps(db), {})
  assert.deepEqual(state, { steps: ['新1'], header: '後' })
})

test('ステップを入れる所で断られても、前の流れがそのまま残る', async () => {
  const { db, state } = fakeDb(['旧1', '旧2'], ['新1'], 'insert')
  assert.equal((await replaceSteps(db)).error, 'insert で断られた')
  assert.deepEqual(state, { steps: ['旧1', '旧2'], header: '前' })
})

test('本体を直す所で断られたら、入れた分を取り消して前の流れに戻る', async () => {
  const { db, state } = fakeDb(['旧1'], ['新1'], 'header')
  assert.equal((await replaceSteps(db)).error, 'header で断られた')
  assert.deepEqual(state, { steps: ['旧1'], header: '前' })
})

test('前のステップを消せなかったら、本体もステップも前の流れに戻る', async () => {
  const { db, state } = fakeDb(['旧1'], ['新1'], 'delete')
  assert.equal((await replaceSteps(db)).error, 'delete で断られた')
  assert.deepEqual(state, { steps: ['旧1'], header: '前' })
})

test('いまのステップを読めないときは、何も書かない', async () => {
  const { db, state } = fakeDb(['旧1'], ['新1'], 'list')
  assert.equal((await replaceSteps(db)).error, 'list で断られた')
  assert.deepEqual(state, { steps: ['旧1'], header: '前' })
})

test('ステップを全部外して下書きに保存できる', async () => {
  const { db, state } = fakeDb(['旧1'], [])
  assert.deepEqual(await replaceSteps(db), {})
  assert.deepEqual(state, { steps: [], header: '後' })
})
