import { Prose } from '../components/blog/Prose';
import { PageIntro } from '../components/layout/PageIntro';
import { formatDate } from '../lib/format';
import { useDocumentTitle, useMetaDescription } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';

export function AboutPage() {
  const { settings } = useSettings();
  const about = settings.pages.about;
  useDocumentTitle(about.title, settings.site.name);
  useMetaDescription(settings.site.description);

  return (
    <div className="container-page py-8 sm:py-12">
      <PageIntro
        label="关于"
        title={about.title}
        meta={about.updatedAt ? <>最后更新 {formatDate(about.updatedAt, settings.site.locale)}</> : undefined}
        className="mx-auto max-w-content mb-0 sm:mb-0"
      />
      <div className="mx-auto mt-8 max-w-content sm:mt-10">
        <Prose markdown={about.contentMd} />
      </div>
    </div>
  );
}

export function NotFoundPage() {
  const { settings } = useSettings();
  useDocumentTitle('页面不存在', settings.site.name);
  return (
    <div className="container-page flex flex-col items-center py-24 text-center sm:py-32">
      <span className="font-heading text-6xl tracking-tight text-brand">404</span>
      <h1 className="mt-4 font-heading text-2xl tracking-tight text-fg">页面不存在</h1>
      <p className="mt-2 text-sm text-muted">你访问的页面可能已被移动或删除。</p>
      <a href="/" className="mt-6 text-sm font-medium text-brand hover:underline">
        返回首页
      </a>
    </div>
  );
}
