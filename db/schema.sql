-- ============================================================
-- PatrolNavi v2.0.0 — 統合スキーマ（cartridge canonical）
--
-- このファイルは「カートリッジ install 時 / db reset 時に流される
-- 単一の冪等スキーマ」。同じテーブル / インデックス / RLS が既に
-- 存在する場合でもエラーにならないよう、すべて IF NOT EXISTS /
-- DROP IF EXISTS の冪等パターンで書く。
--
-- 詳細な変更履歴は db/CHANGELOG.md を参照。
-- ============================================================

-- ─── チェックリストテンプレート ───────────────────────────────
CREATE TABLE IF NOT EXISTS patrol_checklist_templates (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            TEXT        NOT NULL,
  description     TEXT,
  is_active       BOOLEAN     NOT NULL DEFAULT true,
  sort_order      INTEGER     NOT NULL DEFAULT 0,
  version         INTEGER     NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);
DROP TRIGGER IF EXISTS set_updated_at ON patrol_checklist_templates;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_checklist_templates
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── チェック項目 ─────────────────────────────────────────────
-- v2.4.0: チェック項目に 3 階層カテゴリ + display_style + weight +
--         regulation_ref + input_type（拡張用）を追加
CREATE TABLE IF NOT EXISTS patrol_items (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  checklist_template_id UUID        NOT NULL REFERENCES patrol_checklist_templates(id) ON DELETE CASCADE,
  category1             TEXT        NOT NULL DEFAULT '',
  category2             TEXT        NOT NULL DEFAULT '',
  category3             TEXT        NOT NULL DEFAULT '',
  item_text             TEXT        NOT NULL,
  sort_order            INTEGER     NOT NULL DEFAULT 0,
  is_important          BOOLEAN     NOT NULL DEFAULT false,
  display_style         TEXT        NOT NULL DEFAULT 'normal'
                                    CHECK (display_style IN ('normal','important_red','important_bold','critical')),
  weight                NUMERIC     NOT NULL DEFAULT 1.0,
  regulation_ref        TEXT,
  input_type            TEXT        NOT NULL DEFAULT 'result_only'
                                    CHECK (input_type IN ('result_only','result_with_number','result_with_text','result_with_choices')),
  is_active             BOOLEAN     NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 既存環境向け: 列追加（冪等）
ALTER TABLE patrol_items
  ADD COLUMN IF NOT EXISTS category3      TEXT    NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS display_style  TEXT    NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS weight         NUMERIC NOT NULL DEFAULT 1.0,
  ADD COLUMN IF NOT EXISTS regulation_ref TEXT,
  ADD COLUMN IF NOT EXISTS input_type     TEXT    NOT NULL DEFAULT 'result_only';
ALTER TABLE patrol_items DROP CONSTRAINT IF EXISTS patrol_items_display_style_check;
ALTER TABLE patrol_items
  ADD CONSTRAINT patrol_items_display_style_check
  CHECK (display_style IN ('normal','important_red','important_bold','critical'));
ALTER TABLE patrol_items DROP CONSTRAINT IF EXISTS patrol_items_input_type_check;
ALTER TABLE patrol_items
  ADD CONSTRAINT patrol_items_input_type_check
  CHECK (input_type IN ('result_only','result_with_number','result_with_text','result_with_choices'));
DROP TRIGGER IF EXISTS set_updated_at ON patrol_items;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_items
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── ワークフローテンプレート ─────────────────────────────────
CREATE TABLE IF NOT EXISTS patrol_workflow_templates (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            TEXT        NOT NULL,
  description     TEXT,
  is_active       BOOLEAN     NOT NULL DEFAULT true,
  sort_order      INTEGER     NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);
DROP TRIGGER IF EXISTS set_updated_at ON patrol_workflow_templates;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_workflow_templates
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── ワークフローステップ定義 ─────────────────────────────────
-- v2.2.0:
--   step_type に 'notify' / 'final_approve' を追加（並列内で承認＝完了 / 閲覧記録のみ）
--   assignee_role_label / assignee_user_name はテキスト保存（テンプレが組織内で
--   人事異動・退職に強くなる。シート提出時に display_name 一致で resolve）
--   UNIQUE (template_id, step_order) は外す。同 step_order が並列ステップを表現。
CREATE TABLE IF NOT EXISTS patrol_workflow_steps (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id           UUID        NOT NULL REFERENCES patrol_workflow_templates(id) ON DELETE CASCADE,
  step_order            INTEGER     NOT NULL,
  step_name             TEXT        NOT NULL,
  step_type             TEXT        NOT NULL DEFAULT 'review'
                                    CHECK (step_type IN ('review', 'comment', 'notify', 'final_approve', 'view')),
  assignee_role_label   TEXT,                    -- 例: "現場責任者"（テキスト）
  assignee_user_name    TEXT,                    -- 既定担当者の表示名（任意）
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 既存環境向け: 列追加 + UNIQUE / CHECK の入れ替え（冪等）
ALTER TABLE patrol_workflow_steps
  ADD COLUMN IF NOT EXISTS assignee_role_label  TEXT,
  ADD COLUMN IF NOT EXISTS assignee_user_name   TEXT;
ALTER TABLE patrol_workflow_steps
  DROP CONSTRAINT IF EXISTS patrol_workflow_steps_template_id_step_order_key;
ALTER TABLE patrol_workflow_steps
  DROP CONSTRAINT IF EXISTS patrol_workflow_steps_step_type_check;
ALTER TABLE patrol_workflow_steps
  ADD CONSTRAINT patrol_workflow_steps_step_type_check
  CHECK (step_type IN ('review', 'comment', 'notify', 'final_approve', 'view'));
DROP TRIGGER IF EXISTS set_updated_at ON patrol_workflow_steps;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_workflow_steps
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── パトロール実績（チェックシート） ────────────────────────
CREATE TABLE IF NOT EXISTS patrol_check_sheets (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  checklist_template_id UUID        NOT NULL REFERENCES patrol_checklist_templates(id),
  template_version      INTEGER,
  workflow_template_id  UUID        NOT NULL REFERENCES patrol_workflow_templates(id),
  patrol_date           DATE        NOT NULL,
  site_name             TEXT        NOT NULL,
  crew_name             TEXT,
  patroller_id          UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status                TEXT        NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_progress','completed','remanded')),
  current_step          INTEGER     NOT NULL DEFAULT 0,
  feedback              TEXT,
  feedback_photo_urls   TEXT[]      NOT NULL DEFAULT '{}',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at            TIMESTAMPTZ
);
-- v2.6.0: 既存テーブルへの追加
ALTER TABLE patrol_check_sheets
  ADD COLUMN IF NOT EXISTS feedback_photo_urls TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_patrol_check_sheets_template_version
  ON patrol_check_sheets(checklist_template_id, template_version);
DROP TRIGGER IF EXISTS set_updated_at ON patrol_check_sheets;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_check_sheets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── 検査結果（シート × 項目） ────────────────────────────────
-- v2.4.0: 項目スナップショット (category3 / display_style / weight /
--         regulation_ref / input_type) を追加
CREATE TABLE IF NOT EXISTS patrol_sheet_items (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id        UUID        NOT NULL REFERENCES patrol_check_sheets(id) ON DELETE CASCADE,
  item_id         UUID        REFERENCES patrol_items(id) ON DELETE SET NULL,
  category1       TEXT        NOT NULL DEFAULT '',
  category2       TEXT        NOT NULL DEFAULT '',
  category3       TEXT        NOT NULL DEFAULT '',
  item_text       TEXT        NOT NULL,
  is_important    BOOLEAN     NOT NULL DEFAULT false,
  display_style   TEXT        NOT NULL DEFAULT 'normal',
  weight          NUMERIC     NOT NULL DEFAULT 1.0,
  regulation_ref  TEXT,
  input_type      TEXT        NOT NULL DEFAULT 'result_only',
  sort_order      INTEGER     NOT NULL DEFAULT 0,
  result          TEXT        CHECK (result IN ('ok','ng','none')),
  photo_urls      TEXT[]      NOT NULL DEFAULT '{}',
  comment         TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE patrol_sheet_items
  ADD COLUMN IF NOT EXISTS category3      TEXT    NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS display_style  TEXT    NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS weight         NUMERIC NOT NULL DEFAULT 1.0,
  ADD COLUMN IF NOT EXISTS regulation_ref TEXT,
  ADD COLUMN IF NOT EXISTS input_type     TEXT    NOT NULL DEFAULT 'result_only';
DROP TRIGGER IF EXISTS set_updated_at ON patrol_sheet_items;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_sheet_items
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── ワークフロー実行状態（シート × ステップ） ───────────────
-- v2.2.0: テンプレ列の snapshot を保持して「半年後でも当時の役割が分かる」
--         状態を担保。resolved_assignee_id で実 user へリンク（user 退職時 NULL）
CREATE TABLE IF NOT EXISTS patrol_sheet_steps (
  id                              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id                        UUID        NOT NULL REFERENCES patrol_check_sheets(id) ON DELETE CASCADE,
  step_order                      INTEGER     NOT NULL,
  step_name                       TEXT        NOT NULL,
  step_type                       TEXT        NOT NULL DEFAULT 'review'
                                              CHECK (step_type IN ('review', 'comment', 'notify', 'final_approve', 'view')),
  assignee_id                     UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  assignee_role_label_snapshot    TEXT,
  assignee_user_name_snapshot     TEXT,
  resolved_assignee_id            UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  status                          TEXT        NOT NULL DEFAULT 'pending'
                                              CHECK (status IN ('pending','approved','remanded')),
  comment                         TEXT,
  acted_at                        TIMESTAMPTZ,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 既存環境向け
ALTER TABLE patrol_sheet_steps
  ADD COLUMN IF NOT EXISTS assignee_role_label_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS assignee_user_name_snapshot  TEXT,
  ADD COLUMN IF NOT EXISTS resolved_assignee_id         UUID REFERENCES profiles(id) ON DELETE SET NULL;
ALTER TABLE patrol_sheet_steps
  DROP CONSTRAINT IF EXISTS patrol_sheet_steps_sheet_id_step_order_key;
ALTER TABLE patrol_sheet_steps
  DROP CONSTRAINT IF EXISTS patrol_sheet_steps_step_type_check;
ALTER TABLE patrol_sheet_steps
  ADD CONSTRAINT patrol_sheet_steps_step_type_check
  CHECK (step_type IN ('review', 'comment', 'notify', 'final_approve', 'view'));
DROP TRIGGER IF EXISTS set_updated_at ON patrol_sheet_steps;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_sheet_steps
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── 是正アクション ──────────────────────────────────────────
-- NG 項目の「いつ・誰が・何をやり直したか」追跡。
-- 1 sheet_item に複数アクションを紐付け可（再点検→再 NG→再是正）。
-- 状態遷移: open → in_progress → completed / cancelled
CREATE TABLE IF NOT EXISTS patrol_corrective_actions (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sheet_item_id     uuid        NOT NULL REFERENCES patrol_sheet_items(id) ON DELETE CASCADE,
  assignee_id       uuid        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  due_date          date,
  status            text        NOT NULL DEFAULT 'open'
                                CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  comment           text,
  before_photo_urls text[]      NOT NULL DEFAULT '{}',
  after_photo_urls  text[]      NOT NULL DEFAULT '{}',
  created_by        uuid        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  completion_note   text
);
CREATE INDEX IF NOT EXISTS idx_corrective_org_status
  ON patrol_corrective_actions(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_corrective_assignee_status
  ON patrol_corrective_actions(assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_corrective_sheet_item
  ON patrol_corrective_actions(sheet_item_id);

-- v2.7.0: 専用の関数 set_corrective_updated_at()（頭に patrol_ が無い）をやめ、
-- ほかの表と同じ本体の update_updated_at() を使う（中身は同じ「更新日時を今に」）
DROP TRIGGER IF EXISTS trg_corrective_updated_at ON patrol_corrective_actions;
CREATE TRIGGER trg_corrective_updated_at
  BEFORE UPDATE ON patrol_corrective_actions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── ワークフローコメントスレッド（v2.3.0）───────────────────
-- 仕様: docs/v2-spec.md §4.4
-- フロー進行と独立した dialogue。@mention で通知 (実装は通知 phase)。
-- requires_response=true のコメントは「返答待ち」、誰か mentioned_user が
-- 返信投稿すると resolved_at が立ち「返答済」化。
CREATE TABLE IF NOT EXISTS patrol_sheet_comments (
  id                    UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sheet_id              UUID         NOT NULL REFERENCES patrol_check_sheets(id) ON DELETE CASCADE,
  author_user_id        UUID         REFERENCES profiles(id) ON DELETE SET NULL,
  author_name_snapshot  TEXT         NOT NULL,
  body                  TEXT         NOT NULL,
  mentioned_user_ids    UUID[]       NOT NULL DEFAULT '{}',
  mentioned_user_names  TEXT[]       NOT NULL DEFAULT '{}',
  requires_response     BOOLEAN      NOT NULL DEFAULT false,
  resolved_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_patrol_sheet_comments_sheet
  ON patrol_sheet_comments(sheet_id, created_at);
CREATE INDEX IF NOT EXISTS idx_patrol_sheet_comments_org
  ON patrol_sheet_comments(organization_id);

-- ─── 設定 ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS patrol_configs (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS set_updated_at ON patrol_configs;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_configs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- RLS
-- ============================================================
ALTER TABLE patrol_checklist_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_items               ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_workflow_templates  ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_workflow_steps      ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_check_sheets        ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_sheet_items         ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_sheet_steps         ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_corrective_actions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_sheet_comments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_configs             ENABLE ROW LEVEL SECURITY;

-- ─── 表の鍵（2026-12-13 B-2：docs/plan-naibu-kagi.md）──────────────────
-- 読むのは同じ会社（ログイン時の札の会社ID）だけ・書くのはサーバー（getAdminSupabase）だけ。
-- 画面3つ（patrol-layout / NewPatrolClient / EditPatrolClient）がブラウザから読むため、読みは残す。
alter table patrol_checklist_templates enable row level security;
drop policy if exists "org_isolation" on patrol_checklist_templates;
drop policy if exists patrol_checklist_templates_org_select on patrol_checklist_templates;
create policy patrol_checklist_templates_org_select on patrol_checklist_templates
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_checklist_templates from anon, authenticated;
grant select on patrol_checklist_templates to authenticated;
grant select, insert, update, delete on patrol_checklist_templates to service_role;

alter table patrol_items enable row level security;
drop policy if exists "org_isolation" on patrol_items;
drop policy if exists patrol_items_org_select on patrol_items;
create policy patrol_items_org_select on patrol_items
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_items from anon, authenticated;
grant select on patrol_items to authenticated;
grant select, insert, update, delete on patrol_items to service_role;

alter table patrol_workflow_templates enable row level security;
drop policy if exists "org_isolation" on patrol_workflow_templates;
drop policy if exists patrol_workflow_templates_org_select on patrol_workflow_templates;
create policy patrol_workflow_templates_org_select on patrol_workflow_templates
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_workflow_templates from anon, authenticated;
grant select on patrol_workflow_templates to authenticated;
grant select, insert, update, delete on patrol_workflow_templates to service_role;

alter table patrol_check_sheets enable row level security;
drop policy if exists "org_isolation" on patrol_check_sheets;
drop policy if exists patrol_check_sheets_org_select on patrol_check_sheets;
create policy patrol_check_sheets_org_select on patrol_check_sheets
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_check_sheets from anon, authenticated;
grant select on patrol_check_sheets to authenticated;
grant select, insert, update, delete on patrol_check_sheets to service_role;

alter table patrol_configs enable row level security;
drop policy if exists "org_isolation" on patrol_configs;
drop policy if exists patrol_configs_org_select on patrol_configs;
create policy patrol_configs_org_select on patrol_configs
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_configs from anon, authenticated;
grant select on patrol_configs to authenticated;
grant select, insert, update, delete on patrol_configs to service_role;

alter table patrol_corrective_actions enable row level security;
drop policy if exists "corrective_actions_org_boundary" on patrol_corrective_actions;
drop policy if exists patrol_corrective_actions_org_select on patrol_corrective_actions;
create policy patrol_corrective_actions_org_select on patrol_corrective_actions
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_corrective_actions from anon, authenticated;
grant select on patrol_corrective_actions to authenticated;
grant select, insert, update, delete on patrol_corrective_actions to service_role;

alter table patrol_sheet_comments enable row level security;
drop policy if exists "org_isolation" on patrol_sheet_comments;
drop policy if exists patrol_sheet_comments_org_select on patrol_sheet_comments;
create policy patrol_sheet_comments_org_select on patrol_sheet_comments
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_sheet_comments from anon, authenticated;
grant select on patrol_sheet_comments to authenticated;
grant select, insert, update, delete on patrol_sheet_comments to service_role;

alter table patrol_workflow_steps enable row level security;
drop policy if exists "org_isolation" on patrol_workflow_steps;
drop policy if exists patrol_workflow_steps_org_select on patrol_workflow_steps;
create policy patrol_workflow_steps_org_select on patrol_workflow_steps
  for select to authenticated using (
  template_id in (
    select id from patrol_workflow_templates
    where organization_id = (auth.jwt() ->> 'organization_id')::uuid
  )
  );
revoke all on patrol_workflow_steps from anon, authenticated;
grant select on patrol_workflow_steps to authenticated;
grant select, insert, update, delete on patrol_workflow_steps to service_role;

alter table patrol_sheet_items enable row level security;
drop policy if exists "org_isolation" on patrol_sheet_items;
drop policy if exists patrol_sheet_items_org_select on patrol_sheet_items;
create policy patrol_sheet_items_org_select on patrol_sheet_items
  for select to authenticated using (
  sheet_id in (
    select id from patrol_check_sheets
    where organization_id = (auth.jwt() ->> 'organization_id')::uuid
  )
  );
revoke all on patrol_sheet_items from anon, authenticated;
grant select on patrol_sheet_items to authenticated;
grant select, insert, update, delete on patrol_sheet_items to service_role;

alter table patrol_sheet_steps enable row level security;
drop policy if exists "org_isolation" on patrol_sheet_steps;
drop policy if exists patrol_sheet_steps_org_select on patrol_sheet_steps;
create policy patrol_sheet_steps_org_select on patrol_sheet_steps
  for select to authenticated using (
  sheet_id in (
    select id from patrol_check_sheets
    where organization_id = (auth.jwt() ->> 'organization_id')::uuid
  )
  );
revoke all on patrol_sheet_steps from anon, authenticated;
grant select on patrol_sheet_steps to authenticated;
grant select, insert, update, delete on patrol_sheet_steps to service_role;

-- ============================================================
-- Storage
-- 写真添付バケット: パトロール項目ごとの現場写真
-- パス規約: {organization_id}/{sheet_id}/{item_id}/{uuid}.{ext}
-- 制約: private / 10MB / 画像のみ
-- 上げる・消す・閲覧 URL（署名つき URL）はすべて service_role 経由。
-- 利用者向けの決まり（RLS）は作らない（＝ブラウザから直接は誰も触れない）。
-- 以前は「ログインしていれば、どの会社の写真でも読める・足せる」決まりがあった（B-3）
-- ============================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'patrol-attachments',
  'patrol-attachments',
  false,
  10485760,
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif'
  ]
) ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "patrol_attachments_insert" ON storage.objects;
DROP POLICY IF EXISTS "patrol_attachments_select" ON storage.objects;

-- ============================================================
-- v2.1.0: ロール定義 / バインディング / 部署管理者スコープ
-- 詳細は cartridges/patrol-navi/docs/v2-spec.md §2 を参照
-- ============================================================

-- アプリ内ロール定義（組織管理者が自由に追加・削除可能）
CREATE TABLE IF NOT EXISTS patrol_workflow_roles (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key             TEXT         NOT NULL,                       -- slug 例: 'site_manager'
  label           TEXT         NOT NULL,                       -- 表示名 例: '現場責任者'
  description     TEXT,
  sort_order      INTEGER      NOT NULL DEFAULT 0,
  is_system       BOOLEAN      NOT NULL DEFAULT false,         -- パトロール者は true（削除不可）
  deleted_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (organization_id, key)
);
DROP TRIGGER IF EXISTS set_updated_at ON patrol_workflow_roles;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON patrol_workflow_roles
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE INDEX IF NOT EXISTS idx_patrol_workflow_roles_org_sort
  ON patrol_workflow_roles(organization_id, sort_order, deleted_at);

-- ロール → ユーザー紐付け（組織既定の解決元）
CREATE TABLE IF NOT EXISTS patrol_workflow_role_bindings (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role_id         UUID         NOT NULL REFERENCES patrol_workflow_roles(id) ON DELETE CASCADE,
  user_id         UUID         NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (role_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_patrol_workflow_role_bindings_role
  ON patrol_workflow_role_bindings(role_id);
CREATE INDEX IF NOT EXISTS idx_patrol_workflow_role_bindings_user
  ON patrol_workflow_role_bindings(user_id);

-- 部署管理者の追加スコープ部署
-- デフォルトは自部署+配下、組織管理者がここで追加部署を指定可
CREATE TABLE IF NOT EXISTS patrol_dept_admin_scopes (
  id                  UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  dept_admin_user_id  UUID         NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  dept_id             UUID         NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (dept_admin_user_id, dept_id)
);
CREATE INDEX IF NOT EXISTS idx_patrol_dept_admin_scopes_user
  ON patrol_dept_admin_scopes(dept_admin_user_id);

-- RLS
ALTER TABLE patrol_workflow_roles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_workflow_role_bindings  ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrol_dept_admin_scopes       ENABLE ROW LEVEL SECURITY;

-- ─── 表の鍵（2026-12-13 B-2：docs/plan-naibu-kagi.md）──────────────────
-- 読むのは同じ会社（ログイン時の札の会社ID）だけ・書くのはサーバー（getAdminSupabase）だけ。
-- 画面3つ（patrol-layout / NewPatrolClient / EditPatrolClient）がブラウザから読むため、読みは残す。
alter table patrol_workflow_roles enable row level security;
drop policy if exists "org_isolation" on patrol_workflow_roles;
drop policy if exists patrol_workflow_roles_org_select on patrol_workflow_roles;
create policy patrol_workflow_roles_org_select on patrol_workflow_roles
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_workflow_roles from anon, authenticated;
grant select on patrol_workflow_roles to authenticated;
grant select, insert, update, delete on patrol_workflow_roles to service_role;

alter table patrol_workflow_role_bindings enable row level security;
drop policy if exists "org_isolation" on patrol_workflow_role_bindings;
drop policy if exists patrol_workflow_role_bindings_org_select on patrol_workflow_role_bindings;
create policy patrol_workflow_role_bindings_org_select on patrol_workflow_role_bindings
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_workflow_role_bindings from anon, authenticated;
grant select on patrol_workflow_role_bindings to authenticated;
grant select, insert, update, delete on patrol_workflow_role_bindings to service_role;

alter table patrol_dept_admin_scopes enable row level security;
drop policy if exists "org_isolation" on patrol_dept_admin_scopes;
drop policy if exists patrol_dept_admin_scopes_org_select on patrol_dept_admin_scopes;
create policy patrol_dept_admin_scopes_org_select on patrol_dept_admin_scopes
  for select to authenticated using (
  organization_id = (auth.jwt() ->> 'organization_id')::uuid
  );
revoke all on patrol_dept_admin_scopes from anon, authenticated;
grant select on patrol_dept_admin_scopes to authenticated;
grant select, insert, update, delete on patrol_dept_admin_scopes to service_role;

-- ============================================================
-- v3.0.0（2026-12-22）承認の流れを自由に組める仕組み（docs/plan-workflow-builder.md）
--   足すだけ（消す表・列は無い）。既存の行は既定値＝承認・会社全体・役・誰か1人・提出者へ
-- ============================================================

-- 流れ：種類（承認／回付）・使う部署・下書き
ALTER TABLE patrol_workflow_templates
  ADD COLUMN IF NOT EXISTS flow_kind           TEXT    NOT NULL DEFAULT 'approval',
  ADD COLUMN IF NOT EXISTS department_id       UUID    REFERENCES departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS include_child_depts BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_draft            BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE patrol_workflow_templates DROP CONSTRAINT IF EXISTS patrol_workflow_templates_flow_kind_check;
ALTER TABLE patrol_workflow_templates
  ADD CONSTRAINT patrol_workflow_templates_flow_kind_check
  CHECK (flow_kind IN ('approval', 'circulation'));

-- ステップ：担当の決め方
--   assignee_kind: role（役）/ user（人を直接）/ dept_head（部署の長）/ patroller（提出者本人）
--   department_id: dept_head のとき、空＝提出者の部署の長・値あり＝その部署の長
--   dept_scope:    role のとき、どこの人から選ぶか（org 会社全体 / same 提出者と同じ部署 / same_or_above 同じか上の部署）
--   approval_mode: any 誰か1人 / all 全員
--   remand_to:     patroller 提出者へ / previous 1つ前のステップへ
ALTER TABLE patrol_workflow_steps
  ADD COLUMN IF NOT EXISTS assignee_kind TEXT NOT NULL DEFAULT 'role',
  ADD COLUMN IF NOT EXISTS role_id       UUID REFERENCES patrol_workflow_roles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS user_id       UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS dept_scope    TEXT NOT NULL DEFAULT 'org',
  ADD COLUMN IF NOT EXISTS approval_mode TEXT NOT NULL DEFAULT 'any',
  ADD COLUMN IF NOT EXISTS remand_to     TEXT NOT NULL DEFAULT 'patroller';
ALTER TABLE patrol_workflow_steps DROP CONSTRAINT IF EXISTS patrol_workflow_steps_assignee_kind_check;
ALTER TABLE patrol_workflow_steps
  ADD CONSTRAINT patrol_workflow_steps_assignee_kind_check
  CHECK (assignee_kind IN ('role', 'user', 'dept_head', 'patroller'));
ALTER TABLE patrol_workflow_steps DROP CONSTRAINT IF EXISTS patrol_workflow_steps_dept_scope_check;
ALTER TABLE patrol_workflow_steps
  ADD CONSTRAINT patrol_workflow_steps_dept_scope_check
  CHECK (dept_scope IN ('org', 'same', 'same_or_above'));
ALTER TABLE patrol_workflow_steps DROP CONSTRAINT IF EXISTS patrol_workflow_steps_approval_mode_check;
ALTER TABLE patrol_workflow_steps
  ADD CONSTRAINT patrol_workflow_steps_approval_mode_check
  CHECK (approval_mode IN ('any', 'all'));
ALTER TABLE patrol_workflow_steps DROP CONSTRAINT IF EXISTS patrol_workflow_steps_remand_to_check;
ALTER TABLE patrol_workflow_steps
  ADD CONSTRAINT patrol_workflow_steps_remand_to_check
  CHECK (remand_to IN ('patroller', 'previous'));

-- 既存のステップ：役の名前（文字）から役の番号を埋める・「提出者本人」の印を種類へ
UPDATE patrol_workflow_steps s
   SET role_id = r.id
  FROM patrol_workflow_templates t, patrol_workflow_roles r
 WHERE s.template_id = t.id
   AND r.organization_id = t.organization_id
   AND r.deleted_at IS NULL
   AND r.label = s.assignee_role_label
   AND s.role_id IS NULL;
UPDATE patrol_workflow_steps
   SET assignee_kind = 'patroller'
 WHERE assignee_user_name = '__patroller_self__'
   AND assignee_kind = 'role';

-- 記録のステップ：押せる人の控え・押した人・誰の代わりか・差し戻し先
ALTER TABLE patrol_sheet_steps
  ADD COLUMN IF NOT EXISTS candidate_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS acted_by      UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS proxy_for     UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS remand_to     TEXT NOT NULL DEFAULT 'patroller';

-- 記録：流れの種類の控え（「回付済み」の表示用）
ALTER TABLE patrol_check_sheets
  ADD COLUMN IF NOT EXISTS flow_kind TEXT NOT NULL DEFAULT 'approval';

-- ☆（人ごと）
CREATE TABLE IF NOT EXISTS patrol_bookmarks (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  target_type     TEXT        NOT NULL CHECK (target_type IN ('workflow', 'sheet', 'checklist')),
  target_id       UUID        NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_patrol_bookmarks_user ON patrol_bookmarks(user_id, target_type);

alter table patrol_bookmarks enable row level security;
drop policy if exists patrol_bookmarks_own_select on patrol_bookmarks;
create policy patrol_bookmarks_own_select on patrol_bookmarks
  for select to authenticated using (
  organization_id in (select organization_id from profiles where id = auth.uid())
  and user_id = auth.uid()
  );
revoke all on patrol_bookmarks from anon, authenticated;
grant select on patrol_bookmarks to authenticated;
grant select, insert, update, delete on patrol_bookmarks to service_role;

-- ============================================================
-- アプリ登録（apps 表の行）は v2.7.0 で schema.sql から外した。
-- カートリッジは自分の表（patrol_*）だけを作る決まり。apps の行は本体の
-- 運営者画面（インストール / 更新）が manifest.json から書く。
-- ============================================================
