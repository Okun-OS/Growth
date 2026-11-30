/**
 * robots.txt nach RFC 9309: Gruppen je User-Agent, Allow/Disallow mit Platzhaltern (*, $),
 * längste Regel gewinnt, bei Gleichstand Allow. Nur „erlaubte Inhalte“ werden importiert (U10).
 */

export interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; pattern: string }[];
  crawlDelay: number | null;
}

export type RobotsPolicy = { kind: 'rules'; groups: RobotsGroup[] } | { kind: 'allow_all' } | { kind: 'disallow_all'; reason: string };

export function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/).slice(0, 5000)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      if (key === 'disallow' && value === '') continue; // leeres Disallow = alles erlaubt
      current.rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${anchored ? '$' : ''}`);
  return re.test(path);
}

function groupsFor(groups: RobotsGroup[], productToken: string): RobotsGroup[] {
  const token = productToken.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
  if (own.length) return own;
  return groups.filter((g) => g.agents.includes('*'));
}

export function isAllowedByRobots(policy: RobotsPolicy, productToken: string, pathWithQuery: string): boolean {
  if (pathWithQuery === '/robots.txt') return true;
  if (policy.kind === 'allow_all') return true;
  if (policy.kind === 'disallow_all') return false;
  const rules = groupsFor(policy.groups, productToken).flatMap((g) => g.rules);
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    if (!patternMatches(r.pattern, pathWithQuery)) continue;
    const len = r.pattern.length;
    if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { allow: r.allow, len };
  }
  return best ? best.allow : true;
}

export function robotsCrawlDelay(policy: RobotsPolicy, productToken: string): number | null {
  if (policy.kind !== 'rules') return null;
  const delays = groupsFor(policy.groups, productToken)
    .map((g) => g.crawlDelay)
    .filter((d): d is number => d !== null);
  return delays.length ? Math.max(...delays) : null;
}
