import { useEffect, useRef, useState } from 'react';
import type { MediaItem, PublicSettings } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/settings-defaults';
import { Button, buttonStyles } from '../../components/ui/Button';
import { Icon } from '../../components/ui/icons';
import { ActionBar, PageHeader, TabBar } from '../../components/admin/PageChrome';
import { MediaPicker } from '../../components/admin/MediaPicker';
import { cn } from '../../lib/utils';
import { normalizeHeroMedia } from '../../lib/hero-media';
import { normalizeThemeBackground } from '../../lib/theme';
import { api } from '../../lib/api';
import { useDocumentTitle } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';
import { AppearanceContext } from './appearance/context';
import { TAB_COMPONENTS, TAB_DEFS, TAB_MAP } from './appearance/registry';
import type { FieldPath, MediaKind, Namespace, TabId } from './appearance/types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Merge a partial patch into an object (arrays and scalars replace). */
function applyPatch<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlainObject(out[key]) && isPlainObject(value) ? applyPatch(out[key], value) : value;
  }
  return out as T;
}

/** Build "only these fields" patches from the canonical defaults. */
function defaultsPatch(entries: FieldPath[]): Array<[Namespace, unknown]> {
  const byNamespace = new Map<Namespace, unknown>();
  for (const { ns, path } of entries) {
    let value: unknown = DEFAULT_SETTINGS[ns];
    for (const key of path) {
      value = isPlainObject(value) ? value[key] : undefined;
      if (value === undefined) break;
    }
    if (value === undefined) continue;

    if (path.length === 0) {
      byNamespace.set(ns, structuredClone(value));
      continue;
    }

    // Rebuild the nested shape: ['hero','textColor'] -> { hero: { textColor } }
    let branch: unknown = structuredClone(value);
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const key = path[i];
      if (key === undefined) continue;
      branch = { [key]: branch };
    }
    const current = byNamespace.get(ns);
    byNamespace.set(ns, isPlainObject(current) ? applyPatch(current, branch) : branch);
  }
  return [...byNamespace.entries()];
}

/** Split legacy single-field values (hero media, theme background) into the fields the editor writes. */
function normalizeDraft(settings: PublicSettings): PublicSettings {
  const hero = settings.layout.hero;
  const { backgroundMedia, backgroundImage, backgroundVideo } = normalizeHeroMedia(hero);
  const heroChanged = !(
    backgroundMedia === hero.backgroundMedia &&
    backgroundImage === hero.backgroundImage &&
    backgroundVideo === hero.backgroundVideo
  );

  const theme = settings.theme;
  const background = normalizeThemeBackground(theme);
  const themeChanged = !(
    background.backgroundColor === theme.backgroundColor &&
    background.backgroundColorLight === theme.backgroundColorLight &&
    background.backgroundColorDark === theme.backgroundColorDark
  );

  if (!heroChanged && !themeChanged) return settings;

  return {
    ...settings,
    layout: heroChanged
      ? { ...settings.layout, hero: { ...hero, backgroundMedia, backgroundImage, backgroundVideo } }
      : settings.layout,
    theme: themeChanged ? { ...theme, ...background } : theme,
  };
}

/** Dot shown on tabs with unsaved changes. */
function DirtyDot({ className }: { className?: string }) {
  return <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', className ?? 'bg-warning')} aria-hidden="true" />;
}

