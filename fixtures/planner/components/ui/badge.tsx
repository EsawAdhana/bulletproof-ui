import type { HTMLAttributes } from 'react';

export function Badge({ className = '', ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={`inline-flex items-center rounded-full bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand ${className}`} {...props} />;
}
