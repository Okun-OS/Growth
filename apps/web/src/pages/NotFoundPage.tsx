import { Link } from 'react-router';
import { Compass } from 'lucide-react';
import { EmptyState } from '../components/ui';

export default function NotFoundPage() {
  return (
    <div className="page">
      <EmptyState icon={<Compass size={32} />} title="Seite nicht gefunden" text="Diese Seite existiert nicht oder wurde verschoben." action={<Link className="btn btn--primary" to="/overview">Zur Übersicht</Link>} />
    </div>
  );
}
