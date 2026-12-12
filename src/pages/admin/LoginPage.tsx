import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Icon } from '../../components/ui/icons';
import { LabelPill } from '../../components/layout/PageIntro';
import { useAuth } from '../../providers/AuthProvider';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';

export function LoginPage() {
  const { login } = useAuth();
  const { settings } = useSettings();
  const { success, error: toastError } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { site } = settings;

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requested =
    (location.state as { from?: string } | null)?.from ??
    new URLSearchParams(location.search).get('from') ??
    '/admin';
  // Never send the user to another origin after login.
  const from = requested.startsWith('/') && !requested.startsWith('//') ? requested : '/admin';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const { defaultPassword } = await login(username.trim(), password);
      if (defaultPassword) {
        // Publicly known credential from seed/seed.sql — make the risk explicit.
        toastError('当前仍在使用默认密码，请立即在「账号安全」中更换');
      } else {
        success('登录成功');
      }
      navigate(from, { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : '登录失败';
      setError(message);
      toastError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh bg-bg">
      <aside className="eb-hero-paper relative hidden w-[42%] max-w-lg flex-col justify-between border-r border-border/70 p-10 lg:flex">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand font-display text-[13px] font-semibold text-brand-fg shadow-sm">
            {(site.logo.text || site.name).slice(0, 1).toUpperCase()}
          </span>
          <span className="font-heading text-lg font-semibold tracking-tight text-fg">{site.name}</span>
        </div>

        <div className="max-w-sm">
          {site.tagline && (
            <LabelPill>写作者后台</LabelPill>
          )}
          <p className="mt-5 font-heading text-2xl leading-snug tracking-tight text-fg text-balance">
            {site.tagline || '管理内容、评论与发布节奏。'}
          </p>
          {site.description && (
            <p className="mt-4 text-sm leading-relaxed text-muted">{site.description}</p>
          )}
        </div>

        <p className="text-[11px] text-faint">
          {site.locale || 'zh-CN'} · 仅限站点管理员访问
        </p>
      </aside>

      <main className="flex flex-1 items-center justify-center px-5 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <span className="flex size-9 items-center justify-center rounded-lg bg-brand font-display text-[13px] font-semibold text-brand-fg shadow-sm">
              {(site.logo.text || site.name).slice(0, 1).toUpperCase()}
            </span>
            <span className="font-heading text-base font-semibold tracking-tight text-fg">{site.name}</span>
          </div>

          <h1 className="font-heading text-2xl tracking-tight text-fg">登录管理后台</h1>
          <p className="mt-1.5 text-sm text-muted">使用站点管理员账号继续。</p>

          <form onSubmit={submit} className="mt-8">
            <div className="space-y-4">
              <Input
                label="用户名"
                autoComplete="username"
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
              <Input
                label="密码"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error && (
              <p className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.07] px-3 py-2 text-sm leading-relaxed text-danger">
                <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                {error}
              </p>
            )}
            <Button type="submit" block className="mt-6" loading={loading}>
              登录
            </Button>
          </form>

          <p className="mt-6 text-xs text-faint">
            <a href="/" className="inline-flex items-center gap-1.5 transition-colors hover:text-fg">
              <Icon name="arrowLeft" size={13} />
              返回网站首页
            </a>
          </p>
        </div>
      </main>
    </div>
  );
}
