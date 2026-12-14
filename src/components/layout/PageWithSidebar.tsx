import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { useSettings } from '../../providers/SettingsProvider';
import { Sidebar, hasVisibleSidebarCards, sidebarOmitFor } from '../blog/Sidebar';

/**
 * Standard public-page container. Renders the page inside the site shell and,
 * when `layout.sidebar` is `left`/`right`, docks the index rail beside it.
 * Below the `lg` breakpoint the rail always stacks underneath the content.
 * 侧栏卡片全部关闭时，这一列也不再渲染，避免正文旁留白。
 * 页面本身就在展示某类索引时（`/tags` / `/columns`），该卡片不再重复。
 */
export function PageWithSidebar({
  children,
  className,
  afterHero = false,
}: {
  children: ReactNode;
  className?: string;
  /** Extra breathing room when the page opens with a full-bleed hero. */
  afterHero?: boolean;
}) {
  const { settings } = useSettings();
  const { pathname } = useLocation();
  const position = settings.layout.sidebar;
  const omit = sidebarOmitFor(pathname);
  const showRail = position !== 'none' && hasVisibleSidebarCards(settings.layout.sidebarModules, omit);
  const spacing = afterHero ? 'pb-12 pt-12 sm:pb-16 sm:pt-20' : 'py-10 sm:py-14';

  if (!showRail) {
    return <div className={cn('container-page', spacing, className)}>{children}</div>;
  }

  return (
    <div className={cn('container-page', spacing, className)}>
      <div
        className={cn(
          'flex flex-col gap-8 lg:gap-12',
          'lg:flex-row lg:items-start',
          position === 'left' && 'lg:flex-row-reverse',
        )}
      >
        <div className="min-w-0 flex-1">{children}</div>
        <aside className="w-full shrink-0 lg:w-64">
          <div className="rail-sticky">
            <Sidebar omit={omit} />
          </div>
        </aside>
      </div>
    </div>
  );
}
