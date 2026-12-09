export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-muted/20 p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
    </div>
  );
}
