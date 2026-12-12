import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

/**
 * 前台胶囊标签的统一样式。
 *
 * 页头、文章头、后台登录页都用它，避免「同一颗胶囊在某页是白霜、某页是灰底」。
 * 需要渲染成 `<a>` 时直接用 `pillClass` 拼在链接上。
 */
export const pillClass =
  'inline-flex items-center gap-2 rounded-full border border-border/80 bg-surface/80 px-3 py-1 text-xs font-medium text-muted backdrop-blur-md';

/** 品牌色小圆点 + 文字的胶囊标签；用图标代替圆点时传 `dot={false}`。 */
export function LabelPill({
  children,
  dot = true,
  className,
}: {
  children: ReactNode;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span className={cn(pillClass, className)}>
      {dot && <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />}
      {children}
    </span>
  );
}

/**
 * 前台二级页面页头：品牌色小圆点 + 标签胶囊、标题、补充信息。
 *
 * 文章列表、标签、专栏、归档、搜索与专栏详情共用这一套结构，
 * 避免每个页面自己拼「kicker + h1 + 说明」，导致字号与间距不一致。
 */
export function PageIntro({
  label,
  title,
  meta,
  actions,
  className,
}: {
  /** 左上角胶囊里的分类名，例如「索引 / 分类 / 时间线」。 */
  label: ReactNode;
  title: ReactNode;
  /** 标题下方一行补充信息。 */
  meta?: ReactNode;
  /** 右侧操作（例如「全部展开」）。 */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'mb-8 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 sm:mb-10',
        className,
      )}
    >
      <div className="min-w-0">
        <LabelPill>{label}</LabelPill>
        <h1 className="mt-4 font-heading text-3xl tracking-tight text-fg sm:text-4xl">{title}</h1>
        {meta && <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">{meta}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
