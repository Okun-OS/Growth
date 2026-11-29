/**
 * Team & Berechtigungen (D06, O07): Mitglieder, Rollen, Einladungen. Rollenmatrix siehe docs/ROLLENMATRIX.md.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MailPlus, Trash2, X } from 'lucide-react';
import { formatDateDe, ROLE_LABEL, TENANT_ROLES, type TenantRole } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Notice, Skeleton } from '../../components/ui';

interface Member {
  id: string;
  userId: string;
  email: string;
  displayName: string | null;
  role: TenantRole;
  status: 'active' | 'disabled';
}
interface Invitation {
  id: string;
  email: string;
  role: TenantRole;
  expiresAt: string;
}

const ROLE_HINT: Record<TenantRole, string> = {
  owner: 'Alle Rechte inkl. Vertrag und Abrechnung',
  admin: 'Alle Rechte inkl. Team, Integrationen und Abrechnung',
  marketing: 'Kampagnen, Creatives, Veröffentlichung, Automatisierung',
  sales: 'Leads, Setter und Nachrichten',
  viewer: 'Nur lesen – keine Änderungen',
};

export default function TeamSettings() {
  const { session, role } = useSession();
  const canManage = role === 'owner' || role === 'admin';
  const members = useQuery({ queryKey: ['team'], queryFn: () => apiGet<Member[]>('/api/team') });
  const invites = useQuery({ queryKey: ['team-invitations'], queryFn: () => apiGet<Invitation[]>('/api/team/invitations'), enabled: canManage });
  const inv = { invalidate: [['team'], ['team-invitations']] };
  const invite = useActionMutation<{ email: string; role: TenantRole }>('team.invite', inv);
  const revoke = useActionMutation<{ invitationId: string }>('team.revokeInvitation', inv);
  const changeRole = useActionMutation<{ membershipId: string; role: TenantRole }>('team.changeRole', inv);
  const remove = useActionMutation<{ membershipId: string }>('team.remove', inv);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [newRole, setNewRole] = useState<TenantRole>('marketing');
  const [removing, setRemoving] = useState<Member | null>(null);
  const active = (members.data ?? []).filter((m) => m.status === 'active');

  return (
    <div className="stack" style={{ gap: 18 }}>
      <Card>
        <div className="card__header">
          <h2 className="card__title">Mitglieder</h2>
          {canManage ? (
            <Button variant="primary" icon={<MailPlus size={16} />} onClick={() => setOpen(true)}>
              Person einladen
            </Button>
          ) : null}
        </div>
        {members.isLoading ? <Skeleton height={120} /> : null}
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Rolle</th>
                <th scope="col">
                  <span className="sr-only">Aktionen</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {active.map((m) => {
                const self = m.userId === session?.userId;
                return (
                  <tr key={m.id}>
                    <th scope="row">
                      {m.displayName || m.email} {self ? <Badge tone="neutral">Du</Badge> : null}
                      <span className="muted small" style={{ display: 'block' }}>
                        {m.email}
                      </span>
                    </th>
                    <td>
                      {canManage && m.role !== 'owner' && !self ? (
                        <>
                          <label className="sr-only" htmlFor={`role-${m.id}`}>
                            Rolle von {m.displayName || m.email}
                          </label>
                          <select id={`role-${m.id}`} className="select select--auto" value={m.role} disabled={changeRole.isPending} onChange={(e) => changeRole.mutate({ membershipId: m.id, role: e.target.value as TenantRole })}>
                            {TENANT_ROLES.filter((r) => r !== 'owner').map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABEL[r]}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : (
                        <Badge tone={m.role === 'owner' ? 'orange' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
                      )}
                      <span className="muted small" style={{ display: 'block' }}>
                        {ROLE_HINT[m.role]}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {canManage && m.role !== 'owner' && !self ? (
                        <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setRemoving(m)}>
                          Entfernen
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {canManage ? (
        <Card>
          <h2 className="card__title">Offene Einladungen</h2>
          {invites.data?.length === 0 ? <EmptyState title="Keine offenen Einladungen" /> : null}
          <ul className="list">
            {(invites.data ?? []).map((i) => (
              <li key={i.id} className="list__item">
                <span style={{ flex: 1 }}>
                  {i.email}
                  <span className="muted small" style={{ display: 'block' }}>
                    {ROLE_LABEL[i.role]} · gültig bis {formatDateDe(i.expiresAt.slice(0, 10))}
                  </span>
                </span>
                <Button size="sm" variant="ghost" icon={<X size={14} />} loading={revoke.isPending} onClick={() => revoke.mutate({ invitationId: i.id })}>
                  Widerrufen
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <Notice tone="info">Team und Rollen verwalten Inhaber:innen und Admins.</Notice>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Person einladen"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Abbrechen</Button>
            <Button
              variant="primary"
              loading={invite.isPending}
              disabled={!/^\S+@\S+\.\S+$/.test(email)}
              onClick={() =>
                invite.mutate(
                  { email: email.trim(), role: newRole },
                  {
                    onSuccess: () => {
                      setOpen(false);
                      setEmail('');
                    },
                  },
                )
              }
            >
              Einladung senden
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="E-Mail-Adresse">{(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Rolle" hint={ROLE_HINT[newRole]}>
            {(p) => (
              <select {...p} className="select" value={newRole} onChange={(e) => setNewRole(e.target.value as TenantRole)}>
                {TENANT_ROLES.filter((r) => r !== 'owner').map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <p className="muted small">Die Einladung ist 7 Tage gültig und gilt nur für diese E-Mail-Adresse.</p>
        </div>
      </Modal>

      <Modal
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Zugriff entziehen?"
        footer={
          <>
            <Button onClick={() => setRemoving(null)}>Abbrechen</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate({ membershipId: removing.id }, { onSuccess: () => setRemoving(null) })}>
              Zugriff entziehen
            </Button>
          </>
        }
      >
        <p>{removing?.displayName || removing?.email} verliert sofort den Zugriff auf dieses Unternehmen. Bisherige Aktivitäten bleiben im Verlauf nachvollziehbar.</p>
      </Modal>
    </div>
  );
}
