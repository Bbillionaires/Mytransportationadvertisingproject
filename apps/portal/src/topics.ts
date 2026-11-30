/** Video topics and ad categories (D-060): vocabularies from the API, and checkbox groups for forms. */
import { api, el } from './ui';

export interface Vocab { videoTopics: Array<{ code: string; label: string }>; adCategories: string[] }
let cache: Promise<Vocab> | null = null;
export const loadVocab = () => (cache ??= api<Vocab>('GET', '/v1/topics').catch((e) => { cache = null; throw e; }));

export const CATEGORY_LABELS: Record<string, string> = {
  GENERAL: 'General', FOOD_DRINK: 'Food & drink', RETAIL: 'Retail', ENTERTAINMENT: 'Entertainment', TRAVEL: 'Travel', LOCAL_SERVICES: 'Local services',
  AUTOMOTIVE: 'Automotive', TECHNOLOGY: 'Technology', EDUCATION: 'Education', HEALTH_WELLNESS: 'Health & wellness', FINANCIAL_SERVICES: 'Financial services', NONPROFIT: 'Nonprofit',
};

export const topicNames = (v: Vocab, codes: string[] | null | undefined) =>
  (codes ?? []).map((c) => v.videoTopics.find((t) => t.code === c)?.label ?? c).join(', ');

/** Checkboxes named `${prefix}:${code}` (dialog() keeps one value per name). */
export function checkGroup(legend: string, prefix: string, options: Array<[string, string]>, selected: string[] = [], id?: string) {
  return el('fieldset', { class: 'topics', ...(id ? { id } : {}) }, el('legend', {}, legend),
    ...options.map(([code, label]) => el('label', { class: 'check' },
      el('input', { type: 'checkbox', name: `${prefix}:${code}`, value: '1', ...(selected.includes(code) ? { checked: '' } : {}) }), label)));
}
export const picked = (v: Record<string, string>, prefix: string) => Object.keys(v).filter((k) => k.startsWith(`${prefix}:`)).map((k) => k.slice(prefix.length + 1));
export const topicOptions = (v: Vocab): Array<[string, string]> => v.videoTopics.map((t) => [t.code, t.label]);
export const categoryOptions = (v: Vocab): Array<[string, string]> => v.adCategories.map((c) => [c, CATEGORY_LABELS[c] ?? c]);

/** Plain-language summary of where a campaign's ads may play (D-060). */
export function targetingText(vocab: Vocab, c: { targetTopics?: string[]; onlyMatching?: boolean; excludedTopics?: string[] }) {
  const t = topicNames(vocab, c.targetTopics);
  const parts = [!t ? 'Shows with any video, preferring ones related to its category' : c.onlyMatching ? `Shows only after ${t} videos` : `Prefers ${t} videos`];
  if (c.excludedTopics?.length) parts.push(`never after ${topicNames(vocab, c.excludedTopics)} videos`);
  return `${parts.join('; ')}.`;
}
