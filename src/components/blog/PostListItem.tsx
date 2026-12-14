import type { PostSummary } from '@shared/types';
import { LeadCard, PostCard, RowCard, cardGridClass, surfaceClass } from './PostCard';
import { cn } from '../../lib/utils';
import { useSettings } from '../../providers/SettingsProvider';

/**
 * 文章集合：把后台「文章卡片」的风格设置落到列表上。
 *
 * 杂志（默认）沿用「头条卡 + 列表卡」的版式；其余风格复用 PostCard
 * 的网格 / 浮层 / 极简 / 紧凑实现，尺寸、通透度与摘要开关对两者都生效。
 */
export function PostCollection({
  posts,
  lead = false,
  highlight,
}: {
  posts: PostSummary[];
  /** 杂志风格下是否把第一篇放大成头条。 */
  lead?: boolean;
  /** 搜索命中的高亮词。 */
  highlight?: string;
}) {
  const { settings } = useSettings();
  const { cardStyle, cardSize, cardBlur } = settings.layout;

  if (cardStyle === 'magazine') {
    const rest = lead ? posts.slice(1) : posts;
    return (
      <div>
        {lead && posts[0] && <LeadCard post={posts[0]} />}
        {rest.length > 0 && (
          <div
            className={cn(
              'mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl p-1.5 sm:p-2',
              surfaceClass(cardBlur),
            )}
          >
            {rest.map((post) => (
              <RowCard key={post.id} post={post} highlight={highlight} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={cardGridClass(cardStyle, cardSize)}>
      {posts.map((post) => (
        <PostCard key={post.id} post={post} highlight={highlight} />
      ))}
    </div>
  );
}
