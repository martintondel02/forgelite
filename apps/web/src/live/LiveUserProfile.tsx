import { useEffect, useState } from 'react';
import {
  BookMarked,
  Building2,
  GitPullRequest,
  Link2,
  MapPin,
  RefreshCw,
  UserRound,
  Users,
  WifiOff,
} from 'lucide-react';
import type { ForgeLiteUserProfile } from '@forgelite/shared';
import { Badge, Button, EmptyState, RelativeTime, Skeleton } from '../components/ui';
import { ApiError, errorMessage } from './api';
import { LiveAvatar } from './identity';
import { fetchUserProfile } from './users-api';
import '../styles/profile.css';

/**
 * Live profile for `/users/:login`.
 *
 * Renders the shared `ForgeLiteUserProfile` contract with the prototype's
 * profile visual language. Repository links point at the live pull-request
 * list until the repository code route is wired (the code explorer integration
 * is handled separately).
 */

type ProfileState =
  | { status: 'loading' }
  | { status: 'ready'; profile: ForgeLiteUserProfile }
  | { status: 'error'; error: unknown };

function websiteHref(website: string): string {
  return /^https?:\/\//i.test(website) ? website : `https://${website.replace(/^\/+/, '')}`;
}

function ProfileSkeleton() {
  return (
    <div className="profile-page live-user-profile" aria-busy="true" aria-label="Loading profile">
      <div className="profile-cover" aria-hidden="true">
        <div className="profile-cover__grid" />
        <div className="profile-cover__glow" />
      </div>
      <div className="page-wrap profile-wrap">
        <header className="profile-head">
          <div className="profile-avatar">
            <Skeleton width={82} height={82} circle />
          </div>
          <div className="profile-identity grow">
            <Skeleton width={220} height={24} />
            <Skeleton width={130} height={11} style={{ marginTop: 9 }} />
            <Skeleton width="46%" height={10} style={{ marginTop: 12 }} />
            <Skeleton width="34%" height={10} style={{ marginTop: 8 }} />
          </div>
        </header>
        <div className="profile-stats">
          {[0, 1, 2].map((index) => (
            <div key={index}>
              <Skeleton width={40} height={16} />
              <Skeleton width={64} height={9} />
            </div>
          ))}
        </div>
        <div className="profile-grid">
          <div className="profile-main">
            <Skeleton width={170} height={13} />
            <div className="profile-repo-list" style={{ marginTop: 12 }}>
              {[0, 1, 2, 3].map((index) => (
                <div className="profile-repo" key={index}>
                  <Skeleton width={26} height={26} />
                  <div className="grow stack gap-6">
                    <Skeleton width={`${42 + index * 6}%`} height={11} />
                    <Skeleton width={`${58 + index * 4}%`} height={9} />
                  </div>
                  <Skeleton width={72} height={10} />
                </div>
              ))}
            </div>
          </div>
          <aside className="profile-side">
            <Skeleton height={128} className="live-user-side-skeleton" />
            <Skeleton height={96} className="live-user-side-skeleton" />
          </aside>
        </div>
      </div>
    </div>
  );
}

