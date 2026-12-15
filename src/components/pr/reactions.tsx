import { SmilePlus } from 'lucide-react';
import type { ReviewComment } from '../../types';
import { Dropdown } from '../ui';
import { cn } from '../../lib/utils';

export const REACTION_EMOJIS: Array<{ emoji: string; label: string }> = [
  { emoji: '👍', label: 'Thumbs up' },
  { emoji: '🎉', label: 'Celebrate' },
  { emoji: '🚀', label: 'Ship it' },
  { emoji: '👀', label: 'Looking' },
  { emoji: '❤️', label: 'Love' },
  { emoji: '😄', label: 'Laugh' },
];

interface ReactionBarProps {
  reactions?: ReviewComment['reactions'];
  onToggle: (emoji: string) => void;
  hasReacted: (emoji: string) => boolean;
  className?: string;
}

/** Reaction chips plus a small picker. Shared by timeline entries and threads. */
export function ReactionBar({
  reactions,
  onToggle,
  hasReacted,
  className,
}: ReactionBarProps) {
  const active = reactions ?? [];
  return (
    <div className={cn('pr-reactions', className)}>
      {active.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          className="pr-reaction"
          aria-pressed={hasReacted(reaction.emoji)}
          aria-label={`${reaction.emoji} reaction, ${reaction.count}`}
          onClick={() => onToggle(reaction.emoji)}
        >
          <span className="pr-reaction__emoji">{reaction.emoji}</span>
          <span className="pr-reaction__count">{reaction.count}</span>
        </button>
      ))}
      <Dropdown
        align="start"
        width={196}
        trigger={({ toggle }) => (
          <button
            type="button"
            className="pr-reaction pr-reaction--add"
            aria-label="Add reaction"
            onClick={toggle}
          >
            <SmilePlus />
          </button>
        )}
      >
        <div className="menu-label">React with</div>
        <div className="pr-reaction-picker">
          {REACTION_EMOJIS.map((entry) => (
            <button
              key={entry.emoji}
              type="button"
              className="pr-reaction-picker__item"
              aria-label={entry.label}
              data-tip={entry.label}
              onClick={() => onToggle(entry.emoji)}
            >
              {entry.emoji}
            </button>
          ))}
        </div>
      </Dropdown>
    </div>
  );
}
