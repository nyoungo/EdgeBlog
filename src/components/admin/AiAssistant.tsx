import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type {
  AiArticleImageResult,
  AiChatAction,
  AiChatContext,
  AiChatMessage,
  AiSettingsView,
  MediaItem,
} from '@shared/types';
import { api, setAiRequestBudget, uploadMedia } from '../../lib/api';
import { appendArticleImages, generateArticleInSegments } from '../../lib/ai-article';
import { streamAiChat } from '../../lib/ai-chat';
import { cn } from '../../lib/utils';
import { Icon } from '../ui/icons';
import { Spinner } from '../ui/Feedback';

/** Where the floating button sits, persisted per browser. */
const POS_KEY = 'edgeblog:ai-assistant-pos';
const CHAT_KEY = 'edgeblog:ai-assistant-chat';

const BUTTON_SIZE = 56;
const MARGIN = 8;

interface ChatBubble {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** 推理模型的思考内容(流式累计)。 */
  thinking?: string;
  /** 生成过程中的阶段提示(正在理解、正在执行工具…)。 */
  status?: string;
  /** 该气泡仍在流式生成中。 */
  streaming?: boolean;
  actions?: AiChatAction[];
  error?: boolean;
  /** 分段生成正文的草稿;有值时气泡下方显示「打开文章草稿」。 */
  postId?: number;
  slug?: string;
}

/** 可折叠的思考过程块:生成中默认展开,结束后可收起。 */
function ThinkingBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-border/70 bg-surface/60">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-[11px] font-medium text-muted transition-colors hover:text-fg"
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        <span>{streaming ? '思考中…' : '思考过程'}</span>
        <span className="ml-auto font-normal text-faint">{text.length} 字</span>
      </button>
      {open && (
        <div className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-t border-border/60 px-2 py-1.5 text-[11px] leading-relaxed text-muted">
          {text}
        </div>
      )}
    </div>
  );
}

function clampPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y };
  return {
    x: Math.min(Math.max(MARGIN, x), Math.max(MARGIN, window.innerWidth - BUTTON_SIZE - MARGIN)),
    y: Math.min(Math.max(MARGIN, y), Math.max(MARGIN, window.innerHeight - BUTTON_SIZE - MARGIN)),
  };
}

function initialPosition(): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: MARGIN, y: MARGIN };
  try {
    const raw = window.localStorage.getItem(POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return clampPosition(parsed.x, parsed.y);
      }
    }
  } catch {
    // Ignore corrupted storage.
  }
  return {
    x: Math.max(MARGIN, window.innerWidth - BUTTON_SIZE - 24),
    y: Math.max(MARGIN, window.innerHeight - BUTTON_SIZE - 24),
  };
}

function loadChat(): ChatBubble[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ChatBubble =>
          typeof item === 'object' &&
          item !== null &&
          (item as ChatBubble).role !== undefined &&
          typeof (item as ChatBubble).content === 'string',
      )
      .slice(-40)
      .map((item) => ({ ...item, streaming: false, status: undefined }));
  } catch {
    return [];
  }
}

function contextFromPath(pathname: string): AiChatContext {
  const match = pathname.match(/^\/admin\/posts\/([^/]+)/);
  if (match?.[1] && match[1] !== 'new') {
    return { path: pathname, postSlug: decodeURIComponent(match[1]) };
  }
  return { path: pathname };
}

