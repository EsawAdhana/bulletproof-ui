import { Badge } from '@/components/ui/badge';
import { Chip } from '@/components/ui/chip';
import { COURSES } from '@/lib/courses';

const GERS = ['All', 'WAYS-AQR', 'WAYS-FR', 'WAYS-CE', 'Writing 1'];

export default function Search() {
  return (
    <div>
      <h1 className="text-2xl font-semibold">Search</h1>
      <p className="mt-2 text-sm text-muted">{COURSES.length} courses offered in 2026-27.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {GERS.map((g) => (
          <Chip key={g} selected={g === 'All'}>
            {g}
          </Chip>
        ))}
      </div>
      <ul className="mt-6 space-y-3">
        {COURSES.map((c) => (
          <li key={c.code} className="rounded-lg border border-muted/20 p-4">
            <p className="font-medium">{c.title}</p>
            <p className="mt-1 text-sm text-muted">
              {c.code} · {c.units} units · {c.quarters.join(', ')}
            </p>
            <p className="mt-1 text-sm">
              Rated {c.rating.toFixed(1)} · {c.hours} hrs/week
            </p>
            {c.ger.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {c.ger.map((g) => (
                  <Badge key={g}>{g}</Badge>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