export function AppearancePage() {
  const { settings, loading, setSettings, reload } = useSettings();
  const { success, error: toastError } = useToast();

  const [draft, setDraft] = useState<PublicSettings>(settings);
  const [tab, setTab] = useState<TabId>('identity');
  /** Namespaces with unsaved changes (the save payload). */
  const [dirty, setDirty] = useState<Set<Namespace>>(new Set());
  /** Tabs with unsaved changes (drives the nav marks). */
  const [dirtyTabs, setDirtyTabs] = useState<Set<TabId>>(new Set());
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [ready, setReady] = useState(false);

  /** Shared media-library dialog; the ref holds the field being edited. */
  const mediaHandler = useRef<(item: MediaItem) => void>(() => {});
  const [pickerKind, setPickerKind] = useState<MediaKind | null>(null);

  useDocumentTitle('站点设置', settings.site.name);

  // Seed the draft once the server config has loaded.
  useEffect(() => {
    if (!loading && !ready) {
      setDraft(normalizeDraft(settings));
      setReady(true);
    }
  }, [loading, ready, settings]);

  const update = <K extends Namespace>(ns: K, value: PublicSettings[K]) => {
    const next = { ...draft, [ns]: value } as PublicSettings;
    setDraft(next);
    setSettings(next); // live preview
    setDirty((prev) => new Set(prev).add(ns));
    setDirtyTabs((prev) => new Set(prev).add(tab));
  };

  const save = async () => {
    if (dirty.size === 0) {
      success('没有需要保存的修改');
      return;
    }
    setSaving(true);
    try {
      for (const ns of dirty) {
        await api.patch(`/settings/${ns}`, draft[ns]);
      }
      success('设置已保存');
      setDirty(new Set());
      setDirtyTabs(new Set());
      await reload();
      setReady(false);
    } catch (err) {
      toastError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  /** Restore only the fields this tab owns, leaving other tabs' edits intact. */
  const resetTab = async () => {
    setResetting(true);
    try {
      const patches = defaultsPatch(TAB_MAP[tab].defaults);
      for (const [ns, patch] of patches) {
        await api.patch(`/settings/${ns}`, patch);
      }

      // Mirror the change locally and keep unsaved edits from other tabs.
      const nextDraft = { ...draft };
      for (const [ns, patch] of patches) {
        Object.assign(nextDraft, { [ns]: applyPatch(draft[ns], patch) });
      }
      setDraft(nextDraft);
      setSettings(nextDraft);

      const remainingTabs = new Set([...dirtyTabs].filter((id) => id !== tab));
      setDirtyTabs(remainingTabs);
      setDirty(new Set([...remainingTabs].flatMap((id) => TAB_MAP[id].namespaces)));
      success('已恢复本页默认设置');
    } catch (err) {
      toastError(err instanceof Error ? err.message : '恢复失败');
    } finally {
      setResetting(false);
    }
  };

  const pickMedia = (kind: MediaKind, onSelect: (item: MediaItem) => void) => {
    mediaHandler.current = onSelect;
    setPickerKind(kind);
  };

  const setSite = (patch: Partial<PublicSettings['site']>) => update('site', { ...draft.site, ...patch });
  const setTheme = (patch: Partial<PublicSettings['theme']>) => update('theme', { ...draft.theme, ...patch });
  const setLayout = (patch: Partial<PublicSettings['layout']>) => update('layout', { ...draft.layout, ...patch });
  const setHeader = (patch: Partial<PublicSettings['layout']['header']>) =>
    setLayout({ header: { ...draft.layout.header, ...patch } });
  const setHero = (patch: Partial<PublicSettings['layout']['hero']>) =>
    setLayout({ hero: { ...draft.layout.hero, ...patch } });
  const setFeatures = (patch: Partial<PublicSettings['features']>) =>
    update('features', { ...draft.features, ...patch });
  const setComments = (patch: Partial<PublicSettings['comments']>) =>
    update('comments', { ...draft.comments, ...patch });
  const setMusic = (patch: Partial<PublicSettings['music']>) => update('music', { ...draft.music, ...patch });
  const setAdvanced = (patch: Partial<PublicSettings['advanced']>) =>
    update('advanced', { ...draft.advanced, ...patch });

  if (!ready) {
    return <div className="py-20 text-center text-sm text-faint">载入中...</div>;
  }

  const currentTab = TAB_MAP[tab];
  const TabView = TAB_COMPONENTS[tab];
  const tabItems = TAB_DEFS.map((def) => ({
    value: def.id,
    label: def.label,
    icon: def.icon,
    marked: dirtyTabs.has(def.id),
  }));

  return (
    <AppearanceContext.Provider
      value={{
        draft,
        update,
        setSite,
        setTheme,
        setLayout,
        setHeader,
        setHero,
        setFeatures,
        setComments,
        setMusic,
        setAdvanced,
        pickMedia,
      }}
    >
      <div className="pb-2">
        <PageHeader
          title="站点设置"
          description="按站点、内容、外观与系统分区管理；改动实时预览，保存后前台永久生效。"
          icon="palette"
          actions={
            <>
              {dirty.size > 0 && (
                <span className="hidden items-center gap-1.5 rounded-full bg-warning/10 px-2.5 py-1 text-xs text-warning sm:inline-flex">
                  <DirtyDot />
                  有未保存的修改
                </span>
              )}
              <a
                href="/"
                target="_blank"
                rel="noreferrer"
                className={buttonStyles({ variant: 'ghost', size: 'sm', className: 'no-underline' })}
              >
                <Icon name="externalLink" size={15} />
                查看前台
              </a>
            </>
          }
        />

        <TabBar items={tabItems} value={tab} onChange={setTab} ariaLabel="设置分组" sticky />

        <div className="mt-5 min-w-0">
          <p className="mb-4 max-w-2xl text-xs leading-relaxed text-muted">{currentTab.hint}</p>

          <TabView />

          <ActionBar
            dirty={dirty.size > 0}
            status={
              <>
                {dirty.size > 0 && <DirtyDot />}
                {dirty.size > 0 ? '有未保存的修改' : '所有修改已保存'}
              </>
            }
          >
            <Button variant="ghost" onClick={() => void resetTab()} loading={resetting}>
              <Icon name="refresh" size={16} /> 恢复本页默认
            </Button>
            <Button onClick={() => void save()} loading={saving} disabled={dirty.size === 0}>
              <Icon name="save" size={16} /> 保存修改
            </Button>
          </ActionBar>
        </div>
      </div>

      <MediaPicker
        open={pickerKind !== null}
        kind={pickerKind ?? 'image'}
        onClose={() => setPickerKind(null)}
        onSelect={(item) => mediaHandler.current(item)}
      />
    </AppearanceContext.Provider>
  );
}
