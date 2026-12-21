import { useEffect, useMemo, useState } from 'react';

export type MovieCoverSize = 'xs' | 'sm' | 'md' | 'lg';

interface MovieCoverProps {
  /** 真实海报地址；为空或加载失败时自动切换为排版海报 */
  src?: string;
  title: string;
  platform?: string;
  size?: MovieCoverSize;
  /** 追加到外层容器的类名；覆盖宽高时使用 !w-11 !h-[58px] 等 important 工具类 */
  className?: string;
}

/** 3:4 竖版电影海报基准尺寸 */
const SIZE_MAP: Record<MovieCoverSize, { width: number; height: number }> = {
  xs: { width: 36, height: 48 },
  sm: { width: 40, height: 54 },
  md: { width: 48, height: 64 },
  lg: { width: 72, height: 96 },
};

/** 沉稳的深色渐变配色，保证白字可读 */
const PALETTES: Array<{ from: string; to: string; text: string; line: string }> = [
  { from: '#1e293b', to: '#334155', text: '#e2e8f0', line: 'rgba(226,232,240,0.45)' },
  { from: '#312e81', to: '#4338ca', text: '#e0e7ff', line: 'rgba(224,231,255,0.45)' },
  { from: '#78350f', to: '#92400e', text: '#fde68a', line: 'rgba(253,230,138,0.45)' },
  { from: '#134e4a', to: '#115e59', text: '#ccfbf1', line: 'rgba(204,251,241,0.45)' },
  { from: '#4c1d95', to: '#5b21b6', text: '#ede9fe', line: 'rgba(237,233,254,0.45)' },
  { from: '#44403c', to: '#57534e', text: '#e7e5e4', line: 'rgba(231,229,228,0.45)' },
];

function hashString(input: string): number {
  let hash = 0;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0;
  }
  return hash;
}

/** 去掉片名号与标点，最多保留 6 字，按 2 字一行排版 */
function useTitleLines(title: string): string[] {
  return useMemo(() => {
    const cleaned = title.replace(/[《》〈〉<>\s·:：,，。.!！?？\-—_]/g, '').slice(0, 6);
    const lines: string[] = [];
    for (let index = 0; index < cleaned.length; index += 2) {
      lines.push(cleaned.slice(index, index + 2));
    }
    return lines.length ? lines : ['无题'];
  }, [title]);
}

export function PosterCover({ src, title, platform = '', size = 'md', className = '' }: MovieCoverProps) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
  }, [src]);

  const lines = useTitleLines(title);
  const dimension = SIZE_MAP[size];
  const showImage = Boolean(src) && !failed;

  const palette = PALETTES[hashString(`${platform}|${title}`) % PALETTES.length];
  const fontSize = size === 'lg' ? 13 : size === 'md' ? 11 : size === 'sm' ? 10 : 9;

  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-md border border-slate-200/80 bg-slate-100 shadow-sm ${className}`}
      style={{ width: dimension.width, height: dimension.height }}
      aria-label={`${title} 海报`}
    >
      {showImage ? (
        <>
          {!loaded ? <div className="absolute inset-0 animate-pulse bg-slate-200" /> : null}
          <img
            src={src}
            alt={title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
            className="h-full w-full object-cover"
          />
        </>
      ) : (
        <div
          className="flex h-full w-full flex-col items-center justify-between"
          style={{ background: `linear-gradient(150deg, ${palette.from} 0%, ${palette.to} 100%)` }}
        >
          <span
            className="mt-[12%] block w-2/5"
            style={{ borderTop: `1px solid ${palette.line}` }}
            aria-hidden="true"
          />
          <div
            className="flex flex-1 flex-col items-center justify-center text-center font-medium leading-tight tracking-wide"
            style={{ color: palette.text, fontSize, padding: '0 2px' }}
          >
            {lines.map((line, index) => (
              <span key={`${line}-${index}`} className="block">
                {line}
              </span>
            ))}
          </div>
          <span
            className="mb-[12%] block w-1/4"
            style={{ borderTop: `1px solid ${palette.line}` }}
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );
}

export default PosterCover;
