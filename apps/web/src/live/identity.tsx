import { useState, type CSSProperties, type ReactNode } from 'react';
import type { OpenGitUser } from '@opengit/shared';
import { cn } from '../lib/utils';
import { hueFor, initialsFor } from './names';

/**
 * Live identity primitives.
 *
 * Forgejo owns display names, avatars and admin status. These helpers render
 * the real values with the prototype's avatar treatment as a local fallback
 * when an avatar URL is missing or fails to load.
 */

export type LiveAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export { hueFor, initialsFor } from './names';

export function LiveAvatar({
  user,
  size = 'md',
  className,
}: {
  user: OpenGitUser;
  size?: LiveAvatarSize;
  className?: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const showImage = Boolean(user.avatarUrl) && !imageFailed;

  return (
    <span
      className={cn(
        'avatar',
        'live-avatar',
        size !== 'md' && `avatar--${size}`,
        className,
      )}
      style={{ '--avatar-hue': hueFor(user.login) } as CSSProperties}
      title={user.name || user.login}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          className="live-avatar__image"
          src={user.avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      ) : (
        initialsFor(user.name, user.login)
      )}
    </span>
  );
}

/** The OpenGit mark, matching the demo header exactly. */
export function OpenGitMark({ size = 27 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <defs>
        <linearGradient
          id="live-opengit-logo-grad"
          x1="4"
          y1="2"
          x2="28"
          y2="31"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#ff9a64" />
          <stop offset="0.52" stopColor="#f97844" />
          <stop offset="1" stopColor="#d9541e" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.5" fill="url(#live-opengit-logo-grad)" />
      <circle cx="15.2" cy="16" r="6.1" stroke="#25110a" strokeWidth="2.7" strokeOpacity="0.92" />
      <path
        d="M19.7 19.6 23 22.7"
        stroke="#25110a"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeOpacity="0.92"
      />
      <circle cx="24.4" cy="24.1" r="2.15" fill="#fff3e8" fillOpacity="0.95" />
      <rect
        x="0.6"
        y="0.6"
        width="30.8"
        height="30.8"
        rx="8"
        stroke="#fff"
        strokeOpacity="0.14"
        strokeWidth="1.2"
      />
    </svg>
  );
}

export function LiveBrand({
  children,
  href = '/',
}: {
  children?: ReactNode;
  href?: string;
}) {
  return (
    <a href={href} className="brand live-brand" aria-label="OpenGit dashboard">
      <span className="brand__mark">
        <OpenGitMark />
      </span>
      <span className="brand__word">
        Open<span>Git</span>
      </span>
      {children}
    </a>
  );
}

/** Version string straight from the session contract; never invented. */
export function forgejoVersionLabel(version: string | undefined | null): string {
  if (!version || version === 'unknown') return 'Version pending';
  return `Forgejo ${version}`;
}
