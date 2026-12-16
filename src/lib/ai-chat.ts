import type {
  AiChatContext,
  AiChatMessage,
  AiChatResult,
  AiChatStreamEvent,
  AiGenerateResult,
  AiGenerateStreamEvent,
} from '@shared/types';
import { ApiError, notifyUnauthorized } from './api';

/** 把 SSE 的一次 `fetch` 错误响应体翻成 ApiError(与 request() 的 401/信封口径一致)。 */
async function errorFromResponse(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => '');
  let message = res.status === 524 ? '边缘等待超时（HTTP 524），请稍后重试' : `请求失败（HTTP ${res.status}）`;
  let code = `HTTP_${res.status}`;
  try {
    const json = JSON.parse(text) as {
      ok?: boolean;
      error?: { code?: string; message?: string };
    };
    if (json.ok === false && json.error?.message) {
      message = json.error.message;
      code = json.error.code || code;
    }
  } catch {
    // 非 JSON 错误体(边缘 524 等)保留状态码描述。
  }
  const error = new ApiError(res.status, code, message);
  if (res.status === 401) notifyUnauthorized(error);
  return error;
}

/**
 * 消费一个 `text/event-stream` 响应:事件之间以空行分隔(`\n\n` 或 `\r\n\r\n`),
 * `data:` 行拼成 JSON 载荷,`: ping` 心跳直接忽略。
 */
async function readSse<TEvent>(res: Response, onEvent: (event: TEvent) => void): Promise<void> {
  if (!res.body) {
    throw new ApiError(0, 'NO_STREAM', '当前浏览器不支持流式响应，请更换浏览器后重试');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleBlock = (block: string): void => {
    const dataLines: string[] = [];
    for (const rawLine of block.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    let event: TEvent;
    try {
      event = JSON.parse(dataLines.join('\n')) as TEvent;
    } catch {
      return;
    }
    if (!event || typeof (event as { type?: unknown }).type !== 'string') return;
    onEvent(event);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        handleBlock(block);
        index = buffer.indexOf('\n\n');
      }
      let crlfIndex = buffer.indexOf('\r\n\r\n');
      while (crlfIndex >= 0) {
        const block = buffer.slice(0, crlfIndex);
        buffer = buffer.slice(crlfIndex + 4);
        handleBlock(block);
        crlfIndex = buffer.indexOf('\r\n\r\n');
      }
    }
    const tail = buffer + decoder.decode();
    if (tail.trim()) handleBlock(tail);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已取消的流不能再 releaseLock,忽略。
    }
  }
}

export interface StreamAiChatOptions {
  context?: AiChatContext;
  signal?: AbortSignal;
  /** 过程事件(phase / thinking / content / action);done 与 error 由本函数处理。 */
  onEvent?: (event: Exclude<AiChatStreamEvent, { type: 'done' } | { type: 'error' }>) => void;
}

/**
 * 调用 POST /api/ai/chat/stream 并消费 SSE。
 *
 * 响应头在整轮工具循环开始前就返回,后续每个事件是一行 `data: <JSON>\n\n`;
 * `: ping` 是心跳注释,直接忽略。收到 error 事件或流在 done 之前结束都会抛错,
 * 调用方据此把已累计的部分内容保留下来并标记中断。
 */
export async function streamAiChat(
  body: { messages: AiChatMessage[]; context?: AiChatContext },
  options: StreamAiChatOptions = {},
): Promise<AiChatResult> {
  const res = await fetch('/api/ai/chat/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!res.ok) throw await errorFromResponse(res);

  const state: { result: AiChatResult | null; error: string | null } = { result: null, error: null };
  await readSse<AiChatStreamEvent>(res, (event) => {
    if (event.type === 'error') {
      state.error = event.message || '生成失败，请稍后重试';
    } else if (event.type === 'done') {
      state.result = event.result;
    } else {
      options.onEvent?.(event);
    }
  });

  if (state.error) throw new Error(state.error);
  if (!state.result) throw new Error('AI 连接中断，未收到完整回复，请重试');
  return state.result;
}

export interface StreamAiGenerateOptions {
  title: string;
  contentMd?: string;
  hint?: string;
  /** 当前分段序号(从 0 开始),用于把累计内容作为 partial 续写。 */
  index: number;
  partial?: string;
  signal?: AbortSignal;
  /** 思考分片(推理模型的 thinking)。 */
  onThinking?: (delta: string) => void;
  /** 正文分片(本段的增量文本,未累计)。 */
  onDelta?: (delta: string) => void;
}

/** 调用 POST /api/ai/generate/stream 生成一段正文并消费 SSE。 */
export async function streamAiGenerate(options: StreamAiGenerateOptions): Promise<AiGenerateResult> {
  const res = await fetch('/api/ai/generate/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      mode: 'content',
      title: options.title.trim(),
      contentMd: options.contentMd ?? '',
      hint: options.hint ?? '',
      partial: options.partial ?? '',
      index: options.index,
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await errorFromResponse(res);

  const state: { result: AiGenerateResult | null; error: string | null } = {
    result: null,
    error: null,
  };
  await readSse<AiGenerateStreamEvent>(res, (event) => {
    if (event.type === 'error') {
      state.error = event.message || '生成失败，请稍后重试';
    } else if (event.type === 'done') {
      state.result = event.result;
    } else if (event.type === 'thinking') {
      if (event.text) options.onThinking?.(event.text);
    } else if (event.type === 'content') {
      if (event.text) options.onDelta?.(event.text);
    }
  });

  if (state.error) throw new Error(state.error);
  if (!state.result) throw new Error('AI 连接中断，未收到完整回复，请重试');
  return state.result;
}
