import type { ButtonHTMLAttributes } from 'react';

export function Chip({ selected = false, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean }) {
  return (
    <button
      className={`inline-flex h-9 items-center rounded-full border px-3 text-sm ${selected ? 'border-brand bg-brand/10 font-medium text-brand' : 'border-muted/30 text-ink hover:border-muted'} ${className}`}
      {...props}
    />
  );
}
