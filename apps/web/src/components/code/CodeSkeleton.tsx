import { Skeleton } from '../ui';

export function CodeSkeleton() {
  return (
    <div className="code-skeleton" aria-busy="true" aria-label="Loading repository">
      <div className="code-skeleton__toolbar">
        <Skeleton width={168} height={30} />
        <Skeleton width={220} height={14} />
        <span className="spacer" />
        <Skeleton width={96} height={30} />
        <Skeleton width={80} height={30} />
      </div>
      <div className="code-skeleton__banner">
        <Skeleton width={26} height={26} circle />
        <div className="stack gap-6 grow">
          <Skeleton width="46%" height={12} />
          <Skeleton width="28%" height={10} />
        </div>
        <Skeleton width={88} height={26} />
      </div>
      <div className="code-skeleton__grid">
        <aside className="code-skeleton__sidebar">
          <Skeleton height={28} />
          {Array.from({ length: 11 }, (_, index) => (
            <Skeleton key={index} width={`${64 + ((index * 17) % 28)}%`} height={13} />
          ))}
        </aside>
        <div className="code-skeleton__main">
          <Skeleton height={38} />
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} height={36} />
          ))}
          <div className="code-skeleton__files">
            <Skeleton width={220} height={16} />
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} width={`${70 - index * 9}%`} height={12} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
