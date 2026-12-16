import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type {
  AiArticleImageResult,
  AiGenerateResult,
  AiSettingsView,
  ColumnSummary,
  MediaItem,
  PostDetail,
  PostStatus,
  WechatArticleType,
  WechatLengthReport,
  WechatSettingsView,
} from '@shared/types';
import { ApiError, api, setAiRequestBudget } from '../../lib/api';
import { appendArticleImages, generateArticleInSegments } from '../../lib/ai-article';
import { prepareWechatAssets } from '../../lib/wechat-prepare';
import { parseSqlDate } from '../../lib/format';
import { useAsync, useDocumentTitle, useUnsavedChangesGuard } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';
import { Button } from '../../components/ui/Button';
import { Input, Select, Textarea } from '../../components/ui/Field';
import { Switch } from '../../components/ui/Switch';
import { Centered, Spinner } from '../../components/ui/Feedback';
import { Section } from '../../components/ui/Section';
import { Icon } from '../../components/ui/icons';
import { MediaPicker } from '../../components/admin/MediaPicker';
import { PageHeader } from '../../components/admin/PageChrome';
import { MarkdownEditor } from '../../components/admin/MarkdownEditor';

interface FormState {
  title: string;
  slug: string;
  excerpt: string;
  contentMd: string;
  coverUrl: string;
  status: PostStatus;
  publishedAt: string;
  metaTitle: string;
  metaDescription: string;
  ogImage: string;
  featured: boolean;
  tags: string;
  /** 归属专栏：'' = 博客，其余为专栏 id 的字符串形式。 */
  columnId: string;
}

