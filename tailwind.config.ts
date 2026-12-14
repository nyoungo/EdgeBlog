import type { Config } from 'tailwindcss';

/**
 * All colors reference CSS custom properties (space separated RGB channels),
 * so the whole palette can be swapped at runtime via `data-theme` + inline vars
 * without recompiling Tailwind. See src/styles/tokens.css.
 */
const withVar = (name: string) => `rgb(var(${name}) / <alpha-value>)`;
// 正文色允许挂一层固定透明度（暗色下用 --c-fg-alpha 压低纯白），`text-fg/80`
// 之类的写法仍可在此基础上继续叠加。
const withAlphaVar = (name: string) =>
  `rgb(var(${name}) / calc(var(${name}-alpha, 1) * <alpha-value>))`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['class', '[data-mode="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: withVar('--c-bg'),
        surface: withVar('--c-surface'),
        'surface-2': withVar('--c-surface-2'),
        border: withVar('--c-border'),
        line: withVar('--c-border'),
        fg: withAlphaVar('--c-fg'),
        muted: withVar('--c-muted'),
        faint: withVar('--c-faint'),
        brand: withVar('--c-brand'),
        accent: withVar('--c-brand'),
        'brand-fg': withVar('--c-brand-fg'),
        'brand-hover': withVar('--c-brand-hover'),
        'brand-active': withVar('--c-brand-active'),
        danger: withVar('--c-danger'),
        success: withVar('--c-success'),
        warning: withVar('--c-warning'),
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        serif: ['var(--font-serif)'],
        heading: ['var(--font-heading)'],
        display: ['var(--font-display)'],
        mono: ['var(--font-mono)'],
      },
      borderRadius: {
        sm: 'calc(var(--radius) * 0.5)',
        DEFAULT: 'var(--radius)',
        lg: 'var(--radius)',
        xl: 'calc(var(--radius) * 1.25)',
        '2xl': 'calc(var(--radius) * 1.5)',
        '3xl': 'calc(var(--radius) * 1.75)',
      },
      maxWidth: {
        content: 'var(--max-width)',
        prose: 'var(--max-width)',
        // 正文测量宽度：44rem ≈ 704px，17px 下约 41 个汉字/行。
        // 不用 ch：ch 随字体变化，中文正文口径会漂。
        reading: 'var(--reading-measure)',
        rail: '20rem',
      },
      fontSize: {
        base: 'var(--font-size-base)',
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      lineHeight: {
        reading: 'var(--line-height)',
      },
      spacing: {
        gutter: 'var(--gutter)',
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        lift: 'var(--shadow-lift)',
        pop: 'var(--shadow-pop)',
      },
      zIndex: {
        sticky: '10',
        header: '30',
        overlay: '40',
        dialog: '50',
        toast: '60',
      },
      keyframes: {
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
      },
      animation: {
        'fade-up': 'fade-up 0.24s cubic-bezier(0.16, 1, 0.3, 1) both',
        'fade-in': 'fade-in 0.18s ease both',
        shimmer: 'shimmer 1.6s infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
