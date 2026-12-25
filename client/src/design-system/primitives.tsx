import type { ButtonHTMLAttributes, ReactNode } from 'react';

export function SkipLink({ targetId = 'main-content' }: { targetId?: string }) {
  return (
    <a className="skip-link" href={`#${targetId}`}>
      Skip to main content
    </a>
  );
}

export type BadgeTone = 'success' | 'warning' | 'error' | 'neutral';

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`sf-badge sf-badge-${tone}`}>{children}</span>;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary';
}

export function Button({
  variant = 'primary',
  type = 'button',
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button type={type} className={`sf-btn sf-btn-${variant} ${className}`.trim()} {...props} />
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="sf-card">
      {title ? <h2 className="sf-card-title">{title}</h2> : null}
      {children}
    </section>
  );
}