function ProfileError({
  login,
  error,
  onRetry,
  onBack,
}: {
  login: string;
  error: unknown;
  onRetry: () => void;
  onBack: () => void;
}) {
  const notFound = error instanceof ApiError && error.status === 404;
  if (notFound) {
    return (
      <div className="page-wrap pr-list route-enter">
        <div className="panel live-state live-state--wide">
          <EmptyState
            icon={UserRound}
            title="User not found"
            body={`There is no account named @${login} on this ForgeLite instance. It may have been renamed or removed.`}
            actions={<Button onClick={onBack}>Back to dashboard</Button>}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="page-wrap pr-list route-enter">
      <div className="panel live-state live-state--wide">
        <span className="live-state__icon live-state__icon--danger">
          <WifiOff />
        </span>
        <h1 className="live-state__title">Couldn’t load this profile</h1>
        <p className="live-state__body">{errorMessage(error)}</p>
        <div className="live-state__actions">
          <Button variant="primary" onClick={onRetry}>
            <RefreshCw />
            Try again
          </Button>
          <Button onClick={onBack}>Back to dashboard</Button>
        </div>
        <p className="live-state__hint mono">GET /api/users/{login}</p>
      </div>
    </div>
  );
}

export function LiveUserProfile({
  login,
  onBack,
}: {
  login: string;
  onBack: () => void;
}) {
  const [state, setState] = useState<ProfileState>({ status: 'loading' });
  const [requestId, setRequestId] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    fetchUserProfile(login, { signal: controller.signal })
      .then((profile) => {
        if (!controller.signal.aborted) setState({ status: 'ready', profile });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error });
      });
    return () => controller.abort();
  }, [login, requestId]);

  if (state.status === 'loading') return <ProfileSkeleton />;
  if (state.status === 'error') {
    return (
      <ProfileError
        login={login}
        error={state.error}
        onRetry={() => setRequestId((value) => value + 1)}
        onBack={onBack}
      />
    );
  }

  const { profile } = state;
  const { user } = profile;
  const displayWebsite = profile.website;
  const hasMeta = Boolean(
    profile.company || profile.location || displayWebsite || user.email,
  );

  return (
    <div className="profile-page live-user-profile route-enter">
      <div className="profile-cover">
        <div className="profile-cover__grid" aria-hidden="true" />
        <div className="profile-cover__glow" aria-hidden="true" />
      </div>

      <div className="page-wrap profile-wrap">
        <header className="profile-head">
          <div className="profile-avatar">
            <LiveAvatar user={user} size="xl" />
          </div>
          <div className="profile-identity grow">
            <div className="profile-name-row">
              <h1>{user.name || user.login}</h1>
              <span className="profile-login">@{user.login}</span>
              {user.isAdmin ? (
                <Badge variant="accent" square>
                  Site admin
                </Badge>
              ) : (
                <Badge variant="muted" square>
                  Member
                </Badge>
              )}
            </div>
            {profile.bio ? (
              <p className="profile-bio">{profile.bio}</p>
            ) : (
              <p className="profile-bio live-user-empty-bio">This account has no public bio.</p>
            )}
            {hasMeta && (
              <div className="profile-meta">
                {profile.company && (
                  <span>
                    <Building2 />
                    {profile.company}
                  </span>
                )}
                {profile.location && (
                  <span>
                    <MapPin />
                    {profile.location}
                  </span>
                )}
                {displayWebsite && (
                  <a
                    href={websiteHref(displayWebsite)}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    <Link2 />
                    {displayWebsite.replace(/^https?:\/\//i, '')}
                  </a>
                )}
                {user.email && (
                  <span>
                    <Users />
                    {user.email}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="profile-actions">
            <Button size="sm" variant="ghost" onClick={onBack}>
              Back
            </Button>
          </div>
        </header>

        <div className="profile-stats">
          <div>
            <span className="profile-stats__value">{profile.followers}</span>
            <span className="profile-stats__label">followers</span>
          </div>
          <div>
            <span className="profile-stats__value">{profile.following}</span>
            <span className="profile-stats__label">following</span>
          </div>
          <div>
            <span className="profile-stats__value">{profile.publicRepos}</span>
            <span className="profile-stats__label">public repositories</span>
          </div>
        </div>

        <div className="profile-grid">
          <div className="profile-main">
            <section className="profile-section">
              <div className="profile-section__head">
                <h2>Public repositories</h2>
                <span className="profile-section__sub">
                  {profile.repositories.length}{' '}
                  {profile.repositories.length === 1 ? 'repository' : 'repositories'} visible
                </span>
              </div>
              {profile.repositories.length > 0 ? (
                <div className="profile-repo-list">
                  {profile.repositories.map((repo) => (
                    <a
                      className="profile-repo"
                      key={`${repo.owner.login}/${repo.name}`}
                      href={`/repos/${repo.owner.login}/${repo.name}/pulls`}
                    >
                      <span className="profile-repo__icon">
                        <BookMarked />
                      </span>
                      <span className="grow">
                        <span className="profile-repo__name">
                          {repo.owner.login}/{repo.name}
                        </span>
                        <span className="profile-repo__desc">
                          {repo.description ?? 'No description'}
                        </span>
                      </span>
                      <span className="profile-repo__meta">
                        {repo.private ? (
                          <Badge variant="muted" square>
                            Private
                          </Badge>
                        ) : (
                          <Badge variant="success" square>
                            Public
                          </Badge>
                        )}
                        {repo.updatedAt && <RelativeTime value={repo.updatedAt} />}
                      </span>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="panel">
                  <EmptyState
                    icon={GitPullRequest}
                    title="No public repositories"
                    body={
                      profile.publicRepos > 0
                        ? 'Repositories are not visible to your account right now.'
                        : 'This account has no public repositories on this instance.'
                    }
                  />
                </div>
              )}
            </section>
          </div>

          <aside className="profile-side">
            <section className="profile-side-card">
              <h3>Profile</h3>
              <div className="live-user-facts">
                <div>
                  <span>Login</span>
                  <span className="mono">@{user.login}</span>
                </div>
                <div>
                  <span>Company</span>
                  <span>{profile.company ?? '—'}</span>
                </div>
                <div>
                  <span>Location</span>
                  <span>{profile.location ?? '—'}</span>
                </div>
                <div>
                  <span>Website</span>
                  <span className="truncate">
                    {displayWebsite ? displayWebsite.replace(/^https?:\/\//i, '') : '—'}
                  </span>
                </div>
              </div>
            </section>
            <section className="profile-side-card">
              <h3>Live data</h3>
              <p className="live-user-note">
                Loaded from <span className="mono">GET /api/users/:login</span>. Repository
                links open the live pull-request list until the code explorer is wired.
              </p>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
