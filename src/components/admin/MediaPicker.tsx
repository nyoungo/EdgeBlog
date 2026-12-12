import { useRef, useState } from 'react';
import type { MediaItem } from '@shared/types';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Field';
import { Centered, EmptyState, Skeleton, Spinner } from '../ui/Feedback';
import { Icon } from '../ui/icons';
import { api, qs, uploadMedia } from '../../lib/api';
import { COMPRESS_OPTIONS, FORMAT_OPTIONS, compressImage, getCompressLevel, getImageFormat, setCompressLevel, setImageFormat, type CompressLevel, type ImageFormat } from '../../lib/image-compress';
import { useAsync } from '../../hooks';
import { useToast } from '../../providers/ToastProvider';

export function MediaPicker({
  open,
  onClose,
  onSelect,
  kind = 'image',
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (item: MediaItem) => void;
  /** Restrict the library to images (default) or videos. */
  kind?: 'image' | 'video';
}) {
  const { success, error } = useToast();
  const [page, setPage] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [compress, setCompress] = useState<CompressLevel>(getCompressLevel);
  const [format, setFormat] = useState<ImageFormat>(getImageFormat);
  const fileRef = useRef<HTMLInputElement>(null);
  const videoOnly = kind === 'video';

  const { data, loading, reload } = useAsync(
    () => api.get<MediaItem[]>(`/media${qs({ page, perPage: 18, kind })}`),
    [page, kind],
  );

  const items = data?.data ?? [];
  const meta = data?.meta;

  const onUpload = async (file: File) => {
    setUploading(true);
    try {
      // Video is uploaded as-is; canvas compression only applies to images.
      const payload = file.type.startsWith('image/') ? await compressImage(file, compress, format) : file;
      const item = await uploadMedia(payload);
      success('上传成功');
      reload();
      onSelect(item);
      onClose();
    } catch (err) {
      error(err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const onCompressChange = (level: CompressLevel) => {
    setCompress(level);
    setCompressLevel(level);
  };

  const onFormatChange = (value: ImageFormat) => {
    setFormat(value);
    setImageFormat(value);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={videoOnly ? '选择视频' : '选择媒体'}
      description={videoOnly ? '从媒体库中选择视频，或上传新视频' : '从媒体库中选择，或上传新图片'}
      className="max-w-2xl"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="upload" size={15} />
            {videoOnly ? '上传视频' : '上传图片'}
          </Button>
          {!videoOnly && (
            <>
              <Select
                aria-label="图片格式"
                title="图片上传格式"
                value={format}
                onChange={(e) => onFormatChange(e.target.value as ImageFormat)}
                className="w-28 py-1.5 text-xs"
              >
                {FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="压缩质量"
                value={compress}
                onChange={(e) => onCompressChange(e.target.value as CompressLevel)}
                className="w-32 py-1.5 text-xs"
              >
                {COMPRESS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={videoOnly ? 'video/mp4,video/webm' : 'image/*'}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void onUpload(file);
          }}
        />
        {meta && <span className="text-xs text-faint">共 {meta.total} 个文件</span>}
      </div>

      {loading && !data ? (
        <Centered className="py-10">
          <Spinner />
        </Centered>
      ) : items.length === 0 ? (
        <EmptyState
          icon={videoOnly ? 'play' : 'image'}
          title="媒体库为空"
          description={videoOnly ? '上传第一个视频吧。' : '上传第一张图片吧。'}
        />
      ) : (
        <div className="grid max-h-[50vh] grid-cols-3 gap-3 overflow-y-auto sm:grid-cols-4">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item);
                onClose();
              }}
              className="group overflow-hidden rounded-lg border border-border transition-colors hover:border-brand"
              title={item.filename ?? item.key}
            >
              {item.mime.startsWith('video/') ? (
                item.thumbnail_url ? (
                  <img
                    src={item.thumbnail_url}
                    alt={item.filename ?? ''}
                    loading="lazy"
                    className="aspect-square w-full object-cover"
                  />
                ) : (
                  <video
                    src={`${item.url}#t=0.1`}
                    muted
                    playsInline
                    preload="metadata"
                    className="aspect-square w-full object-cover"
                  />
                )
              ) : (
                <img src={item.url} alt={item.filename ?? ''} loading="lazy" className="aspect-square w-full object-cover" />
              )}
            </button>
          ))}
        </div>
      )}

      {meta && meta.totalPages && meta.totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <Icon name="chevronLeft" size={15} />
            上一页
          </Button>
          <span className="text-xs text-faint">
            {meta.page} / {meta.totalPages}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={page >= meta.totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            下一页
            <Icon name="chevronRight" size={15} />
          </Button>
        </div>
      )}
    </Modal>
  );
}

export function SkeletonGrid({ count = 12 }: { count?: number }) {
  return (
    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="overflow-hidden rounded-2xl border border-border/70 bg-surface">
          <Skeleton className="aspect-square w-full rounded-none" />
          <div className="space-y-1 px-1.5 py-1">
            <Skeleton className="h-3 w-3/4 rounded-sm" />
            <Skeleton className="h-2.5 w-1/2 rounded-sm" />
          </div>
        </div>
      ))}
    </div>
  );
}
