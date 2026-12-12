import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';
import { Icon } from './icons';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'danger'
  /** 玻璃面板上的按钮：半透明底，不能用实心变体。 */
  | 'glass'
  /** 透明顶栏压在图片/视频上时的按钮：深色半透明 + 白字。 */
  | 'glassOnMedia';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-brand-fg hover:bg-brand-hover active:bg-brand-active',
  secondary: 'border border-border/70 bg-surface-2/70 text-fg hover:bg-surface-2',
  outline: 'border border-border bg-surface text-fg hover:border-brand/35 hover:bg-surface-2/60',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'bg-danger text-white hover:bg-danger/90',
  glass: 'border border-fg/10 bg-fg/[0.04] text-fg backdrop-blur-md hover:bg-fg/[0.08]',
  glassOnMedia:
    'border border-white/25 bg-black/25 text-white backdrop-blur-md hover:bg-black/35',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-9 gap-1.5 px-3 text-[13px]',
  md: 'h-11 gap-2 px-4 text-sm',
  lg: 'h-12 gap-2 px-6 text-base',
  icon: 'size-11',
  'icon-sm': 'size-9',
};

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
}

/** Class builder so anchors/`<Link>` can look like buttons. */
export function buttonStyles({
  variant = 'primary',
  size = 'md',
  block = false,
  className,
}: ButtonStyleOptions = {}): string {
  return cn(
    'inline-flex select-none items-center justify-center whitespace-nowrap rounded-lg font-medium',
    'transition-[background-color,border-color,color,transform] duration-150 active:translate-y-px',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
    'disabled:pointer-events-none disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
    block && 'w-full',
    className,
  );
}

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    ButtonStyleOptions {
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', block, className, loading, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      className={buttonStyles({ variant, size, block, className })}
      disabled={disabled || loading}
      {...rest}
    >
      {loading && <Icon name="loader" size={16} className="animate-spin" />}
      {children}
    </button>
  );
});
