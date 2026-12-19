// 実行: 本体 AppHarbor のフォルダで npx tsx --test <このファイル>（道具は本体に入っている tsx だけ）
// 画像を実際に開いて描く所はブラウザでしか動かないので、ここでは決まりの部分だけを確かめる。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_BYTES, MAX_EDGE, MSG_SEND, MSG_TOO_LARGE, MSG_UNREADABLE, PhotoError,
  encodeUnderLimit, fitWithin, sendPhotos, toJpegName,
} from '../routes/_helpers/photoResize'

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' })
const same = async (file: File) => file

test('長い辺を 1600px にそろえ、縦横比と向きを保つ', () => {
  assert.deepEqual(fitWithin(8000, 6000, MAX_EDGE), { width: 1600, height: 1200 })
  assert.deepEqual(fitWithin(6000, 8000, MAX_EDGE), { width: 1200, height: 1600 })
})

test('小さい写真は引き伸ばさない・極端に細長くても 0px にならない', () => {
  assert.deepEqual(fitWithin(640, 480, MAX_EDGE), { width: 640, height: 480 })
  assert.deepEqual(fitWithin(20000, 2, MAX_EDGE), { width: 1600, height: 1 })
})

test('名前の拡張子を .jpg にする', () => {
  assert.equal(toJpegName('IMG_0001.HEIC'), 'IMG_0001.jpg')
  assert.equal(toJpegName('a.b.png'), 'a.b.jpg')
  assert.equal(toJpegName('image'), 'image.jpg')
  assert.equal(toJpegName('.png'), 'photo.jpg')
})

test('1MB 未満になるまで下げ、なった所で止める', async () => {
  const tried: number[][] = []
  const out = await encodeUnderLimit(8000, 6000, async (width, height, quality) => {
    tried.push([width, height, quality])
    return { size: tried.length < 4 ? MAX_BYTES : MAX_BYTES - 1 }
  })
  assert.equal(out.size, MAX_BYTES - 1)
  assert.equal(tried.length, 4)
  assert.deepEqual(tried[0], [1600, 1200, 0.85])
  assert.deepEqual(tried[3].slice(0, 2), [1200, 900])
})

test('どこまで下げても収まらなければ「大きすぎます」', async () => {
  await assert.rejects(
    encodeUnderLimit(8000, 6000, async () => ({ size: MAX_BYTES })),
    (e: unknown) => e instanceof PhotoError && e.message === MSG_TOO_LARGE,
  )
})

test('縮めたものを送り、全部送れたら文は出さない', async () => {
  const sent: string[] = []
  const message = await sendPhotos(
    [photo('a.png'), photo('b.png')],
    async (fd): Promise<{ error?: string; name: string }> => ({ name: (fd.get('photo') as File).name }),
    (res) => sent.push(res.name),
    async (f) => photo(toJpegName(f.name)),
  )
  assert.equal(message, null)
  assert.deepEqual(sent, ['a.jpg', 'b.jpg'])
})

test('送信が断られても投げず、送れた分は残し、何枚目かを伝える', async () => {
  const sent: string[] = []
  let n = 0
  const message = await sendPhotos(
    [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')],
    async (): Promise<{ error?: string }> => { if (++n === 2) throw new Error('An unexpected response was received from the server.'); return {} },
    (_res, file) => sent.push(file.name),
    same,
  )
  assert.deepEqual(sent, ['a.jpg'])
  assert.equal(n, 2)
  assert.match(message ?? '', /3枚中2枚目/)
  assert.ok(message?.endsWith(MSG_SEND))
})

test('開けない写真は送らずに断る・サーバーの断りはそのまま出す', async () => {
  let n = 0
  const upload = async () => { n++; return { error: '権限がありません' } }
  const unreadable = async () => { throw new PhotoError(MSG_UNREADABLE) }
  assert.equal(await sendPhotos([photo('a.heic')], upload, () => {}, unreadable), MSG_UNREADABLE)
  assert.equal(n, 0)
  assert.equal(await sendPhotos([photo('a.jpg')], upload, () => {}, same), '権限がありません')
})
