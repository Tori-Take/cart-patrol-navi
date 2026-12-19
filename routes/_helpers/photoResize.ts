/**
 * 写真を送る前に、画面側（ブラウザ）で縮める。
 *
 * なぜ: 公開先（Vercel）は 1 回の送信を約 4.5MB までしか受け付けず、超えると
 * Server Action に届く前に断られる。スマホの写真はそれを超えることがある。
 *
 * - 長い辺 1600px 以内・1MB 未満の JPEG に描き直す（小さい写真は引き伸ばさない）
 * - 向き（EXIF の Orientation）は <img> が見たままに直して渡すので、そのまま焼き込まれる
 * - 描き直すので、位置情報・撮影日時などの付帯情報は残らない
 * - 端末で開けない形式（Android やパソコンでの HEIC など）は PhotoError で断る
 *
 * 写真を送る画面は必ずここを通す（PhotoField / SheetPhotoField）。
 * import を持たないのは、tests/ から Node だけで動かすため。
 */

export const MAX_EDGE = 1600
export const MAX_BYTES = 1024 * 1024

/** 画質と長い辺の組。上から順に試し、MAX_BYTES 未満になった所で止める */
const STEPS: ReadonlyArray<{ edge: number; quality: number }> = [
  { edge: MAX_EDGE, quality: 0.85 },
  { edge: MAX_EDGE, quality: 0.7 },
  { edge: MAX_EDGE, quality: 0.55 },
  { edge: 1200,     quality: 0.6 },
  { edge: 800,      quality: 0.6 },
]

/** 利用者にそのまま見せてよい日本語を持つエラー */
export class PhotoError extends Error {}

export const MSG_UNREADABLE =
  'この写真はこの端末で開けない形式か、壊れています。JPEG で撮り直すか、別の写真を選んでください。'
export const MSG_TOO_LARGE = '写真が大きすぎます。別の写真を選んでください。'
export const MSG_CONVERT   = '写真を縮められませんでした。もう一度お試しください。'
export const MSG_SEND      =
  '写真を送れませんでした。電波の良い場所でもう一度お試しください（入力した内容は残っています）。'

/** 縦横比を保って長い辺を edge 以内にする。元が小さければそのまま */
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height))
  return {
    width:  Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** 拡張子を .jpg に付け替える（サーバー側は拡張子と形式の一致を見る） */
export function toJpegName(name: string): string {
  return `${name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`
}

/** MAX_BYTES 未満になるまで、画質 → 大きさの順に下げて描き直す */
export async function encodeUnderLimit<T extends { size: number }>(
  width:  number,
  height: number,
  encode: (width: number, height: number, quality: number) => Promise<T>,
): Promise<T> {
  for (const step of STEPS) {
    const size = fitWithin(width, height, step.edge)
    const out = await encode(size.width, size.height, step.quality)
    if (out.size < MAX_BYTES) return out
  }
  throw new PhotoError(MSG_TOO_LARGE)
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload  = () => (img.naturalWidth > 0 && img.naturalHeight > 0 ? resolve(img) : reject(new PhotoError(MSG_UNREADABLE)))
    img.onerror = () => reject(new PhotoError(MSG_UNREADABLE))
    img.src = url
  })
}

function drawJpeg(img: HTMLImageElement, width: number, height: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width  = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new PhotoError(MSG_CONVERT)
  // JPEG は透明を持てないので、透明な PNG が黒くならないよう白を敷く
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      // スマホのメモリを早めに返す
      canvas.width = canvas.height = 0
      if (blob) resolve(blob)
      else reject(new PhotoError(MSG_CONVERT))
    }, 'image/jpeg', quality)
  })
}

/** 写真 1 枚を、送ってよい大きさの JPEG にする。できなければ PhotoError */
export async function shrinkPhoto(file: File): Promise<File> {
  const url = URL.createObjectURL(file)
  try {
    const img = await loadImage(url)
    const blob = await encodeUnderLimit(img.naturalWidth, img.naturalHeight, (w, h, q) => drawJpeg(img, w, h, q))
    return new File([blob], toJpegName(file.name), { type: 'image/jpeg' })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 写真を 1 枚ずつ縮めて送る。失敗しても投げず、画面に出す文を返す
 * （投げると React がエラー画面に切り替え、入力中の画面が消えるため）。
 *
 * @param upload 1 枚を送る Server Action。error を返したらそこで止める
 * @param onSent 1 枚送れるたびに呼ぶ
 */
export async function sendPhotos<R extends { error?: string }>(
  files:  File[],
  upload: (formData: FormData) => Promise<R>,
  onSent: (result: R, sent: File) => void,
  shrink: (file: File) => Promise<File> = shrinkPhoto,
): Promise<string | null> {
  for (const [i, file] of files.entries()) {
    let message: string | undefined
    try {
      const small = await shrink(file)
      const fd = new FormData()
      fd.append('photo', small)
      const res = await upload(fd)
      message = res.error
      if (!message) onSent(res, small)
    } catch (e) {
      message = e instanceof PhotoError ? e.message : MSG_SEND
    }
    if (message) {
      return files.length > 1 ? `${files.length}枚中${i + 1}枚目で止まりました（ここから先は送っていません）。${message}` : message
    }
  }
  return null
}
