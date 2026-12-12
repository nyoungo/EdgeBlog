import { Link } from 'react-router-dom';
import { Icon, socialIcon } from '../ui/icons';
import { useSettings } from '../../providers/SettingsProvider';

/** 页脚 colophon：没有卡片和玻璃，只有分栏、细线与链接。 */
export function Footer() {
  const { settings } = useSettings();
  const { site, social, features } = settings;
  const vt = features.viewTransitions;

  const external = (href: string) => /^(?:https?:|mailto:|tel:)/i.test(href);
  const footerLinkClass =
    'inline-flex items-center gap-1.5 text-sm text-muted no-underline transition-colors hover:text-fg';

  return (
    <footer className="mt-16 border-t border-border/80 bg-surface sm:mt-24">
      <div className="container-page py-12 sm:py-16">
        <div className="grid gap-10 md:grid-cols-[minmax(0,1fr)_auto] md:gap-16">
          <div className="max-w-md">
            <Link to="/" viewTransition={vt} className="inline-flex items-center gap-3 no-underline">
              <span className="flex size-9 items-center justify-center rounded-lg bg-brand font-display text-[13px] font-semibold text-brand-fg shadow-sm">
                {(site.logo.text || site.name).slice(0, 1).toUpperCase()}
              </span>
              <span className="font-heading text-xl font-semibold tracking-tight text-fg">
                {site.name}
              </span>
            </Link>
            {site.tagline && (
              <p className="mt-4 text-sm leading-relaxed text-muted">{site.tagline}</p>
            )}
            {social.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-1">
                {social.map((link) => (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={link.label}
                    title={link.label}
                    className="eb-icon-btn"
                  >
                    <Icon name={socialIcon(link.type)} size={17} />
                  </a>
                ))}
              </div>
            )}
          </div>

          <nav aria-label="页脚导航" className="flex flex-wrap gap-x-10 gap-y-3 md:justify-end">
            {site.footerLinks.map((link) => (
              <div key={link.href + link.label}>
                {external(link.href) ? (
                  <a
                    href={link.href}
                    target={/^https?:/i.test(link.href) ? '_blank' : undefined}
                    rel={/^https?:/i.test(link.href) ? 'noopener noreferrer' : undefined}
                    className={footerLinkClass}
                  >
                    {link.label}
                    <Icon name="externalLink" size={11} className="text-faint" />
                  </a>
                ) : (
                  <Link to={link.href} viewTransition={vt} className={footerLinkClass}>
                    {link.label}
                  </Link>
                )}
              </div>
            ))}
            {features.rss && !site.footerLinks.some((link) => /\/rss\.xml(?:$|[?#])/i.test(link.href)) && (
              <a href="/rss.xml" className={footerLinkClass}>
                RSS
                <Icon name="rss" size={13} className="text-faint" />
              </a>
            )}
          </nav>
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-border/70 pt-5 text-[11px] text-faint sm:flex-row sm:items-center sm:justify-between">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {site.footerText && <span>{site.footerText}</span>}
            {site.locale && <span className="text-faint/80">{site.locale}</span>}
          </p>
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="inline-flex w-fit items-center gap-1.5 text-faint transition-colors hover:text-fg"
          >
            回到顶部
            <Icon name="arrowUp" size={12} />
          </button>
        </div>
      </div>
    </footer>
  );
}
