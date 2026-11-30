/**
 * Strukturierte Ausgaben bei Anthropic: Alle KI-Schemas von OKUN Growth werden auf den unterstützten JSON-Schema-
 * Umfang gebracht (Fehler „For 'array' type, property 'maxItems' is not supported“). Grenzen bleiben als Hinweis in
 * der Beschreibung und werden danach mit Zod geprüft.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { anthropicJsonSchema } from '@okun/integrations';
import { strategySchema } from '../src/modules/campaigns.js';
import { conceptSchema } from '../src/modules/creatives.js';
import { aiPageSchema, rewriteResultSchema } from '../src/modules/pages.js';
import { questionSuggestion } from '../src/modules/forms.js';
import { replyDecisionSchema } from '../src/modules/setter-ai.js';
import { revisionResultSchema } from '../src/modules/setter-insights.js';
import { aiExtraction } from '../src/modules/knowledge-import.js';
import { testAnswerSchema } from '../src/modules/ai-profiles.js';

const FORBIDDEN = ['minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'pattern', 'propertyNames', 'default', 'oneOf', '$schema', 'uniqueItems'];
const FORMATS = ['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid'];

/** Alle Verstöße gegen den von Anthropic unterstützten Umfang (Eigenschaftsnamen werden nicht als Schlüsselwörter gewertet) */
function violations(node: unknown, path = '$'): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => violations(n, `${path}[${i}]`));
  if (!node || typeof node !== 'object') return [];
  const o = node as Record<string, unknown>;
  const out: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === 'properties' || k === '$defs' || k === 'definitions') {
      for (const [name, sub] of Object.entries(v as Record<string, unknown>)) out.push(...violations(sub, `${path}.${k}.${name}`));
      continue;
    }
    if (FORBIDDEN.includes(k)) out.push(`${path}.${k}`);
    if (k === 'minItems' && v !== 0 && v !== 1) out.push(`${path}.minItems=${String(v)}`);
    if (k === 'format' && !FORMATS.includes(String(v))) out.push(`${path}.format=${String(v)}`);
    if (k === 'additionalProperties' && v !== false) out.push(`${path}.additionalProperties`);
    out.push(...violations(v, `${path}.${k}`));
  }
  if ((o.type === 'object' || o.properties) && o.additionalProperties !== false) out.push(`${path}: additionalProperties fehlt`);
  return out;
}

const SCHEMAS = { strategySchema, conceptSchema, aiPageSchema, rewriteResultSchema, questionSuggestion, replyDecisionSchema, revisionResultSchema, aiExtraction, testAnswerSchema };

describe('Strukturierte Ausgaben bei Anthropic', () => {
  it.each(Object.entries(SCHEMAS))('%s enthält nach der Bereinigung nur unterstützte Schlüsselwörter', (_name, schema) => {
    const raw = z.toJSONSchema(schema as z.ZodType, { target: 'draft-7' });
    expect(violations(anthropicJsonSchema(raw))).toEqual([]);
  });

  it('Grenzen wandern als Hinweis in die Beschreibung; Eigenschaften namens „format“ bleiben erhalten', () => {
    const schema = z.object({
      headlines: z.array(z.string().max(30)).min(3).max(15).describe('Anzeigentitel'),
      format: z.enum(['1:1', '9:16']),
      score: z.number().min(0).max(100),
      tags: z.array(z.string()).min(1),
      website: z.string().url(),
      contact: z.string().email(),
      optional: z.string().optional().default('x'),
    });
    const out = anthropicJsonSchema(z.toJSONSchema(schema, { target: 'draft-7' })) as any;
    expect(out.properties.headlines.description).toBe('Anzeigentitel (mindestens 3 Einträge, höchstens 15 Einträge)');
    expect(out.properties.headlines.items.description).toBe('(höchstens 30 Zeichen)');
    expect(out.properties.format.enum).toEqual(['1:1', '9:16']);
    expect(out.properties.score.description).toBe('(mindestens 0, höchstens 100)');
    expect(out.properties.tags.minItems).toBe(1);
    expect(out.properties.contact.format).toBe('email');
    expect(out.additionalProperties).toBe(false);
    expect(violations(out)).toEqual([]);
  });
});
