import { useState, type CSSProperties } from 'react';
import {
  Activity,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  Clock3,
  GitCommitHorizontal,
  GitPullRequest,
  LoaderCircle,
  Play,
  Rocket,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import type { WorkflowActor } from '@forgelite/shared';
import { cn } from '../../lib/utils';
import { hueFor, initialsFor } from '../names';
import type { EventIconName, StatusIconName, StatusView } from './format';

/**
 * Small visual adapters shared by the run list and the run detail. Icon names
 * come from the pure mappers in `format.ts`; keeping the lucide mapping here
 * lets those mappers stay importable by Node's native test runner.
 */

const STATUS_ICONS: Readonly<Record<StatusIconName, LucideIcon>> = {
  success: CircleCheck,
  failure: CircleX,
  cancelled: CircleSlash,
  skipped: CircleMinus,
  'action-required': ShieldAlert,
  'in-progress': LoaderCircle,
  queued: CircleDashed,
  waiting: CircleDashed,
  blocked: CircleSlash,
  neutral: Circle,
  unknown: Circle,
};

const STATUS_CLASSES: Readonly<Record<StatusIconName, string>> = {
  success: 'text-success',
  failure: 'text-danger',
  cancelled: 'text-warning',
  skipped: 'text-tertiary',
  'action-required': 'text-warning',
  'in-progress': 'text-info',
  queued: 'text-tertiary',
  waiting: 'text-tertiary',
  blocked: 'text-warning',
  neutral: 'text-tertiary',
  unknown: 'text-tertiary',
};

export function StatusIcon({
  view,
  size = 16,
  className,
}: {
  view: StatusView;
  size?: number;
  className?: string;
}) {
  const Icon = STATUS_ICONS[view.icon] ?? Circle;
  return (
    <Icon
      size={size}
      className={cn(STATUS_CLASSES[view.icon], view.busy && 'spin', className)}
      aria-label={view.label}
      style={{ width: size, height: size, flex: 'none' }}
    />
  );
}

const EVENT_ICONS: Readonly<Record<EventIconName, LucideIcon>> = {
  push: GitCommitHorizontal,
  'pull-request': GitPullRequest,
  schedule: Clock3,
  dispatch: Play,
  release: Rocket,
  activity: Activity,
};

export function EventIcon({ name, size = 13 }: { name: EventIconName; size?: number }) {
  const Icon = EVENT_ICONS[name] ?? Activity;
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * Actor avatar sourced from the BFF (real avatar URL) with the prototype's
 * deterministic initials fallback. Never substitutes demo users.
 */
export function ActorAvatar({
  actor,
  size = 'xs',
}: {
  actor: WorkflowActor | null;
  size?: 'xs' | 'sm';
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const login = actor?.login?.trim() || 'unknown';
  const name = actor?.name?.trim() || login;
  const avatarUrl = actor?.avatarUrl?.trim();
  const showImage = Boolean(avatarUrl) && !imageFailed;

  return (
    <span
      className={cn('avatar', 'la-avatar', `avatar--${size}`)}
      style={{ '--avatar-hue': hueFor(login) } as CSSProperties}
      title={name}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          className="la-avatar__image"
          src={avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
        />
      ) : (
        initialsFor(name, login)
      )}
    </span>
  );
}
