import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TenantRole } from '@okun/shared';
import { apiGet, apiPost } from './api';

export interface SessionData {
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  themePreference: 'system' | 'dark' | 'light';
  tourCompletedAt: string | null;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  activeTenantId: string | null;
  memberships: { tenantId: string; tenantName: string; role: TenantRole; tenantStatus: string; tenantAccess: 'granted' | 'pending' }[];
}

interface MeResponse {
  session: SessionData | null;
  role?: TenantRole | null;
  authProvider: 'local' | 'supabase';
}

interface SessionCtx {
  loading: boolean;
  session: SessionData | null;
  role: TenantRole | null;
  tenantName: string | null;
  authProvider: 'local' | 'supabase';
  refresh(): Promise<void>;
  setTheme(theme: 'system' | 'dark' | 'light'): Promise<void>;
}

const Ctx = createContext<SessionCtx | null>(null);

export function applyTheme(pref: 'system' | 'dark' | 'light') {
  const resolved = pref === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : pref;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'light' ? '#F5F5F7' : '#080A0D');
  try {
    localStorage.setItem('okun-theme', pref);
  } catch {
    /* Speicher nicht verfügbar */
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['me'], queryFn: () => apiGet<MeResponse>('/api/auth/me'), staleTime: 30_000 });
  const session = q.data?.session ?? null;

  useEffect(() => {
    let pref: 'system' | 'dark' | 'light' = 'dark';
    try {
      pref = (localStorage.getItem('okun-theme') as typeof pref) || 'dark';
    } catch {
      /* ignorieren */
    }
    applyTheme(session?.themePreference ?? pref);
  }, [session?.themePreference]);

  const value: SessionCtx = {
    loading: q.isLoading,
    session,
    role: q.data?.role ?? null,
    tenantName: session?.memberships.find((m) => m.tenantId === session.activeTenantId)?.tenantName ?? null,
    authProvider: q.data?.authProvider ?? 'local',
    async refresh() {
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
    async setTheme(theme) {
      applyTheme(theme);
      if (session) {
        await apiPost('/api/me/theme', { theme });
        await qc.invalidateQueries({ queryKey: ['me'] });
      }
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession außerhalb des SessionProvider');
  return v;
}

export function initials(name: string, email: string): string {
  const src = name.trim() || email.split('@')[0] || '?';
  const parts = src.split(/[\s.\-_]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase();
}