export function AiAssistant() {
  const location = useLocation();

  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(initialPosition);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window === 'undefined' ? 1024 : window.innerWidth,
    h: typeof window === 'undefined' ? 768 : window.innerHeight,
  }));
  const [bubbles, setBubbles] = useState<ChatBubble[]>(loadChat);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<MediaItem[]>([]);
  const [uploading, setUploading] = useState(false);

  const idRef = useRef(0);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const nextId = () => {
    idRef.current += 1;
    return `bubble-${Date.now().toString(36)}-${idRef.current}`;
  };

  /* --------------------------------------------------------- settings sync */

  const refreshSettings = useCallback(async () => {
    try {
      const { data } = await api.get<AiSettingsView>('/ai/settings');
      setReady(data.ready);
      setAiRequestBudget(data.timeoutMs);
    } catch {
      setReady(false);
    }
  }, []);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings, location.pathname]);

  useEffect(() => {
    const onChange = () => void refreshSettings();
    window.addEventListener('edgeblog:ai-settings-changed', onChange);
    return () => window.removeEventListener('edgeblog:ai-settings-changed', onChange);
  }, [refreshSettings]);

  /* ------------------------------------------------------------- geometry */

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setPos((prev) => clampPosition(prev.x, prev.y));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(POS_KEY, JSON.stringify(pos));
    } catch {
      // Storage may be unavailable (private mode); position just won't persist.
    }
  }, [pos]);

  const panelStyle = useMemo(() => {
    const width = Math.min(400, Math.max(280, viewport.w - MARGIN * 2));
    const height = Math.min(600, Math.max(320, viewport.h - MARGIN * 2));
    // Prefer above the button (right-aligned), leaving a gap so the floating
    // button stays clickable; fall back below when there is no room above.
    let left = pos.x + BUTTON_SIZE - width;
    let top = pos.y - height - MARGIN;
    if (top < MARGIN) top = pos.y + BUTTON_SIZE + MARGIN;
    left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, viewport.w - width - MARGIN));
    top = Math.min(Math.max(MARGIN, top), Math.max(MARGIN, viewport.h - height - MARGIN));
    return { left, top, width, height };
  }, [pos, viewport]);

  /* ------------------------------------------------------------ persistence */

  useEffect(() => {
    try {
      window.sessionStorage.setItem(CHAT_KEY, JSON.stringify(bubbles.slice(-40)));
    } catch {
      // Ignore quota / disabled storage.
    }
  }, [bubbles]);

  useEffect(() => {
    if (!open) return;
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [bubbles, open, sending]);

  /* ---------------------------------------------------------------- drag */

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pos.x,
      originY: pos.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    drag.moved = true;
    setPos(clampPosition(drag.originX + dx, drag.originY + dy));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) setOpen((value) => !value);
  };

  /**
   * 助手调用 start_article_draft 后,由前端分多次请求接力生成正文并写回草稿。
   *
   * 模型只负责建空草稿和给出写作要求,长文正文不再塞进 /ai/chat 一个请求里。
   */
  const generateDraft = async (task: {
    postId: number;
    slug: string;
    title: string;
    hint: string;
    illustrationCount: number;
    cover: boolean;
    coverUrl: string;
  }) => {
    const bubbleId = nextId();
    setBubbles((prev) => [
      ...prev,
      {
        id: bubbleId,
        role: 'assistant',
        content: '',
        thinking: '',
        status: `正在生成《${task.title}》正文…`,
        streaming: true,
        postId: task.postId,
        slug: task.slug,
      },
    ]);
    const patchBubble = (patch: (bubble: ChatBubble) => ChatBubble) => {
      setBubbles((prev) => prev.map((bubble) => (bubble.id === bubbleId ? patch(bubble) : bubble)));
    };
    let partialText = '';
    try {
      const result = await generateArticleInSegments({
        title: task.title,
        hint: task.hint,
        onThinking: (delta) => {
          patchBubble((bubble) => ({ ...bubble, thinking: (bubble.thinking ?? '') + delta }));
        },
        onDelta: (text, segment) => {
          partialText = text;
          patchBubble((bubble) => ({
            ...bubble,
            // 实时显示正在写的正文,并保留阶段提示在下方。
            content: text,
            status: `正在生成《${task.title}》正文…（已写 ${text.trim().length} 字，第 ${segment} 段）`,
          }));
        },
        onProgress: (text, segment) => {
          partialText = text;
          patchBubble((bubble) => ({
            ...bubble,
            content: text,
            status: `正在生成《${task.title}》正文…（已写 ${text.trim().length} 字，第 ${segment} 段）`,
          }));
        },
      });
      let text = result.text.trim();
      if (!text) throw new Error('AI 未返回正文');

      // 配图必须在正文完整落定之后、按最终正文生成并确定性补进正文，
      // 不再让模型在写正文前凭标题猜图。
      const warnings: string[] = [];
      let addedImages = 0;
      if (task.illustrationCount > 0) {
        patchBubble((bubble) => ({
          ...bubble,
          content: text,
          status: '正在根据正文生成配图…',
        }));
        try {
          const { data } = await api.post<AiArticleImageResult>('/ai/article-image', {
            title: task.title,
            contentMd: text,
            kind: 'illustration',
            count: task.illustrationCount,
          });
          const urls = data.images.map((image) => image.url).filter(Boolean);
          if (urls.length > 0) {
            const before = text;
            text = appendArticleImages(text, urls).trim();
            addedImages = urls.filter((url) => !before.includes(url)).length;
          }
        } catch (err) {
          warnings.push(`配图生成失败：${err instanceof Error ? err.message : '未知错误'}`);
        }
      }

      await api.put(`/posts/${task.postId}`, { contentMd: text });

      let coverGenerated = false;
      if (task.cover && !task.coverUrl) {
        patchBubble((bubble) => ({
          ...bubble,
          content: text,
          status: '正在根据正文生成封面…',
        }));
        try {
          const { data } = await api.post<AiArticleImageResult>('/ai/article-image', {
            title: task.title,
            contentMd: text,
            kind: 'cover',
            count: 1,
          });
          const coverUrl = data.images[0]?.url;
          if (coverUrl) {
            await api.put(`/posts/${task.postId}`, { coverUrl });
            coverGenerated = true;
          }
        } catch (err) {
          warnings.push(`封面生成失败：${err instanceof Error ? err.message : '未知错误'}`);
        }
      }

      const extras = [
        addedImages > 0 ? `配图 ${addedImages} 张` : '',
        coverGenerated ? '已生成封面' : '',
      ].filter(Boolean);
      const suffix = extras.length > 0 ? `，${extras.join('，')}` : '';
      const warningText = warnings.length > 0 ? `（${warnings.join('；')}）` : '';
      patchBubble((bubble) => ({
        ...bubble,
        content: result.complete
          ? `《${task.title}》草稿已生成（${text.length} 字，${result.segments} 段${suffix}）。${warningText}`
          : `《${task.title}》已生成 ${result.segments} 段（${text.length} 字${suffix}），可能还没写完，已保存到草稿。${warningText}`,
        status: undefined,
        streaming: false,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : '生成失败';
      let kept = false;
      if (partialText.trim()) {
        try {
          await api.put(`/posts/${task.postId}`, { contentMd: partialText.trim() });
          kept = true;
        } catch {
          /* 保存也失败时按未保留处理 */
        }
      }
      patchBubble((bubble) => ({
        ...bubble,
        content: kept
          ? `《${task.title}》正文生成中断，已保存已写的 ${partialText.trim().length} 字：${message}`
          : `《${task.title}》正文生成失败：${message}`,
        status: undefined,
        streaming: false,
        error: true,
      }));
    }
  };

  /* -------------------------------------------------------------- sending */

  const send = async () => {
    const text = input.trim();
    if (sending || uploading || (!text && attachments.length === 0)) return;

    const parts: string[] = [];
    if (text) parts.push(text);
    for (const item of attachments) {
      const cover = item.thumbnail_url ? `（封面：${item.thumbnail_url}）` : '';
      parts.push(`已上传媒体：${item.url}${cover}`);
    }
    const content = parts.join('\n\n');

    const userBubble: ChatBubble = { id: nextId(), role: 'user', content };
    const assistantId = nextId();
    const history = [...bubbles, userBubble];
    setBubbles([
      ...history,
      { id: assistantId, role: 'assistant', content: '', thinking: '', status: '正在连接…', streaming: true },
    ]);
    setInput('');
    setAttachments([]);
    setSending(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const patchAssistant = (patch: (bubble: ChatBubble) => ChatBubble) => {
      setBubbles((prev) => prev.map((bubble) => (bubble.id === assistantId ? patch(bubble) : bubble)));
    };

    try {
      const messages: AiChatMessage[] = history
        .filter((bubble) => !bubble.error && bubble.content.trim())
        .slice(-20)
        .map((bubble) => ({ role: bubble.role, content: bubble.content.slice(0, 8000) }));
      const result = await streamAiChat(
        { messages, context: contextFromPath(location.pathname) },
        {
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'phase') {
              patchAssistant((bubble) => ({ ...bubble, status: event.phase }));
            } else if (event.type === 'thinking') {
              patchAssistant((bubble) => ({
                ...bubble,
                status: undefined,
                thinking: (bubble.thinking ?? '') + event.text,
              }));
            } else if (event.type === 'content') {
              patchAssistant((bubble) => ({
                ...bubble,
                status: undefined,
                content: bubble.content + event.text,
              }));
            } else if (event.type === 'action') {
              patchAssistant((bubble) => ({
                ...bubble,
                actions: [...(bubble.actions ?? []), event.action],
              }));
            }
          },
        },
      );
      patchAssistant((bubble) => ({
        ...bubble,
        // 流式时已累计了正文(可能包含工具调用前的过渡语);为空才退回最终结果。
        content: bubble.content.trim() ? bubble.content : result.reply,
        actions: result.actions.length > 0 ? result.actions : bubble.actions,
        status: undefined,
        streaming: false,
      }));
      // 助手只创建了空草稿:正文交给前端分段接力生成,别在 /ai/chat 里一次写完。
      const wantsIllustration =
        /配图|插图|图文并茂|带图|加图|配张图|配上图/.test(content) &&
        !/不要配图|不用配图|无需配图|纯文字/.test(content);
      const noIllustration = /不要配图|不用配图|无需配图|纯文字/.test(content);
      const wantsCover =
        /(?:配|加|生成|做|画|要).{0,3}(?:封面|头图)|封面图/.test(content) &&
        !/不要封面|不用封面|无需封面/.test(content);
      const drafts = result.actions
        .filter((action) => action.ok && action.tool === 'start_article_draft' && action.data)
        .map((action) => {
          const rawCount = Number(action.data?.illustrationCount);
          const modelCount = Number.isFinite(rawCount)
            ? Math.max(0, Math.min(3, Math.round(rawCount)))
            : 0;
          const illustrationCount = noIllustration
            ? 0
            : Math.min(3, Math.max(modelCount, wantsIllustration ? 1 : 0));
          return {
            postId: Number(action.data?.postId),
            slug: String(action.data?.slug ?? ''),
            title: String(action.data?.title ?? ''),
            hint: String(action.data?.hint ?? ''),
            illustrationCount,
            cover: action.data?.cover === true || wantsCover,
            coverUrl: String(action.data?.coverUrl ?? ''),
          };
        })
        .filter((task) => Number.isInteger(task.postId) && task.postId > 0 && task.title);
      for (const task of drafts) void generateDraft(task);
    } catch (err) {
      const aborted =
        controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
      const message = aborted
        ? '已停止生成。'
        : err instanceof Error
          ? err.message
          : '请求失败，请稍后重试';
      patchAssistant((bubble) => {
        const kept = bubble.content.trim();
        return {
          ...bubble,
          content: kept ? `${bubble.content}\n\n${message}` : message,
          status: undefined,
          streaming: false,
          error: aborted ? false : !kept,
        };
      });
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  };

  const onPickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const uploaded: MediaItem[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        uploaded.push(await uploadMedia(file));
      }
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (err) {
      setBubbles((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          content: err instanceof Error ? `上传失败：${err.message}` : '上传失败',
          error: true,
        },
      ]);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const clearChat = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBubbles([]);
    setInput('');
    setAttachments([]);
    inputRef.current?.focus();
  };

  if (!ready) return null;

  return (
    <>
      <button
        type="button"
        aria-label={open ? '收起 AI 助手' : '打开 AI 助手'}
        aria-expanded={open}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        style={{ left: pos.x, top: pos.y, width: BUTTON_SIZE, height: BUTTON_SIZE }}
        className={cn(
          'fixed z-[60] flex touch-none items-center justify-center rounded-full',
          'bg-brand text-brand-fg shadow-lg shadow-brand/25 transition-transform',
          'hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
          'cursor-grab active:cursor-grabbing',
        )}
      >
        <Icon name={open ? 'close' : 'sparkles'} size={24} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="AI 助手"
          style={panelStyle}
          className="fixed z-[61] flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
        >
          <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
                <Icon name="sparkles" size={15} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-fg">AI 助手</p>
                <p className="truncate text-[11px] text-faint">可以帮你写文章、传媒体、审评论</p>
              </div>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={clearChat}
                title="清空对话"
                aria-label="清空对话"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Icon name="trash" size={15} />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="收起"
                aria-label="收起"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </header>

          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
            {bubbles.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                <span className="flex size-10 items-center justify-center rounded-2xl bg-brand/10 text-brand">
                  <Icon name="sparkles" size={20} />
                </span>
                <p className="text-sm font-medium text-fg">有什么可以帮你？</p>
                <p className="text-xs leading-relaxed text-muted">
                  例如：「写一篇关于 Cloudflare Workers 的草稿」「把最新评论里的垃圾评论标出来」「给视频设置封面」
                </p>
              </div>
            )}

            {bubbles.map((bubble) => (
              <div
                key={bubble.id}
                className={cn('flex', bubble.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                <div
                  className={cn(
                    'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm leading-relaxed',
                    bubble.role === 'user'
                      ? 'bg-brand text-brand-fg'
                      : bubble.error
                        ? 'bg-danger/10 text-danger'
                        : 'bg-surface-2 text-fg',
                  )}
                >
                  {bubble.thinking && (
                    <ThinkingBlock text={bubble.thinking} streaming={Boolean(bubble.streaming)} />
                  )}
                  {bubble.streaming && !bubble.content && (
                    <span className="flex items-center gap-2 text-xs text-muted">
                      <Spinner className="size-3.5" />
                      {bubble.status || '正在思考…'}
                    </span>
                  )}
                  {bubble.content}
                  {bubble.streaming && bubble.content && (
                    <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-current align-middle opacity-60" />
                  )}
                  {bubble.actions && bubble.actions.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-fg/10 pt-2 text-xs">
                      {bubble.actions.map((action, index) => (
                        <li key={`${bubble.id}-${index}`} className="flex items-start gap-1.5">
                          <Icon
                            name={action.ok ? 'check' : 'alert'}
                            size={13}
                            className={cn('mt-0.5 shrink-0', action.ok ? 'text-emerald-500' : 'text-danger')}
                          />
                          <span className={cn('text-muted', !action.ok && 'text-danger')}>{action.summary}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {bubble.postId && !bubble.error && (
                    <Link
                      to={`/admin/posts/${bubble.slug || bubble.postId}`}
                      onClick={() => setOpen(false)}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                    >
                      <Icon name="fileText" size={13} />
                      打开文章草稿
                    </Link>
                  )}
                </div>
              </div>
            ))}

          </div>

          <div className="border-t border-border p-2.5">
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((item) => (
                  <span
                    key={item.id}
                    className="flex max-w-full items-center gap-1 rounded-lg bg-surface-2 px-2 py-1 text-[11px] text-muted"
                  >
                    <Icon name={item.mime.startsWith('video/') ? 'play' : 'image'} size={12} />
                    <span className="max-w-[160px] truncate">{item.filename || item.url}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((entry) => entry.id !== item.id))}
                      aria-label="移除附件"
                      className="text-faint hover:text-danger"
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-end gap-1.5">
              <input
                ref={fileRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(e) => void onPickFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading || sending}
                title="上传图片或视频"
                aria-label="上传图片或视频"
                className="flex size-9 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
              >
                {uploading ? <Spinner className="size-4" /> : <Icon name="upload" size={17} />}
              </button>
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder="输入消息，Enter 发送，Shift+Enter 换行"
                className="max-h-32 min-h-9 flex-1 resize-none rounded-xl border border-border bg-surface-2/60 px-3 py-2 text-sm text-fg placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30"
              />
              {sending ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  title="停止生成"
                  aria-label="停止生成"
                  className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg transition-colors hover:bg-danger/15 hover:text-danger"
                >
                  <span className="size-3 rounded-[2px] bg-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={uploading || (!input.trim() && attachments.length === 0)}
                  title="发送"
                  aria-label="发送"
                  className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  <Icon name="arrowUp" size={17} />
                </button>
              )}
            </div>
            <p className="mt-1 px-1 text-[10px] text-faint">
              AI 可能出错，执行删除或发布前请确认结果。
            </p>
          </div>
        </div>
      )}
    </>
  );
}
