/** 首屏骨架屏：渲染结构与真实看板保持一致，减少布局跳动。 */
export function DashboardSkeleton() {
  const kpis = [0, 1, 2, 3];

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 pb-16 pt-4 sm:px-6" aria-busy="true">
      <div className="mb-4 h-16 animate-pulse rounded-xl border border-slate-200/80 bg-white" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((key) => (
          <div
            key={key}
            className="panel relative overflow-hidden p-4 sm:p-5"
          >
            <div className="h-3 w-20 animate-pulse rounded bg-slate-100" />
            <div className="mt-4 h-7 w-28 animate-pulse rounded bg-slate-100" />
            <div className="mt-3 h-3 w-32 animate-pulse rounded bg-slate-50" />
            <span className="absolute inset-y-0 -left-full w-full animate-shimmer bg-gradient-to-r from-transparent via-white/70 to-transparent" />
          </div>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-6">
        {[3, 3, 4, 2, 6].map((span, index) => (
          <div
            key={index}
            className={`panel p-5 ${span === 3 ? 'xl:col-span-3' : span === 4 ? 'xl:col-span-4' : span === 2 ? 'xl:col-span-2' : 'xl:col-span-6'}`}
          >
            <div className="h-3 w-32 animate-pulse rounded bg-slate-100" />
            <div className="mt-2 h-2.5 w-48 animate-pulse rounded bg-slate-50" />
            <div className="mt-5 h-56 animate-pulse rounded-lg bg-slate-50" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default DashboardSkeleton;
