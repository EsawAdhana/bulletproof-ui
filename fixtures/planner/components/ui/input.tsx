import type { InputHTMLAttributes } from 'react';

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`h-10 rounded-md border border-muted/30 bg-surface px-3 text-sm placeholder:text-muted focus:border-brand focus:outline-none ${className}`}
      {...props}
    />
  );
}
