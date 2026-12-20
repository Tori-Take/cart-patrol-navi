# PatrolNavi DB スキーマ変更履歴

このアプリは元々 SDK 規約に従わずに作られたため、初期のスキーマは
`supabase/migrations/` にプラットフォーム migration として直接置かれている。
v2.0.0 で cartridge 規約に整理し、以後はこの cartridge 内で完結する形で
管理する。

## v2.7.2 — 2026-12-21（DB の変更なし）

- 画面に出る名前を「PatrolNavi」から「Patrol-Navi」に（manifest の name・画面上の帯・管理画面の説明）。アプリの id `patrol-navi`・URL・表の名前はそのまま
- 本番の `apps` 表の名前と版は、本体の migration でそろえる

## v2.7.1 — 2026-12-19（DB の変更なし）

- 写真を送る前に画面側で縮める（長い辺 1600px・1MB 未満の JPEG）。表・置き場の設定はそのまま
- 縮めると、写真に入っている位置情報・撮影日時は残らない（この版より前に送った写真には残っている）

## v2.7.0 — 2026-12-14（独立リポジトリを正に）

- 本番が使っていた本体内の写し（`AppHarbor/cartridges/patrol-navi/`）の `schema.sql` にだけ
  あった `ON DELETE CASCADE` 3 か所（`patrol_check_sheets.patroller_id`・
  `patrol_corrective_actions.assignee_id`・`created_by`）を取り込んだ
- 本番には `supabase/migrations/20260530120000_fix_patrol_navi_user_delete_fk.sql` で
  適用済み。表の形は変わらないので、新しい migration は作らない
  （2026-12-14 に本番の表・列・外部キーの消え方を読んで、この schema.sql と一致を確認）
- 取得型の検査に通すため: 是正アクションの更新日時トリガーを本体の `update_updated_at()` に
  （専用の `set_corrective_updated_at()` をやめた。本番は古い関数のまま。動きは同じ）。
  `apps` 表への INSERT を外した（行は本体の運営者画面が manifest から書く）

## v2.0.0 — 2026-05-04 (cartridge 化)

- `db/schema.sql` を冪等な形に統合（IF NOT EXISTS / DROP IF EXISTS）
- `supabase/migrations/20260504043955_cart_patrol_navi_v2_0_0.sql`
  を `lib/cartridge/migration.ts` 経由で生成
- 既存環境では下記レガシー migration が既に適用済みなので
  cart_patrol_navi_v2_0_0 は no-op として通る
- 新規環境（ローカル `supabase db reset` / 新しい本番）では
  レガシーが順次適用された後に cart_patrol_navi_v2_0_0 が
  no-op として適用される

## レガシー migration（cartridge 化以前 / 削除不可）

`supabase/migrations/` にある PatrolNavi 関連:

| ファイル | 内容 |
|---|---|
| `0023_patrol_navi.sql`              | ベーステーブル + RLS + apps 登録（v1.0.0） |
| `0039_patrol_attachments_bucket.sql` | Storage bucket（写真添付） |
| `0040_patrol_corrective_actions.sql` | 是正アクション |
| `0041_patrol_template_versioning.sql` | テンプレートバージョニング |
| `0042_patrol_three_tier_roles.sql`  | permissions を viewer/patroller/admin の 3 段階化 |
| `0043_patrol_workflow_step_types.sql` | step_type (review/comment/approve) |

**これらは絶対に削除しない**。本番 Supabase の migration 履歴
(`supabase_migrations.schema_migrations`) には適用済みとして記録されており、
ファイルを削除すると Supabase CLI が drift を検出して push 不能になる。

## 今後の変更フロー

PatrolNavi のスキーマを変えるときは:

1. `db/schema.sql` を編集（必ず冪等な書き方）
2. `manifest.json` の `version` を bump（例 `2.0.0` → `2.1.0`）
3. `npx tsx -e "import {generateCartridgeMigration} from './lib/cartridge/migration.ts'; console.log(generateCartridgeMigration('patrol-navi','2.1.0'))"`
   で `supabase/migrations/{ts}_cart_patrol_navi_v2_1_0.sql` を生成
4. `npm run db:migrate` でローカル適用 → 動作確認
5. push → 本番 `supabase db push`
