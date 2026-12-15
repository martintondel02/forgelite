import { Skeleton } from './ui';

export function AppSkeleton({ hasRepo }: { hasRepo: boolean }) {
  return (
    <div className="page-wrap app-skeleton route-enter" aria-busy="true" aria-label="Loading ForgeLite">
      {hasRepo ? (
        <>
          <div className="app-skeleton__masthead">
            <Skeleton width={38} height={38} className="app-skeleton__repo-icon" />
            <div className="app-skeleton__row grow" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 7 }}>
              <Skeleton width="38%" height={18} />
              <Skeleton width="62%" height={10} />
              <Skeleton width="44%" height={9} />
            </div>
            <Skeleton width={118} height={30} />
          </div>
          <div className="app-skeleton__nav">
            <Skeleton width={62} height={12} />
            <Skeleton width={82} height={12} />
            <Skeleton width={78} height={12} />
            <Skeleton width={64} height={12} />
          </div>
          <div className="app-skeleton__row">
            <Skeleton width={220} height={280} />
            <div className="stack gap-12 grow">
              <Skeleton width="100%" height={38} />
              <Skeleton width="100%" height={30} />
              <Skeleton width="100%" height={30} />
              <Skeleton width="100%" height={30} />
              <Skeleton width="100%" height={30} />
              <Skeleton width="100%" height={30} />
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="app-skeleton__masthead">
            <div className="stack gap-8 grow">
              <Skeleton width={96} height={10} />
              <Skeleton width={310} height={25} />
              <Skeleton width={430} height={11} />
            </div>
            <Skeleton width={132} height={34} />
          </div>
          <div className="app-skeleton__cards">
            {[0, 1, 2, 3].map((index) => (
              <Skeleton key={index} height={84} className="app-skeleton__card" />
            ))}
          </div>
          <div className="app-skeleton__grid">
            <div>
              <Skeleton width={170} height={14} />
              <div className="app-skeleton__cards" style={{ marginTop: 12 }}>
                <Skeleton height={140} className="app-skeleton__card" />
                <Skeleton height={140} className="app-skeleton__card" />
              </div>
              <div className="app-skeleton__feed">
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <div className="app-skeleton__feed-row" key={index}>
                    <Skeleton width={28} height={28} circle />
                    <div className="stack gap-6 grow">
                      <Skeleton width={`${50 + index * 7}%`} height={10} />
                      <Skeleton width={`${30 + index * 4}%`} height={8} />
                    </div>
                    <Skeleton width={38} height={8} />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <Skeleton height={172} className="app-skeleton__side-card" />
              <Skeleton height={196} className="app-skeleton__side-card" />
              <Skeleton height={128} className="app-skeleton__side-card" />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
