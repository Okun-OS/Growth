import type { AiProfileContent, AiProfileRole, ImportSuggestions, KnowledgeConflictRef } from '@okun/shared';

export interface CompanyOverview {
  status: { percent: number; checks: { key: string; label: string; done: boolean; required: boolean }[]; missing: { key: string; label: string }[] };
  counts: { documents: number; entries: number; confirmedEntries: number; activeProfiles: number };
  categories: KnowledgeCategory[];
  offers: { id: string; name: string; description: string; status: 'draft' | 'active' | 'archived'; priceText: string; activeCampaigns: number }[];
  profiles: { role: AiProfileRole; name: string; status: 'draft' | 'active'; tone: AiProfileContent['tone']; instructions: string; hasDraft: boolean; version: number }[];
  health: KnowledgeHealth;
  importInfo: { malwareScan: boolean; documentImportAvailable: boolean };
}

export interface KnowledgeCategory {
  id: string;
  name: string;
  systemKey: string | null;
  description: string;
  sortOrder: number;
  total: number;
  confirmed: number;
  review: number;
}

export interface KnowledgeHealth {
  items: { key: string; level: 'warning' | 'info'; title: string; detail: string; linkPath: string }[];
  counts: Record<string, number>;
}

export type KnowledgeStatus = 'draft' | 'confirmed' | 'outdated' | 'archived';

export interface KnowledgeEntryRow {
  id: string;
  title: string;
  body: string;
  status: KnowledgeStatus;
  sourceType: 'manual' | 'website' | 'document' | 'ai' | 'import' | 'conversation';
  sourceUrl: string | null;
  sourceRef: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  sourceStatus: string | null;
  campaignId: string | null;
  offerId: string | null;
  offerName: string | null;
  categoryId: string | null;
  categoryKey: string | null;
  categoryName: string | null;
  validFrom: string | null;
  validUntil: string | null;
  version: number;
  tags: string[];
  ownerUserId: string | null;
  ownerName: string | null;
  createdAt: string;
  updatedAt: string;
  lastReviewedAt: string | null;
  retrievedAt: string | null;
  openConflicts: number;
  expired: boolean;
  usable: boolean;
}

export interface KnowledgeConflict {
  id: string;
  kind: 'price' | 'duplicate';
  subject: string;
  detail: string;
  refs: KnowledgeConflictRef[];
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEntryDetail {
  entry: KnowledgeEntryRow | null;
  sourceExcerpt: string | null;
  versions: { version: number; title: string; body: string; status: KnowledgeStatus; changedByType: string; changedByName: string | null; createdAt: string }[];
  conflicts: KnowledgeConflict[];
}

export interface KnowledgeSourceRow {
  id: string;
  kind: 'website' | 'document';
  title: string;
  url: string | null;
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  status: 'queued' | 'processing' | 'ready' | 'failed' | 'archived';
  error: string | null;
  method: 'ai' | 'rules' | null;
  scanStatus: 'clean' | 'rejected' | 'not_scanned' | 'not_applicable';
  stats: { sections: number; created: number; unchanged: number; dropped: number };
  retrievedAt: string | null;
  createdAt: string;
  entries: number;
  confirmed: number;
}

export interface KnowledgeSourceDetail {
  source: KnowledgeSourceRow & { pages: { ref: string; title: string; status: 'imported' | 'skipped' | 'blocked' | 'failed'; reason?: string; chars?: number }[]; suggestions: ImportSuggestions };
  segments: { position: number; ref: string; heading: string | null; chars: number }[];
}

export interface ProfileIssue {
  level: 'conflict' | 'hint';
  text: string;
}

export interface AiProfilesData {
  profiles: {
    id: string;
    role: AiProfileRole;
    status: 'draft' | 'active';
    version: number;
    active: AiProfileContent;
    draft: AiProfileContent | null;
    draftUpdatedAt: string | null;
    publishedAt: string | null;
    publishedByName: string | null;
    issues: ProfileIssue[];
    scenarios: string[];
  }[];
  systemRules: string[];
}

export interface PreviewResult {
  mode: 'live' | 'testmodus';
  answer: string | null;
  sources: { id: string; title: string; excerpt: string; sourceType: string; sourceUrl: string | null; version: number; lastReviewedAt: string | null; used?: boolean }[];
  uncertainties: string[];
  escalate: boolean;
  escalateReason: string | null;
  claimIssues: string[];
  contextPreview: string;
}
