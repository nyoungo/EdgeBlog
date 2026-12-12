import type { ReactNode } from 'react';
import { Icon, type IconName } from '../ui/icons';
import { cn } from '../../lib/utils';

/**
 * 后台统一页头。所有后台页面（概览、列表、设置）都用同一个结构：
 * 左侧标题 + 一句说明，右侧操作按钮。不要在页面里再手写 h1 + flex 布局。
 */
export function PageHeader({
  title,
  description,
  icon,
  leading,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: IconName;
  /** 页头左侧的额外控件，例如编辑页的返回按钮。 */
  leading?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {leading}
        {icon && (
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
            <Icon name={icon} size={17} />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
          {description && (
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">{description}</p>
          )}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export interface TabItem<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  /** 有未保存改动时显示小圆点。 */
  marked?: boolean;
}

/**
 * 后台统一二级页签：横向、可滚动、下划线指示当前项。
 * 所有页面的「分组切换」都走这一个组件，不再有侧边/顶部两套实现。
 */
export function TabBar<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className,
  sticky = false,
}: {
  items: Array<TabItem<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  sticky?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        '-mx-1 flex gap-0.5 overflow-x-auto px-1 no-scrollbar',
        sticky && 'sticky top-14 z-20 -mt-2 bg-bg/90 py-2 backdrop-blur-md',
        className,
      )}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm transition-colors',
              active
                ? 'bg-brand/10 font-medium text-brand'
                : 'text-muted hover:bg-surface-2/70 hover:text-fg',
            )}
          >
            {item.icon && <Icon name={item.icon} size={15} />}
            {item.label}
            {item.marked && (
              <span
                className={cn('size-1.5 rounded-full', active ? 'bg-brand' : 'bg-warning')}
                aria-hidden="true"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 后台统一底部操作条：设置类页面把「恢复默认 / 保存」固定在这里，
 * 和「站点设置」保持同一套操作逻辑。
 */
export function ActionBar({
  status,
  dirty = false,
  children,
}: {
  status?: ReactNode;
  dirty?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="sticky bottom-4 z-20 mt-6">
      <div className="flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-border/70 bg-surface/95 p-3 shadow-pop backdrop-blur-md">
        {status && (
          <span
            className={cn(
              'mr-auto flex items-center gap-1.5 text-xs',
              dirty ? 'text-warning' : 'text-faint',
            )}
          >
            {status}
          </span>
        )}
        {children}
      </div>
    </div>
  );
}