const EMPTY: FormState = {
  title: '',
  slug: '',
  excerpt: '',
  contentMd: '',
  coverUrl: '',
  status: 'draft',
  publishedAt: '',
  metaTitle: '',
  metaDescription: '',
  ogImage: '',
  featured: false,
  tags: '',
  columnId: '',
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Per-tab identity; `crypto.randomUUID()` needs a secure context. */
function newTabId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** Local autosave key per article ("new" for an unsaved draft). */
const DRAFT_PREFIX = 'eb:post-draft:';
const DRAFT_TTL_MS = 1000 * 60 * 60 * 24 * 14;

function sqlToLocalInput(sql: string | null): string {
  const date = parseSqlDate(sql);
  if (!date) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toForm(post: PostDetail): FormState {
  return {
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt ?? '',
    contentMd: post.content_md ?? '',
    coverUrl: post.cover_url ?? '',
    status: post.status,
    publishedAt: sqlToLocalInput(post.published_at),
    metaTitle: post.meta_title ?? '',
    metaDescription: post.meta_description ?? '',
    ogImage: post.og_image ?? '',
    featured: post.featured === 1,
    tags: post.tags.map((t) => t.name).join(', '),
    columnId: post.column_id != null ? String(post.column_id) : '',
  };
}

export function PostEditorPage() {
  const { slug: routeSlug } = useParams();
  const editing = Boolean(routeSlug && routeSlug !== 'new');
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { success, error } = useToast();

  const [form, setForm] = useState<FormState>(EMPTY);
  const [postId, setPostId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(!editing);
  const [saving, setSaving] = useState(false);
  const [picker, setPicker] = useState<null | 'cover' | 'og'>(null);
  const [aiReady, setAiReady] = useState(false);
  /** 生图是否可用：正文写完后按最终正文自动补配图。 */
  const [aiImageReady, setAiImageReady] = useState(false);
  const [aiBusy, setAiBusy] = useState<null | 'excerpt' | 'content'>(null);
  /** 正文分段接力已完成的段数(只用于按钮上显示进度)。 */
  const [aiSegments, setAiSegments] = useState(0);
  const [wechatReady, setWechatReady] = useState(false);
  const [wechatPushing, setWechatPushing] = useState(false);
  const [wechatLength, setWechatLength] = useState<WechatLengthReport | null>(null);
  /** 本次推送的消息类型：图文消息 / 图片消息（贴图）。 */
  const [wechatType, setWechatType] = useState<WechatArticleType>('news');

  const draftKey = `${DRAFT_PREFIX}${routeSlug ?? 'new'}`;
  const [baseline, setBaseline] = useState<string>(() => JSON.stringify(EMPTY));
  const [stashed, setStashed] = useState<FormState | null>(null);
  const dirty = loaded && JSON.stringify(form) !== baseline;

  // 异步回调（公众号推送失败后服务端自动修图）需要读到最新表单值再合并，
  // 不能用闭包里可能已经过期的 form。
  const formRef = useRef(form);
  useEffect(() => {
    formRef.current = form;
  }, [form]);

  // Stashes are tagged with the tab that wrote them: a second, clean editor tab
  // must never wipe another tab's unsaved work.
  const ownerId = useRef(newTabId()).current;

  useDocumentTitle(editing ? '编辑文章' : '新建文章', settings.site.name);

  // Warn before a reload / tab close / in-app navigation would throw away
  // unsaved writing. This site uses declarative <BrowserRouter>, so the shared
  // hook also intercepts internal link clicks (no `useBlocker` available).
  useUnsavedChangesGuard(dirty);

  // Autosave a local copy so a crash, refresh or misclick is recoverable.
  useEffect(() => {
    if (!loaded) return;
    const id = window.setTimeout(() => {
      try {
        if (!dirty) {
          const existing = localStorage.getItem(draftKey);
          if (existing) {
            const owner = (JSON.parse(existing) as { owner?: string }).owner;
            if (owner === undefined || owner === ownerId) localStorage.removeItem(draftKey);
          }
          return;
        }
        localStorage.setItem(draftKey, JSON.stringify({ owner: ownerId, savedAt: Date.now(), form }));
      } catch {
        /* private mode or quota exceeded — autosave is best effort */
      }
    }, 1200);
    return () => window.clearTimeout(id);
  }, [form, dirty, loaded, draftKey, ownerId]);

  // Offer a stashed draft instead of silently showing the server copy.
  useEffect(() => {
    if (!loaded) return;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { savedAt?: number; form?: FormState };
      if (!parsed?.form) return;
      if (parsed.savedAt && Date.now() - parsed.savedAt > DRAFT_TTL_MS) {
        localStorage.removeItem(draftKey);
        return;
      }
      if (JSON.stringify(parsed.form) !== JSON.stringify(form)) setStashed(parsed.form);
    } catch {
      /* unreadable stash — ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, draftKey]);

  useEffect(() => {
    let cancelled = false;
    api
      .get<AiSettingsView>('/ai/settings')
      .then(({ data }) => {
        if (cancelled) return;
        setAiReady(data.ready);
        setAiImageReady(
          data.imageEnabled &&
            Boolean(data.imageModel.trim()) &&
            (data.imageProvider === 'cloudflare'
              ? data.bindingAvailable
              : data.hasImageApiKey),
        );
        // 前端等待上限跟随「AI 设置 → 请求超时」,不能写死 330 秒。
        setAiRequestBudget(data.timeoutMs);
      })
      .catch(() => {
        /* AI is optional — silently hide the helpers */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 公众号推送是否可用（启用 + 已配置），决定编辑器里是否显示推送按钮。
  useEffect(() => {
    let cancelled = false;
    api
      .get<WechatSettingsView>('/wechat/settings')
      .then(({ data }) => {
        if (!cancelled) setWechatReady(data.enabled && data.configured);
      })
      .catch(() => {
        /* 未配置公众号 — 静默隐藏推送入口 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 公众号正文长度预检:微信「2 万字符」统计的是渲染后的 HTML,和 Markdown
  // 字数差好几倍,所以输入停顿后按推送同一套逻辑算一遍,提前暴露超限。
  // 图片消息的正文是纯文本、上限 1000 字,不适用这套 HTML 统计;超限由推送时的
  // validateNewspicContent() 直接报错,不在这里做会和服务端口径不一致的估算。
  useEffect(() => {
    if (!wechatReady || wechatType !== 'news') {
      setWechatLength(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .post<WechatLengthReport>('/wechat/preflight', {
          contentMd: form.contentMd,
          coverUrl: form.coverUrl.trim() || null,
        })
        .then(({ data }) => {
          if (!cancelled) setWechatLength(data);
        })
        .catch(() => {
          if (!cancelled) setWechatLength(null);
        });
    }, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [wechatReady, wechatType, form.contentMd, form.coverUrl]);

  // 专栏列表（含隐藏专栏）：文章可以发到隐藏专栏，编辑时也要能选回原专栏。
  const columns = useAsync(
    () => api.get<ColumnSummary[]>('/columns/admin').then((r) => r.data).catch(() => [] as ColumnSummary[]),
    [],
  );
  const columnOptions = columns.data ?? [];
  const inColumn = form.columnId !== '';

  useAsync(async () => {
    if (!editing || !routeSlug) return null;
    try {
      const { data } = await api.get<PostDetail>(`/posts/${routeSlug}`);
      const next = toForm(data);
      setForm(next);
      setBaseline(JSON.stringify(next));
      setPostId(data.id);
      return data;
    } catch (err) {
      error(err instanceof Error ? err.message : '加载文章失败');
      return null;
    } finally {
      setLoaded(true);
    }
  }, [routeSlug, editing]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const generateAi = async (mode: 'excerpt' | 'content') => {
    if (mode === 'content' && !form.title.trim() && !form.contentMd.trim()) {
      error('请先填写标题或一些要点，再生成正文');
      return;
    }
    if (mode === 'excerpt' && !form.title.trim() && !form.contentMd.trim()) {
      error('请先填写标题或正文，再生成摘要');
      return;
    }
    setAiBusy(mode);
    setAiSegments(0);
    let partialText = '';
    const baseContent = form.contentMd;
    const prefix = baseContent.trim() ? `${baseContent.trimEnd()}\n\n` : '';
    try {
      if (mode === 'excerpt') {
        const { data } = await api.post<AiGenerateResult>('/ai/generate', {
          mode,
          title: form.title.trim(),
          contentMd: form.contentMd,
        });
        set('excerpt', data.text.trim());
        success('摘要已生成');
        return;
      }
      // 正文拆成多次请求接力生成:每次只请求一段,写完一段先写回编辑器,
      // 即使中途失败也保留已生成的部分。
      const result = await generateArticleInSegments({
        title: form.title.trim(),
        contentMd: baseContent,
        onProgress: (text, segment) => {
          partialText = text;
          setAiSegments(segment);
          set('contentMd', `${prefix}${text}`);
        },
      });
      const text = result.text.trim();
      if (!text) throw new Error('AI 未返回正文，请稍后重试');
      let articleContent = `${prefix}${text}`.trimEnd();
      set('contentMd', `${articleContent}\n`);

      // 配图必须基于最终正文生成，并在正文完成后确定性补进正文；
      // 失败只提示，不否定已经生成的文章。
      let addedImages = 0;
      let imageWarning = '';
      if (aiImageReady) {
        try {
          const { data } = await api.post<AiArticleImageResult>('/ai/article-image', {
            title: form.title.trim(),
            contentMd: articleContent,
            kind: 'illustration',
            count: 2,
          });
          const urls = data.images.map((image) => image.url).filter(Boolean);
          if (urls.length > 0) {
            const before = articleContent;
            articleContent = appendArticleImages(articleContent, urls).trim();
            addedImages = urls.filter((url) => !before.includes(url)).length;
            set('contentMd', `${articleContent}\n`);
          }
        } catch (err) {
          imageWarning = `；配图生成失败：${err instanceof Error ? err.message : '未知错误'}`;
        }
      }

      const imageSuffix = addedImages > 0 ? `，配图 ${addedImages} 张` : '';
      success(
        result.complete
          ? `正文已生成（${result.segments} 段${imageSuffix}）${imageWarning}`
          : `正文已生成 ${result.segments} 段，可能还没写完，请检查后继续${imageSuffix}${imageWarning}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI 生成失败';
      if (partialText.trim()) {
        error(`正文生成中断（已保留 ${partialText.trim().length} 字）：${message}`);
      } else {
        error(message);
      }
    } finally {
      setAiBusy(null);
      setAiSegments(0);
    }
  };

  /**
   * 与「保存」完全一致的请求体。
   *
   * 推送前会用它把浏览器侧转换后的正文/封面一起落库，避免两处字段清单漂移
   * （例如新增了 featured/pinned 之类的字段只改一处）。
   */
  const buildPayload = (contentMd: string, coverUrl: string) => ({
    title: form.title.trim(),
    slug: form.slug.trim() || undefined,
    excerpt: form.excerpt.trim(),
    contentMd,
    coverUrl: coverUrl.trim() || null,
    status: form.status,
    publishedAt: form.publishedAt ? new Date(form.publishedAt).toISOString() : null,
    metaTitle: form.metaTitle.trim() || null,
    metaDescription: form.metaDescription.trim() || null,
    ogImage: form.ogImage.trim() || null,
    featured: form.featured,
    tags: form.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    // '' 表示博客文章，后端把它当成 null。
    columnId: form.columnId ? Number(form.columnId) : null,
  });

  const pushToWechat = async () => {
    if (!editing || !postId) {
      error('请先保存文章，再推送到公众号草稿');
      return;
    }
    if (!form.title.trim()) {
      error('标题不能为空');
      return;
    }
    if (wechatType === 'news' && !form.coverUrl.trim()) {
      error('推送图文消息需要封面图，请先设置封面');
      return;
    }
    if (
      wechatType === 'newspic' &&
      !form.coverUrl.trim() &&
      !/!\[[^\]]*\]\([^)]+\)/.test(form.contentMd)
    ) {
      error('推送图片消息至少需要一张图片，请设置封面或在正文中插入图片');
      return;
    }
    setWechatPushing(true);
    try {
      // 免费版 Worker 只有 10ms CPU，服务端 wasm 转图会被边缘终止（Error 1102）。
      // 所以先在浏览器里把封面/正文图转成微信能直接接收的 jpg，再落库、推送。
      const prepared = await prepareWechatAssets({
        contentMd: form.contentMd,
        coverUrl: form.coverUrl.trim(),
      });
      // 推送接口按文章 ID 从库里读取，先把未保存的修改（或转换结果）落库。
      if (dirty || prepared.changed) {
        await api.put<PostDetail>(`/posts/${postId}`, buildPayload(prepared.contentMd, prepared.coverUrl));
        const next = { ...formRef.current, contentMd: prepared.contentMd, coverUrl: prepared.coverUrl };
        formRef.current = next;
        setForm(next);
        setBaseline(JSON.stringify(next));
      }
      const { data } = await api.post<{
        updated: boolean;
        articleType: WechatArticleType;
        imageCount: number;
        droppedImages?: number;
        repaired: boolean;
        contentMd?: string;
        coverUrl?: string | null;
      }>(`/wechat/posts/${postId}/draft`, { articleType: wechatType });
      // 服务端自动修复过图片时会改写正文/封面地址，必须同步回编辑器，
      // 否则下一次保存会把修复前的旧图地址覆盖回去，推送又失败。
      if (data.repaired && data.contentMd !== undefined) {
        const next = { ...formRef.current, contentMd: data.contentMd, coverUrl: data.coverUrl ?? '' };
        formRef.current = next;
        setForm(next);
        setBaseline(JSON.stringify(next));
      }
      const fixed = data.repaired ? '，图片已自动修复' : '';
      const skipped = prepared.warnings.length
        ? `；${prepared.warnings.length} 张图片未能在浏览器侧转换`
        : '';
      const dropped = data.droppedImages
        ? `；忽略 ${data.droppedImages} 个无效图片地址`
        : '';
      const unit = data.articleType === 'newspic' ? '张图片' : '张正文图';
      success(
        data.updated
          ? `已更新公众号草稿（同步 ${data.imageCount} ${unit}${fixed}${skipped}${dropped}）`
          : `已推送到公众号草稿（同步 ${data.imageCount} ${unit}${fixed}${skipped}${dropped}）`,
      );
    } catch (err) {
      error(err instanceof ApiError ? err.message : '推送失败');
    } finally {
      setWechatPushing(false);
    }
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!form.title.trim()) {
      error('标题不能为空');
      return;
    }
    if (form.status === 'scheduled' && !form.publishedAt) {
      error('定时发布需要设置发布时间');
      return;
    }
    setSaving(true);
    try {
      const payload = buildPayload(form.contentMd, form.coverUrl);

      if (editing && postId) {
        await api.put<PostDetail>(`/posts/${postId}`, payload);
        setBaseline(JSON.stringify(form));
        // Clear our own stash; a different tab's unsaved copy stays intact.
        try {
          const existing = localStorage.getItem(draftKey);
          if (existing && (JSON.parse(existing) as { owner?: string }).owner === ownerId) {
            localStorage.removeItem(draftKey);
          }
        } catch {
          /* ignore unreadable entries */
        }
        success('文章已保存');
      } else {
        const { data } = await api.post<PostDetail>('/posts', payload);
        success('文章已创建');
        navigate(`/admin/posts/${data.slug}`, { replace: true });
      }
    } catch (err) {
      error(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) {
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  }

  const aiToolbar = aiReady ? (
    <>
      <button
        type="button"
        disabled={aiBusy !== null}
        onClick={() => void generateAi('content')}
        title={
          aiImageReady
            ? '让 AI 分段撰写正文，写完后再根据最终正文自动配 2 张图'
            : '让 AI 分段撰写正文，生成内容会追加到末尾'
        }
        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-brand transition-colors hover:bg-brand/10 disabled:opacity-60"
      >
        <Icon name="sparkles" size={13} />
        {aiBusy === 'content' ? (aiSegments > 0 ? `生成中（${aiSegments} 段）` : '生成中…') : 'AI 生成正文'}
      </button>
    </>
  ) : null;

  return (
    <form onSubmit={submit} className="w-full pb-24">
      {stashed && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/5 px-4 py-3 text-sm">
          <Icon name="alert" size={16} className="text-warning" />
          <span className="text-fg">检测到上次未保存的本地草稿。</span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setForm(stashed);
                setStashed(null);
                success('已恢复本地草稿');
              }}
            >
              恢复草稿
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setStashed(null);
                localStorage.removeItem(draftKey);
              }}
            >
              丢弃
            </Button>
          </div>
        </div>
      )}
      <PageHeader
        leading={
          <Link
            to="/admin/posts"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            aria-label="返回文章列表"
          >
            <Icon name="arrowLeft" size={18} />
          </Link>
        }
        title={editing ? '编辑文章' : '新建文章'}
        description={editing ? '修改后点击保存；公众号推送使用当前编辑器里的最新内容。' : '写好后可直接保存为草稿，或发布到站点。'}
        icon="fileText"
        actions={
          <>
            {dirty && (
              <span className="hidden items-center gap-1.5 text-xs text-warning sm:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                未保存
              </span>
            )}
            {wechatReady && wechatLength && (
              <span
                className={`hidden items-center gap-1.5 text-xs sm:inline-flex ${
                  wechatLength.ok ? 'text-faint' : 'text-danger'
                }`}
                title={`公众号 content ${wechatLength.chars} 字符(上限 ${wechatLength.limitChars},原文 Markdown ${wechatLength.markdownChars} 字符);正文(含封面) ${wechatLength.bodyChars} 字符,小程序卡片 ${wechatLength.cardChars} 字符;可见文字 ${wechatLength.visibleChars} 字符,标签与样式占 ${wechatLength.chars - wechatLength.visibleChars} 字符`}
              >
                <Icon name={wechatLength.ok ? 'globe' : 'alert'} size={13} />
                <span>
                  公众号 {wechatLength.chars} / {wechatLength.limitChars} 字符
                  {wechatLength.cardChars > 0 ? `（卡片 ${wechatLength.cardChars}）` : ''}
                  {wechatLength.ok ? '' : `(需删减 ${wechatLength.overChars})`}
                </span>
              </span>
            )}
            {editing && wechatReady && (
              <>
                <Select
                  aria-label="公众号推送类型"
                  value={wechatType}
                  onChange={(e) => setWechatType(e.target.value as WechatArticleType)}
                  wrapperClassName="w-36"
                  className="h-10 py-0 text-xs"
                  title="图文消息按文章排版推送；图片消息（贴图）只发图片与纯文字"
                >
                  <option value="news">图文消息</option>
                  <option value="newspic">图片消息（贴图）</option>
                </Select>
                <Button
                  type="button"
                  variant="secondary"
                  loading={wechatPushing}
                  disabled={saving}
                  onClick={() => void pushToWechat()}
                >
                  <Icon name="globe" size={16} />
                  推送到公众号草稿
                </Button>
              </>
            )}
            <Button type="submit" loading={saving}>
              <Icon name="save" size={16} />
              保存
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
        <div className="space-y-4">
          <Input
            value={form.title}
            onChange={(e) => set('title', e.target.value)}
            placeholder="文章标题"
            className="h-12 text-lg font-semibold"
            required
          />

          <MarkdownEditor
            value={form.contentMd}
            onChange={(next) => set('contentMd', next)}
            onSave={() => void submit()}
            extraToolbar={aiToolbar}
          />
        </div>

        <aside className="space-y-4">
          <Section title="发布设置" description="决定文章出现在哪里、何时上线。" icon="upload">
            <Select
              label="发布到"
              value={form.columnId}
              onChange={(e) => set('columnId', e.target.value)}
              hint={
                inColumn
                  ? '专栏文章只出现在该专栏页与全站搜索，不进入博客列表、标签、归档和 RSS。'
                  : '博客文章进入首页、文章列表、标签与归档。'
              }
            >
              <option value="">博客</option>
              {columnOptions.map((column) => (
                <option key={column.id} value={String(column.id)}>
                  {column.name}
                  {column.visible === 1 ? '' : '（隐藏）'}
                </option>
              ))}
            </Select>
            <Select label="状态" value={form.status} onChange={(e) => set('status', e.target.value as PostStatus)}>
              <option value="draft">草稿</option>
              <option value="published">发布</option>
              <option value="scheduled">定时发布</option>
            </Select>
            <Input
              label={form.status === 'scheduled' ? '发布时间' : '发布时间（可选）'}
              type="datetime-local"
              value={form.publishedAt}
              onChange={(e) => set('publishedAt', e.target.value)}
              hint={form.status === 'published' && !form.publishedAt ? '留空则立即发布' : undefined}
            />
            {!inColumn && (
              <Switch
                checked={form.featured}
                onChange={(v) => set('featured', v)}
                label="设为精选"
                description="显示在首页精选模块"
              />
            )}
          </Section>

          <Section title="文章信息" description="Slug、摘要和标签。" icon="fileText">
            <Input
              label="Slug"
              value={form.slug}
              onChange={(e) => set('slug', e.target.value)}
              placeholder="自动根据标题生成"
              hint="留空自动生成"
            />
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-fg">摘要</span>
                {aiReady && (
                  <button
                    type="button"
                    disabled={aiBusy !== null}
                    onClick={() => void generateAi('excerpt')}
                    title="让 AI 依据标题/正文撰写摘要"
                    className="inline-flex items-center gap-1 text-xs font-medium text-brand transition-opacity hover:opacity-80 disabled:opacity-60"
                  >
                    <Icon name="sparkles" size={13} />
                    {aiBusy === 'excerpt' ? '生成中…' : 'AI 生成'}
                  </button>
                )}
              </div>
              <Textarea
                value={form.excerpt}
                onChange={(e) => set('excerpt', e.target.value)}
                rows={3}
                placeholder="留空自动摘取正文"
              />
            </div>
            {!inColumn && (
              <Input
                label="标签"
                value={form.tags}
                onChange={(e) => set('tags', e.target.value)}
                placeholder="用逗号分隔，如：React, 教程"
              />
            )}
            {inColumn && (
              <p className="text-xs text-faint">专栏文章不参与标签体系；发布到博客后才可以加标签。</p>
            )}
          </Section>

          <Section title="封面图" description="用于列表卡片与分享缩略图。" icon="image">
            <div className="flex flex-col gap-2">
              {form.coverUrl && (
                <img src={form.coverUrl} alt="封面预览" className="aspect-video w-full rounded-xl object-cover ring-1 ring-fg/10" />
              )}
              <div className="flex gap-2">
                <Input
                  value={form.coverUrl}
                  onChange={(e) => set('coverUrl', e.target.value)}
                  placeholder="图片 URL"
                  wrapperClassName="flex-1"
                />
                <Button type="button" variant="secondary" size="sm" onClick={() => setPicker('cover')} className="mt-0">
                  选择
                </Button>
              </div>
            </div>
          </Section>

          <Section title="SEO 与分享" description="搜索引擎与社交平台读取的标题、描述和图片。" icon="search">
            <Input label="SEO 标题" value={form.metaTitle} onChange={(e) => set('metaTitle', e.target.value)} placeholder="留空使用文章标题" />
            <Textarea
              label="SEO 描述"
              value={form.metaDescription}
              onChange={(e) => set('metaDescription', e.target.value)}
              rows={2}
              placeholder="留空使用摘要"
            />
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium text-fg">分享图（OG）</span>
              <div className="flex gap-2">
                <Input value={form.ogImage} onChange={(e) => set('ogImage', e.target.value)} placeholder="图片 URL" wrapperClassName="flex-1" />
                <Button type="button" variant="secondary" size="sm" onClick={() => setPicker('og')}>
                  选择
                </Button>
              </div>
            </div>
          </Section>
        </aside>
      </div>

      <MediaPicker
        open={picker !== null}
        onClose={() => setPicker(null)}
        onSelect={(item: MediaItem) => {
          if (picker === 'cover') set('coverUrl', item.url);
          else if (picker === 'og') set('ogImage', item.url);
        }}
      />
    </form>
  );
}
