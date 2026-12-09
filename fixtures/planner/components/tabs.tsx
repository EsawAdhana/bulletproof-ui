export function Tabs({ items, active }: { items: string[]; active: string }) {
  return (
    <div className="mt-8 flex gap-6 border-b border-muted/20 text-sm">
      {items.map((t) => (
        <a key={t} href={`#${t.toLowerCase()}`} className={t === active ? '-mb-px border-b-2 border-brand pb-2 font-medium text-ink' : 'pb-2 text-muted hover:text-ink'}>
          {t}
        </a>
      ))}
    </div>
  );
}
