-- Relevance and brand safety (D-060): video topics, campaign topic targeting and exclusions, creator ad-category blocks.
-- Topic codes are validated by the API (src/modules/media/topics.ts); the database bounds their number.

-- Up to 3 topics per video: proposed by the creator at upload, confirmed or corrected by the moderator on approval.
ALTER TABLE videos
  ADD COLUMN topics              text[] NOT NULL DEFAULT '{}' CHECK (cardinality(topics) <= 3),
  ADD COLUMN topics_confirmed_by uuid REFERENCES users(id),
  ADD COLUMN topics_confirmed_at timestamptz;
CREATE INDEX videos_topics_idx ON videos USING gin (topics);

-- Campaign targeting. target_topics empty = related to the campaign category (no restriction).
-- only_matching = play only after videos with one of target_topics (otherwise the topics are a preference).
-- excluded_topics = never play right after a video with one of these topics.
ALTER TABLE campaigns
  ADD COLUMN target_topics   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(target_topics) <= 10),
  ADD COLUMN only_matching   boolean NOT NULL DEFAULT false,
  ADD COLUMN excluded_topics text[] NOT NULL DEFAULT '{}' CHECK (cardinality(excluded_topics) <= 20),
  ADD CONSTRAINT campaigns_only_matching_needs_topics CHECK (NOT only_matching OR cardinality(target_topics) > 0);

-- A creator channel can refuse ad categories next to its videos.
ALTER TABLE creator_profiles
  ADD COLUMN blocked_ad_categories text[] NOT NULL DEFAULT '{}' CHECK (cardinality(blocked_ad_categories) <= 20);
