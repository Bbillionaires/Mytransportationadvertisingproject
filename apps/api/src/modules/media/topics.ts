/**
 * Relevance and brand safety (D-060). Videos carry up to 3 topics; campaigns may target topics (a preference, or
 * "only with these"), exclude topics, and creators may block ad categories. The same rules run on the tablet (to
 * choose an ad) and in the validator (an ad played where it was not allowed is not billable).
 */
export const VIDEO_TOPICS = {
  FOOD_DRINK: 'Food & drink', TRAVEL: 'Travel & places', LOCAL_CITY: 'Local & city life', MUSIC: 'Music', COMEDY: 'Comedy',
  ARTS_CULTURE: 'Arts & culture', SPORTS_FITNESS: 'Sports & fitness', NATURE_OUTDOORS: 'Nature & outdoors', TECHNOLOGY: 'Technology',
  EDUCATION: 'Learning & how-to', HEALTH_WELLNESS: 'Health & wellness', FASHION_BEAUTY: 'Fashion & beauty', FAMILY_KIDS: 'Family',
  BUSINESS_FINANCE: 'Business & money', AUTOMOTIVE: 'Cars & transport', GAMING: 'Gaming', NEWS_EVENTS: 'News & events',
} as const;
export type Topic = keyof typeof VIDEO_TOPICS;
export const TOPIC_CODES = Object.keys(VIDEO_TOPICS) as Topic[];

/** Topics an ad category is naturally relevant to, used when a campaign names no target topics. */
export const CATEGORY_TOPICS: Record<string, Topic[]> = {
  GENERAL: [], FOOD_DRINK: ['FOOD_DRINK', 'LOCAL_CITY'], RETAIL: ['FASHION_BEAUTY', 'LOCAL_CITY'],
  ENTERTAINMENT: ['MUSIC', 'COMEDY', 'ARTS_CULTURE', 'GAMING'], TRAVEL: ['TRAVEL', 'NATURE_OUTDOORS'], LOCAL_SERVICES: ['LOCAL_CITY'],
  AUTOMOTIVE: ['AUTOMOTIVE'], TECHNOLOGY: ['TECHNOLOGY', 'GAMING'], EDUCATION: ['EDUCATION'], HEALTH_WELLNESS: ['HEALTH_WELLNESS', 'SPORTS_FITNESS'],
  FINANCIAL_SERVICES: ['BUSINESS_FINANCE'], NONPROFIT: ['LOCAL_CITY', 'NEWS_EVENTS'],
};

export interface AdTargeting { category: string; targetTopics: string[]; onlyMatching: boolean; excludedTopics: string[] }
export interface VideoContext { topics: string[]; blockedAdCategories: string[] }
export type Fit = { allowed: true; match: boolean } | { allowed: false; reason: 'BRAND_SAFETY_BLOCKED' | 'TOPIC_NOT_TARGETED' };

/** Topics this ad is relevant to: its own targets, or those implied by its category. */
export const relevantTopics = (ad: AdTargeting): string[] => ad.targetTopics.length ? ad.targetTopics : CATEGORY_TOPICS[ad.category] ?? [];

/** May this ad play right after this video (null = no video before it), and is it a topical match? */
export function adFit(ad: AdTargeting, video: VideoContext | null): Fit {
  if (video) {
    if (video.blockedAdCategories.includes(ad.category)) return { allowed: false, reason: 'BRAND_SAFETY_BLOCKED' };
    if (ad.excludedTopics.some((t) => video.topics.includes(t))) return { allowed: false, reason: 'BRAND_SAFETY_BLOCKED' };
  }
  const match = !!video && relevantTopics(ad).some((t) => video.topics.includes(t));
  if (ad.onlyMatching && !match) return { allowed: false, reason: 'TOPIC_NOT_TARGETED' };
  return { allowed: true, match };
}
