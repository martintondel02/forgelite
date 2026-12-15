import { useState, type CSSProperties, type ReactNode } from 'react';
import type { ForgeLiteUser } from '@forgelite/shared';
import { cn } from '../lib/utils';

/**
 * Live identity primitives.
 *
 * Forgejo owns display names, avatars and admin status. These helpers render
 * the real values with the prototype's avatar treatment as a local fallback
 * when an avatar URL is missing or fails to load.
 */

export type LiveAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export function initialsFor(name: string | null | undefined, login: string): string {
  const source = (name ?? '').trim() || login.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]!.slice(0, 1)}${parts[1]!.slice(0, 1)}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/** Deterministic fallback hue, mirroring the prototype's generated avatars. */
export function hueFor(login: string): number {
  let hash = 0;
  for (let index = 0; index < login.length; index += 1) {
    hash = (hash * 31 + login.charCodeAt(index)) % 360;
  }
  return hash;
}

export function LiveAvatar({
  user,
  size = 'md',
  className,
}: {
  user: ForgeLiteUser;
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

/** The ForgeLite mark, matching the demo header exactly. */
export function ForgeMark({ size = 27 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <defs>
        <linearGradient
          id="live-forge-logo-grad"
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
      <rect width="32" height="32" rx="8.5" fill="url(#live-forge-logo-grad)" />
      <path
        d="M9.4 9.25h13.55a.75.75 0 0 1 .72.96l-.3 1.12a1.75 1.75 0 0 1-1.69 1.3h-6.2a.6.6 0 0 0-.58.45l-.48 1.85a.6.6 0 0 0 .58.75h5.44a.75.75 0 0 1 .72.96l-.3 1.1a1.75 1.75 0 0 1-1.69 1.3h-4.7l-1.06 4.04a1.1 1.1 0 0 1-1.06.8H9.3a.75.75 0 0 1-.72-.96L9.4 9.25Z"
        fill="#25110a"
        fillOpacity="0.92"
      />
      <path
        d="M22.9 7.1c.25 1.72 1.1 2.57 2.8 2.8-1.7.24-2.55 1.1-2.8 2.82-.24-1.73-1.1-2.58-2.8-2.82 1.7-.23 2.56-1.08 2.8-2.8Z"
        fill="#fff3e8"
        fillOpacity="0.92"
      />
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
    <a href={href} className="brand live-brand" aria-label="ForgeLite dashboard">
      <span className="brand__mark">
        <ForgeMark />
      </span>
      <span className="brand__word">
        Forge<span>Lite</span>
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
