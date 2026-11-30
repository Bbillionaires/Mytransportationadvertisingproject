-- Admin ad placements (D-061): platform staff with ads.placement.manage put an approved campaign's ads exactly where
-- they choose (everywhere, a market, a fleet, a creator channel or one video), ahead of normal ad selection.
-- Budgets, advertiser funds and approval still apply. A placement can also override the advertiser's own topic and
-- market limits and creators' blocks; that is recorded with a mandatory note.
CREATE TABLE ad_placements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id    uuid NOT NULL REFERENCES campaigns(id),
  target_type    text NOT NULL CHECK (target_type IN ('EVERYWHERE','MARKET','FLEET','CHANNEL','VIDEO')),
  target_id      uuid,          -- fleets.id, creator_profiles.id or videos.id
  target_market  text,
  override_rules boolean NOT NULL DEFAULT false,
  starts_at      timestamptz NOT NULL DEFAULT now(),
  ends_at        timestamptz,
  note           text NOT NULL CHECK (length(note) BETWEEN 5 AND 1000),
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  ended_by       uuid REFERENCES users(id),
  CONSTRAINT ad_placements_target CHECK (
    (target_type = 'EVERYWHERE' AND target_id IS NULL AND target_market IS NULL) OR
    (target_type = 'MARKET' AND target_id IS NULL AND target_market IS NOT NULL) OR
    (target_type IN ('FLEET','CHANNEL','VIDEO') AND target_id IS NOT NULL AND target_market IS NULL)),
  CONSTRAINT ad_placements_window CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX ad_placements_campaign_idx ON ad_placements(campaign_id);
CREATE INDEX ad_placements_live_idx ON ad_placements(starts_at, ends_at);

-- Advertisers may read placements of their own campaigns (shown on the campaign page); only staff/system write.
ALTER TABLE ad_placements ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_placements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ad_placements
  USING (EXISTS (SELECT 1 FROM campaigns c WHERE c.id = ad_placements.campaign_id AND rmn_org_visible(c.advertiser_org_id)))
  WITH CHECK (coalesce(current_setting('rmn.scope', true), '') IN ('', 'platform'));

INSERT INTO permissions (code, description, requires_mfa) VALUES
  ('ads.placement.manage', 'Place approved ads anywhere (markets, fleets, channels, videos) and see the relevance report', true);

-- Ad operations: for virtual assistants who run ad delivery under the admins. They can place ads, work inside
-- advertiser and creator accounts (campaigns, uploads), but not approve ads or videos, touch money, or manage staff.
INSERT INTO roles (code, org_kind, description) VALUES
  ('ad_ops', 'PLATFORM', 'Ad operations: places ads anywhere, manages campaigns and uploads inside businesses; no reviews, finance or staff');
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('super_admin', 'ads.placement.manage'), ('ad_ops', 'ads.placement.manage'),
  ('ad_ops', 'campaign.read'), ('ad_ops', 'campaign.manage'), ('ad_ops', 'media.upload'),
  ('ad_ops', 'creator.read'), ('ad_ops', 'creator.manage'), ('ad_ops', 'platform.health.read');

-- Placements are ended (ends_at), never deleted, so the record of who placed what stays.
REVOKE DELETE ON ad_placements FROM rmn_app;
