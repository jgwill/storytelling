import { readFileSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { getDefaultStyleGlossary } from './config.js';
import type { StyleGlossary } from './types.js';

export function loadStyleGlossary(path: string): StyleGlossary {
  const terms = z.array(z.string());
  const data = z.object({
    avoid_terms: terms.default([]), preferred_alternatives: z.record(terms).default({}),
    custom_avoid_phrases: terms.default([]), tone_words: z.record(terms).default({}),
    enforcement_level: z.enum(['strict', 'moderate', 'lenient']).default('moderate'),
  }).parse(parse(readFileSync(path, 'utf8')));
  return { avoidTerms: data.avoid_terms, preferredAlternatives: data.preferred_alternatives,
    customAvoidPhrases: data.custom_avoid_phrases, toneWords: data.tone_words, enforcementLevel: data.enforcement_level };
}

export function writeSampleGlossary(path: string): void {
  const g = getDefaultStyleGlossary();
  writeFileSync(path, stringify({ avoid_terms: g.avoidTerms, preferred_alternatives: g.preferredAlternatives,
    custom_avoid_phrases: g.customAvoidPhrases, tone_words: g.toneWords, enforcement_level: g.enforcementLevel }), { flag: 'wx' });
}
