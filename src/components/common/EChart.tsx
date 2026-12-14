import * as echarts from 'echarts';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

export interface EChartHandle {
  exportToPng: (filename: string) => void;
  getInstance: () => echarts.ECharts | null;
}

interface EChartProps {
  option: echarts.EChartsOption;
  className?: string;
  onChartClick?: (params: echarts.ECElementEvent) => void;
  ariaLabel?: string;
}

/**
 * 原生 ECharts 封装：
 * - ResizeObserver 自适应容器尺寸
 * - 卸载时 dispose，避免内存泄漏
 * - forwardRef 暴露高清 PNG 导出
 * - 点击回调通过 ref 保持最新引用，避免闭包陈旧
 */
export const EChart = forwardRef<EChartHandle, EChartProps>(function EChart(
  { option, className, onChartClick, ariaLabel },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef<((params: echarts.ECElementEvent) => void) | undefined>(onChartClick);

  useEffect(() => {
    clickHandlerRef.current = onChartClick;
  }, [onChartClick]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const chart = echarts.init(element, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const handleClick = (params: unknown) => {
      clickHandlerRef.current?.(params as echarts.ECElementEvent);
    };
    chart.on('click', handleClick);

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
      chart.off('click', handleClick);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true });
  }, [option]);

  useImperativeHandle(
    ref,
    () => ({
      exportToPng: (filename: string) => {
        const chart = chartRef.current;
        if (!chart) return;
        const dataUrl = chart.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor: '#ffffff',
        });
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename.endsWith('.png') ? filename : `${filename}.png`;
        link.click();
      },
      getInstance: () => chartRef.current,
    }),
    [],
  );

  return (
    <div
      ref={containerRef}
      className={className}
      role="img"
      aria-label={ariaLabel}
      style={{ width: '100%', height: '100%' }}
    />
  );
});

export default EChart;
