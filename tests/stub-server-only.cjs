// 結合テスト専用：Next.js の外（node --test）で '@/sdk' を読めるように、
// 'server-only'（サーバー以外で読むと止める目印）を Next.js 同梱の空のものに差し替える。
const M = module.constructor
const orig = M._resolveFilename
M._resolveFilename = function (request, ...rest) {
  return orig.call(this, request === 'server-only' ? 'next/dist/compiled/server-only/empty.js' : request, ...rest)
}
