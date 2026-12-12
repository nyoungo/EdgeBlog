import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { buttonStyles } from '../../components/ui/Button';
import { Icon, type IconName } from '../../components/ui/icons';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import { Centered, Spinner } from '../../components/ui/Feedback';
import { AiAssistant } from '../../components/admin/AiAssistant';
import { cn } from '../../lib/utils';
import { useAuth } from '../../providers/AuthProvider';
import { useSettings } from '../../providers/SettingsProvider';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
}

const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: '内容',
    items: [
      { to: '/admin', label: '概览', icon: 'dashboard', end: true },
      { to: '/admin/posts', label: '文章', icon: 'fileText' },
      { to: '/admin/columns', label: '专栏', icon: 'columns' },
      { to: '/admin/comments', label: '评论', icon: 'message' },
      { to: '/admin/media', label: '媒体', icon: 'image' },
      { to: '/admin/tags', label: '标签', icon: 'tag' },
    ],
  },
  {
    label: '配置',
    items: [
      { to: '/admin/appearance', label: '站点设置', icon: 'palette' },
      { to: '/admin/ai', label: 'AI 设置', icon: 'sparkles' },
      { to: '/admin/wechat', label: '公众号设置', icon: 'globe' },
      { to: '/admin/automation', label: '定时发文', icon: 'wand' },
    ],
  },
  {
    label: '系统',
    items: [{ to: '/admin/account', label: '账号安全', icon: 'lock' }],
  },
];

const ALL_NAV = NAV_GROUPS.flatMap((group) => group.items);

export function AdminLayout() {
  const { user, loading, logout } = useAuth();
  const { settings } = useSettings();
  const location = useLocation();
  const [open, setOpen] = useState(false);

  // 抽屉展开时锁住背景滚动，并在换页后自动收起（手机上否则会一直盖着新页面）。
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (loading) {
    return (
      <Centered className="min-h-dvh">
        <Spinner />
      </Centered>
    );
  }

  if (!user) {
    return <Navigate to="/admin/login" state={{ from: location.pathname }} replace />;
  }

  const current: NavItem =
    ALL_NAV.filter((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)))
      .sort((a, b) => b.to.length - a.to.length)[0] ??
    ({ to: '/admin', label: '概览', icon: 'dashboard', end: true } satisfies NavItem);
  const initial = (user.display_name || user.username).slice(0, 1).toUpperCase();

  const navItemClass = (active: boolean) =>
    cn(
      'group flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] transition-colors',
      active
        ? 'bg-brand/10 font-medium text-brand'
        : 'text-muted hover:bg-surface-2/70 hover:text-fg',
    );

  const sidebar = (
    <nav className="flex flex-col gap-5 p-3">
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          <p className="mb-1.5 px-3 text-[11px] font-medium text-faint">{group.label}</p>
          <div className="flex flex-col gap-0.5">
            {group.items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setOpen(false)}
                className={({ isActive }) => navItemClass(isActive)}
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      name={item.icon}
                      size={16}
                      className={isActive ? 'text-brand' : 'text-faint group-hover:text-muted'}
                    />
                    {item.label}
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-dvh bg-bg">
      {/* desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 self-start flex-col border-r border-border/70 bg-surface md:flex">
        <Link to="/admin" className="flex h-16 items-center gap-2.5 border-b border-border/60 px-4 no-underline">
          <span className="flex size-8 items-center justify-center rounded-lg bg-brand font-display text-[13px] font-semibold text-brand-fg shadow-sm">
            {(settings.site.logo.text || settings.site.name).slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-semibold tracking-tight text-fg">管理后台</span>
            <span className="block truncate text-[11px] text-faint">{settings.site.name}</span>
          </span>
        </Link>
        <div className="flex-1 overflow-y-auto py-2">{sidebar}</div>
        <div className="flex items-center justify-between gap-1 border-t border-border/60 p-2">
          <Link
            to="/"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <Icon name="externalLink" size={15} />
            查看网站
          </Link>
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border/70 bg-bg/85 px-3 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className={buttonStyles({ variant: 'ghost', size: 'icon-sm', className: 'md:hidden' })}
              onClick={() => setOpen((v) => !v)}
              aria-label="切换菜单"
              aria-expanded={open}
            >
              <Icon name={open ? 'close' : 'menu'} size={19} />
            </button>
            <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1.5 text-xs text-faint">
              <span className="hidden sm:inline">管理后台</span>
              <Icon name="chevronRight" size={12} className="hidden text-faint/70 sm:inline" />
              <span className="truncate font-medium text-muted">{current.label}</span>
            </nav>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="hidden items-center gap-2 sm:flex">
              <span className="flex size-7 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-muted ring-1 ring-border/70">
                {initial}
              </span>
              <span className="max-w-40 truncate text-xs text-muted">{user.display_name || user.username}</span>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              className={buttonStyles({ variant: 'ghost', size: 'sm' })}
              title="退出登录"
            >
              <Icon name="logout" size={16} />
              <span className="hidden sm:inline">退出</span>
            </button>
          </div>
        </header>

        {open && (
          <>
            {/* 手机端导航改成浮层抽屉：以前是插在页面流里，一展开就把正文推下去。 */}
            <div
              className="fixed inset-0 top-14 z-20 bg-black/30 backdrop-blur-[2px] md:hidden"
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-x-2 top-[3.75rem] z-40 max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain rounded-2xl border border-border/70 bg-surface shadow-pop md:hidden">
              {sidebar}
              <Link
                to="/"
                onClick={() => setOpen(false)}
                className="flex items-center gap-2 border-t border-border/60 px-5 py-3 text-[13px] text-muted"
              >
                <Icon name="externalLink" size={15} />
                查看网站
              </Link>
            </div>
          </>
        )}

        <main className="flex-1">
          <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8">
            <Suspense
              fallback={
                <Centered className="py-24">
                  <Spinner />
                </Centered>
              }
            >
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      <AiAssistant />
    </div>
  );
}
