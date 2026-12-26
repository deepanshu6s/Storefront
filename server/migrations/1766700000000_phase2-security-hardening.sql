-- Up Migration
-- StoreFront Phase 2 Additive Security Hardening Migration (OD-10, OD-11, R-12, R-13)
-- Non-destructive: adds constraints, partial indexes, revocation reason, audit attribution,
-- append-only triggers (including TRUNCATE), and least-privilege app_user grants.
-- Preflight assertions abort cleanly without mutating or deleting any existing data.

-- ---------------------------------------------------------------------------
-- 1. Read-only preflight safety assertions (never silently rewrite data)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM addresses WHERE is_default = TRUE GROUP BY user_id HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate default addresses exist per user';
  END IF;
  IF EXISTS (SELECT 1 FROM vendor_applications WHERE status = 'APPROVED' GROUP BY user_id HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate APPROVED vendor applications exist per user';
  END IF;
  IF EXISTS (SELECT 1 FROM stores GROUP BY LOWER(slug) HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Preflight failed: case-insensitive stores.slug collision exists';
  END IF;
  IF EXISTS (SELECT 1 FROM stores WHERE slug <> LOWER(BTRIM(slug)) OR BTRIM(slug) = '') THEN
    RAISE EXCEPTION 'Preflight failed: unnormalized stores.slug row exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM vendor_applications
    WHERE (status = 'PENDING' AND (reviewed_by IS NOT NULL OR reviewed_at IS NOT NULL))
       OR (status = 'APPROVED' AND (reviewed_by IS NULL OR reviewed_at IS NULL))
       OR (status = 'REJECTED' AND (reviewed_by IS NULL OR reviewed_at IS NULL OR review_notes IS NULL OR BTRIM(review_notes) = ''))
       OR (reviewed_by IS NOT NULL AND reviewed_by = user_id)
  ) THEN
    RAISE EXCEPTION 'Preflight failed: inconsistent vendor_applications review fields exist';
  END IF;
  IF EXISTS (
    SELECT 1 FROM refresh_tokens WHERE replaced_by_token_id = id
       OR (replaced_by_token_id IS NOT NULL AND revoked_at IS NULL)
       OR expires_at <= created_at
       OR (revoked_at IS NOT NULL AND revoked_at < created_at)
  ) THEN
    RAISE EXCEPTION 'Preflight failed: invalid refresh_tokens rotation/expiry row exists';
  END IF;
  IF EXISTS (SELECT 1 FROM refresh_tokens WHERE replaced_by_token_id IS NOT NULL GROUP BY replaced_by_token_id HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate refresh_tokens.replaced_by_token_id exists';
  END IF;
  IF EXISTS (SELECT 1 FROM refresh_tokens WHERE revoked_at IS NULL GROUP BY family_id HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Preflight failed: multiple active refresh_tokens exist in a single family_id';
  END IF;
  IF EXISTS (
    SELECT 1 FROM refresh_tokens rt
    JOIN refresh_tokens rep ON rep.id = rt.replaced_by_token_id
    WHERE rep.user_id <> rt.user_id OR rep.family_id <> rt.family_id
  ) THEN
    RAISE EXCEPTION 'Preflight failed: cross-user or cross-family refresh_tokens replacement exists';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. refresh_tokens: revocation reason, rotation integrity & family guards
-- ---------------------------------------------------------------------------
ALTER TABLE refresh_tokens
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT NULL;

-- Backfill safety: if any legacy row was revoked without a reason, abort rather than guess.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM refresh_tokens WHERE revoked_at IS NOT NULL AND revoked_reason IS NULL) THEN
    RAISE EXCEPTION 'Preflight failed: revoked refresh_tokens exist without revoked_reason';
  END IF;
END
$$;

ALTER TABLE refresh_tokens
  ADD CONSTRAINT chk_refresh_tokens_revoked_reason_enum
    CHECK (
      revoked_reason IS NULL OR revoked_reason IN (
        'ROTATED',
        'LOGOUT',
        'LOGOUT_ALL',
        'PASSWORD_CHANGE',
        'USER_DEACTIVATED',
        'ADMIN_REVOKED',
        'SESSION_REVOKED',
        'REUSE_DETECTED',
        'EXPIRED'
      )
    ),
  ADD CONSTRAINT chk_refresh_tokens_revoked_reason_paired
    CHECK ((revoked_at IS NULL AND revoked_reason IS NULL) OR (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)),
  ADD CONSTRAINT chk_refresh_tokens_rotated_revoked
    CHECK (replaced_by_token_id IS NULL OR (revoked_at IS NOT NULL AND revoked_reason = 'ROTATED')),
  ADD CONSTRAINT chk_refresh_tokens_no_self_replace
    CHECK (replaced_by_token_id IS NULL OR replaced_by_token_id <> id),
  ADD CONSTRAINT chk_refresh_tokens_expires_after_created
    CHECK (expires_at > created_at),
  ADD CONSTRAINT chk_refresh_tokens_revoked_after_created
    CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  ADD CONSTRAINT uq_refresh_tokens_id_user_family
    UNIQUE (id, user_id, family_id);

-- Replace single-column self-FK with composite same-user/same-family FK (PG 18 column-scoped SET NULL).
ALTER TABLE refresh_tokens
  DROP CONSTRAINT IF EXISTS refresh_tokens_replaced_by_token_id_fkey;

ALTER TABLE refresh_tokens
  ADD CONSTRAINT fk_refresh_tokens_replaced_same_family
    FOREIGN KEY (replaced_by_token_id, user_id, family_id)
    REFERENCES refresh_tokens (id, user_id, family_id)
    ON DELETE SET NULL (replaced_by_token_id);

CREATE UNIQUE INDEX uq_refresh_tokens_replaced_by
  ON refresh_tokens (replaced_by_token_id)
  WHERE replaced_by_token_id IS NOT NULL;

CREATE UNIQUE INDEX uq_refresh_tokens_one_active_per_family
  ON refresh_tokens (family_id)
  WHERE revoked_at IS NULL;

CREATE INDEX idx_refresh_tokens_expires_at
  ON refresh_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- 3. addresses: single default address per user
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX uq_addresses_default_per_user
  ON addresses (user_id)
  WHERE is_default = TRUE;

-- ---------------------------------------------------------------------------
-- 4. vendor_applications: review consistency & single APPROVED per user
-- ---------------------------------------------------------------------------
ALTER TABLE vendor_applications
  ADD CONSTRAINT chk_vendor_applications_review_fields
    CHECK (
      (status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
      (status = 'APPROVED' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR
      (status = 'REJECTED' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_notes IS NOT NULL AND BTRIM(review_notes) <> '')
    ),
  ADD CONSTRAINT chk_vendor_applications_no_self_review
    CHECK (reviewed_by IS NULL OR reviewed_by <> user_id);

CREATE UNIQUE INDEX uq_vendor_applications_approved_user
  ON vendor_applications (user_id)
  WHERE status = 'APPROVED';

CREATE INDEX idx_vendor_applications_status_created
  ON vendor_applications (status, created_at DESC);

CREATE INDEX idx_vendor_applications_user_created
  ON vendor_applications (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 5. stores: case-insensitive normalized slug uniqueness
-- ---------------------------------------------------------------------------
ALTER TABLE stores
  ADD CONSTRAINT chk_stores_slug_normalized
    CHECK (slug = LOWER(BTRIM(slug)) AND BTRIM(slug) <> '');

CREATE UNIQUE INDEX uq_stores_slug_lower
  ON stores (LOWER(slug));

-- ---------------------------------------------------------------------------
-- 6. audit_logs: structured attribution (R-13) & append-only hardening (OD-10)
-- ---------------------------------------------------------------------------
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS actor_type TEXT NOT NULL DEFAULT 'USER',
  ADD COLUMN IF NOT EXISTS operator_identifier TEXT NULL,
  ADD COLUMN IF NOT EXISTS authorized_by TEXT NULL,
  ADD COLUMN IF NOT EXISTS reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS request_id TEXT NULL;

ALTER TABLE audit_logs
  ADD CONSTRAINT chk_audit_logs_actor_type
    CHECK (actor_type IN ('USER', 'SYSTEM_WORKER', 'OUT_OF_BAND_OPERATOR')),
  ADD CONSTRAINT chk_audit_logs_actor_attribution
    CHECK (
      (
        actor_type = 'OUT_OF_BAND_OPERATOR'
        AND actor_id IS NULL
        AND operator_identifier IS NOT NULL
        AND BTRIM(operator_identifier) <> ''
        AND authorized_by IS NOT NULL
        AND BTRIM(authorized_by) <> ''
        AND reason IS NOT NULL
        AND BTRIM(reason) <> ''
      )
      OR (
        actor_type IN ('USER', 'SYSTEM_WORKER')
        AND operator_identifier IS NULL
        AND authorized_by IS NULL
      )
    );

CREATE INDEX idx_audit_logs_action_created
  ON audit_logs (action, created_at DESC);

CREATE INDEX idx_audit_logs_created_at
  ON audit_logs (created_at DESC);

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_append_only_mutation();

-- ---------------------------------------------------------------------------
-- 7. Explicit least-privilege grants for append-only tables (OD-10, R-12)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  REVOKE ALL ON TABLE audit_logs, inventory_movements, vendor_ledger_entries FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE ALL ON TABLE audit_logs, inventory_movements, vendor_ledger_entries FROM app_user;
    GRANT SELECT, INSERT ON TABLE audit_logs, inventory_movements, vendor_ledger_entries TO app_user;
  END IF;
END
$$;

-- Down Migration
-- Safe non-destructive rollback: refuses to drop Phase 2 audit attribution or revocation
-- reason columns if ANY populated metadata exists, preventing silent loss of audit history.
-- When unpopulated, removes ONLY newly added triggers, indexes, constraints, and columns.
-- Never drops existing Phase 1 tables or deletes audit history / business records.

DO $$
DECLARE
  v_audit_meta_count BIGINT;
  v_revoked_reason_count BIGINT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'actor_type'
  ) THEN
    SELECT COUNT(*)::BIGINT INTO v_audit_meta_count
    FROM audit_logs
    WHERE actor_type <> 'USER'
       OR operator_identifier IS NOT NULL
       OR authorized_by IS NOT NULL
       OR reason IS NOT NULL
       OR request_id IS NOT NULL;

    IF v_audit_meta_count > 0 THEN
      RAISE EXCEPTION
        'Rollback aborted: audit_logs contains % row(s) with populated Phase 2 attribution metadata. Archive/export before rolling back.',
        v_audit_meta_count;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'refresh_tokens' AND column_name = 'revoked_reason'
  ) THEN
    SELECT COUNT(*)::BIGINT INTO v_revoked_reason_count
    FROM refresh_tokens
    WHERE revoked_reason IS NOT NULL;

    IF v_revoked_reason_count > 0 THEN
      RAISE EXCEPTION
        'Rollback aborted: refresh_tokens contains % row(s) with populated revoked_reason metadata. Archive/export before rolling back.',
        v_revoked_reason_count;
    END IF;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;
DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
DROP INDEX IF EXISTS idx_audit_logs_created_at;
DROP INDEX IF EXISTS idx_audit_logs_action_created;
ALTER TABLE audit_logs
  DROP CONSTRAINT IF EXISTS chk_audit_logs_actor_attribution,
  DROP CONSTRAINT IF EXISTS chk_audit_logs_actor_type,
  DROP COLUMN IF EXISTS request_id,
  DROP COLUMN IF EXISTS reason,
  DROP COLUMN IF EXISTS authorized_by,
  DROP COLUMN IF EXISTS operator_identifier,
  DROP COLUMN IF EXISTS actor_type;

DROP INDEX IF EXISTS uq_stores_slug_lower;
ALTER TABLE stores
  DROP CONSTRAINT IF EXISTS chk_stores_slug_normalized;

DROP INDEX IF EXISTS idx_vendor_applications_user_created;
DROP INDEX IF EXISTS idx_vendor_applications_status_created;
DROP INDEX IF EXISTS uq_vendor_applications_approved_user;
ALTER TABLE vendor_applications
  DROP CONSTRAINT IF EXISTS chk_vendor_applications_no_self_review,
  DROP CONSTRAINT IF EXISTS chk_vendor_applications_review_fields;

DROP INDEX IF EXISTS uq_addresses_default_per_user;

DROP INDEX IF EXISTS idx_refresh_tokens_expires_at;
DROP INDEX IF EXISTS uq_refresh_tokens_one_active_per_family;
DROP INDEX IF EXISTS uq_refresh_tokens_replaced_by;
ALTER TABLE refresh_tokens
  DROP CONSTRAINT IF EXISTS fk_refresh_tokens_replaced_same_family,
  DROP CONSTRAINT IF EXISTS uq_refresh_tokens_id_user_family,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_revoked_after_created,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_expires_after_created,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_no_self_replace,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_rotated_revoked,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_revoked_reason_paired,
  DROP CONSTRAINT IF EXISTS chk_refresh_tokens_revoked_reason_enum,
  DROP COLUMN IF EXISTS revoked_reason;

ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_replaced_by_token_id_fkey
    FOREIGN KEY (replaced_by_token_id)
    REFERENCES refresh_tokens (id)
    ON DELETE SET NULL;
