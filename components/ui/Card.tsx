import { forwardRef, useId, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * ❖ Card — from the `.card` styles: white, 1px #E5E5E5 border, 10px radius.
 * Figma pads cards 15–18px; snapped to 16px. Tones cover the danger zone, AI summary,
 * warning alert and info cards in the designs.
 */
export type CardTone = 'default' | 'danger' | 'ai' | 'warning' | 'info';
export type CardPadding = 'none' | 'sm' | 'md';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode;
  description?: ReactNode;
  /** Buttons or links in the header's right side. */
  actions?: ReactNode;
  tone?: CardTone;
  padding?: CardPadding;
  /** Heading level for the title, to keep the page outline correct. */
  headingLevel?: 2 | 3 | 4;
  children?: ReactNode;
}

const tones: Record<CardTone, { box: string; title: string }> = {
  default: { box: 'bg-surface border-line', title: 'text-ink' },
  danger: { box: 'bg-surface border-danger-line', title: 'text-danger-strong' },
  ai: { box: 'bg-ai-faint border-ai-line', title: 'text-ai-strong' },
  warning: { box: 'bg-warning-faint border-warning-line', title: 'text-warning-strong' },
  info: { box: 'bg-info-faint border-info-line', title: 'text-ink' },
};

const paddings: Record<CardPadding, string> = { none: 'p-0', sm: 'p-3', md: 'p-4' };

export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  {
    title,
    description,
    actions,
    tone = 'default',
    padding = 'md',
    headingLevel = 3,
    className,
    children,
    ...rest
  },
  ref,
) {
  const titleId = useId();
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const t = tones[tone];
  return (
    <section
      ref={ref}
      aria-labelledby={title ? titleId : undefined}
      className={cn('rounded-lg border', t.box, paddings[padding], className)}
      {...rest}
    >
      {(title || actions) && (
        <div className="mb-2 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <Heading id={titleId} className={cn('text-md font-semibold', t.title)}>
                {title}
              </Heading>
            )}
            {description && <p className="text-sm text-ink-500">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
});
