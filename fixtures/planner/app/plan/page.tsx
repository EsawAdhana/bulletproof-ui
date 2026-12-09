import { PLAN } from '@/lib/courses';

export default function Plan() {
  return (
    <div>
      <h1 className="text-2xl font-semibold">Your plan</h1>
      <p className="mt-2 text-sm text-muted">2026-27, Autumn through Summer.</p>
      <div className="mt-6 space-y-6">
        {PLAN.map((q) => (
          <section key={q.name}>
            <h2 className="text-lg font-semibold">{q.name}</h2>
            <ul className="mt-2 divide-y divide-muted/20 rounded-lg border border-muted/20">
              {q.courses.map((c) => (
                <li key={c.code} className="flex items-baseline justify-between gap-4 px-4 py-3 text-sm">
                  <span>
                    <span className="font-medium">{c.code}</span> <span className="text-muted">{c.title}</span>
                  </span>
                  <span className="shrink-0 text-muted">{c.units} units</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
