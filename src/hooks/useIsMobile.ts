import { useEffect, useState } from 'react';

const MOBILE_BREAKPOINT = 640;

/**
 * 响应式断点检测：< 640px 判定为移动端。
 * 使用 matchMedia 监听，SSR 场景下安全回退到窗口宽度。
 */
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < MOBILE_BREAKPOINT;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const query = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = (event: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(event.matches || window.innerWidth < MOBILE_BREAKPOINT);
    };
    onChange(query);
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return isMobile;
}
