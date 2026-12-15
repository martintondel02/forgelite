import { Skeleton } from '../../components/ui';

/** Full-page skeleton while the repository overview loads. */
export function LiveCodeSkeleton() {
  return (
    <div className="lc-page" aria-busy="true" aria-label="Loading repository">
      <div className="repo-masthead page-wrap lc-skeleton-masthead">
        <div className="repo-masthead__top">
          <Skeleton width={38} height={38} />
          <div className="stack gap-8 grow">
            <Skeleton width="34%" height={18} />
            <Skeleton width="52%" height={12} />
            <Skeleton width="26%" height={10} />
          </div>
          <Skeleton width={86} height={30} />
        </div>
      </div>
      <div className="repo-nav-shell lc-skeleton-nav">
        <div className="page-wrap">
          <Skeleton width="46%" height={16} />
        </div>
      </div>
      <div className="page-wrap lc-content-skeleton">
        <div className="code-toolbar">
          <Skeleton width={142} height={32} />
          <Skeleton width={220} height={14} />
          <span className="spacer" />
          <Skeleton width={84} height={30} />
        </div>
        <div className="code-layout">
          <aside className="code-sidebar">
            <div className="lc-skeleton-tree">
              {Array.from({ length: 11 }, (_, index) => (
                <Skeleton key={index} width={`${58 + ((index * 13) % 36)}%`} height={12} />
              ))}
            </div>
          </aside>
          <div className="code-main">
            <Skeleton height={38} />
            {Array.from({ length: 7 }, (_, index) => (
              <Skeleton key={index} height={36} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
