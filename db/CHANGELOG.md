# PatrolNavi DB スキーマ変更履歴

このアプリは元々 SDK 規約に従わずに作られたため、初期のスキーマは
`supabase/migrations/` にプラットフォーム migration として直接置かれている。
v2.0.0 で cartridge 規約に整理し、以後はこの cartridge 内で完結する形で
管理する。

## v3.0.1 — 2026-12-27（schema.sql の変更なし）

- 本番の表に `step_type = 'view'` が入っていなかった（v3.0.0 の本番用の差分の書き漏れ）。本体の `supabase/migrations/20261227080000_cart_patrol_navi_step_type_view.sql` でそろえる
- 流れの保存は「新しいステップを入れる → 流れの本体を直す → 前のステップを消す」の順に。途中で断られても、前の流れが残る
- ステップの無い流れでは提出できない（以前はそのまま「完了」になっていた）

## v3.0.0 — 2026-12-22（承認の流れを自由に組める仕組み・docs/plan-workflow-builder.md）

- 足すだけ（消す表・列は無い）。本番は `supabase/migrations/20261222120000_cart_patrol_navi_v3_0_0.sql`（この版の差分だけ）で適用する
- `patrol_workflow_templates`: `flow_kind`（承認／回付）・`department_id`（使う部署・空＝会社全体）・`include_child_depts`・`is_draft`
- `patrol_workflow_steps`: `assignee_kind`（役／人／部署の長／提出者本人）・`role_id`・`user_id`・`department_id`・`dept_scope`・`approval_mode`（誰か1人／全員）・`remand_to`（提出者へ／1つ前へ）。`step_type` に `view`（回付の「見る」）
- `patrol_sheet_steps`: `candidate_ids`（押せる人の控え）・`acted_by`（押した人）・`proxy_for`（上の部署の長が代わりに押したときの「誰の代わり」）・`remand_to`。`step_type` に `view`
- `patrol_check_sheets`: `flow_kind`（「回付済み」の表示用）
- 新しい表 `patrol_bookmarks`（☆・人ごと。読めるのは自分の☆だけ）
- 既存のステップの `role_id` は役の名前（`assignee_role_label`）から埋める。`__patroller_self__` は `assignee_kind='patroller'` に
- 動きの変化: 役のステップは「先頭1人に固定」→「その役の誰か1人」。担当0人のステップがあると提出できない（前は誰でも承認できた）。押せるのは「進行中・いまのステップ・候補の人（または上の部署の長）」だけ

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
