import { ArrowDown, ArrowUp, Compass, CornerDownLeft, Keyboard, Search, Sparkles } from 'lucide-react';
import { useApp } from '../app-context';
import { Kbd, Modal } from './ui';
import { modKey } from '../lib/platform';

interface Shortcut {
  keys: string[];
  label: string;
  hint?: string;
}

const groups: Array<{ title: string; shortcuts: Shortcut[] }> = [
  {
    title: 'Navigation',
    shortcuts: [
      { keys: [modKey, 'K'], label: 'Open the command menu', hint: 'Search everything' },
      { keys: ['T'], label: 'Jump to a file', hint: 'File finder' },
      { keys: ['/'], label: 'Focus search' },
      { keys: ['G', 'H'], label: 'Go home', hint: 'Press G then H' },
      { keys: ['G', 'C'], label: 'Go to repository code' },
      { keys: ['G', 'P'], label: 'Go to pull requests' },
      { keys: ['G', 'I'], label: 'Go to issues' },
      { keys: ['G', 'A'], label: 'Go to Actions' },
      { keys: ['G', 'S'], label: 'Go to repository settings' },
    ],
  },
  {
    title: 'Working with lists',
    shortcuts: [
      { keys: ['J'], label: 'Move selection down' },
      { keys: ['K'], label: 'Move selection up' },
      { keys: ['↵'], label: 'Open selected item' },
      { keys: ['Esc'], label: 'Close menu, dialog or drawer' },
    ],
  },
  {
    title: 'Interface',
    shortcuts: [
      { keys: ['⇧', 'D'], label: 'Switch between dark and light mode' },
      { keys: ['?'], label: 'Show this shortcut sheet' },
      { keys: ['Tab'], label: 'Move focus forward' },
      { keys: ['⇧', 'Tab'], label: 'Move focus backward' },
    ],
  },
];

export function ShortcutsModal() {
  const { shortcutsOpen, setShortcutsOpen, openCommand } = useApp();

  return (
    <Modal
      open={shortcutsOpen}
      onClose={() => setShortcutsOpen(false)}
      title={
        <span className="shortcuts-title">
          <Keyboard />
          Keyboard shortcuts
        </span>
      }
      description="ForgeLite is built for people who keep their hands on the keyboard. Every command and destination is one keystroke away."
      size="lg"
      footer={
        <>
          <span className="modal-footer__hint">
            <Compass /> Tip: press <Kbd>{modKey}</Kbd> <Kbd>K</Kbd> anywhere to get started.
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setShortcutsOpen(false);
              window.setTimeout(() => openCommand('global'), 80);
            }}
          >
            <Search />
            Open command menu
          </button>
        </>
      }
    >
      <div className="shortcuts-grid">
        {groups.map((group) => (
          <section className="shortcuts-group" key={group.title}>
            <h3 className="shortcuts-group__title">{group.title}</h3>
            <div className="shortcuts-list">
              {group.shortcuts.map((shortcut) => (
                <div className="shortcut-row" key={shortcut.label}>
                  <span className="shortcut-row__label">
                    {shortcut.label}
                    {shortcut.hint && <span className="shortcut-row__hint">{shortcut.hint}</span>}
                  </span>
                  <span className="shortcut-row__keys">
                    {shortcut.keys.map((key, index) => (
                      <span key={`${key}-${index}`} className="shortcut-row__key">
                        {index > 0 && shortcut.label.startsWith('Go') && (
                          <span className="shortcut-row__then">then</span>
                        )}
                        <Kbd>{key}</Kbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className="shortcuts-callout">
        <span className="shortcuts-callout__icon">
          <Sparkles />
        </span>
        <div>
          <div className="shortcuts-callout__title">A calmer way to move</div>
          <p className="shortcuts-callout__body">
            The command menu indexes repositories, pull requests, issues, files and commits in
            the background. Start typing a branch name, a hash or a title — no exact prefix
            required.
          </p>
        </div>
        <span className="shortcuts-callout__keys">
          <ArrowUp />
          <ArrowDown />
          <CornerDownLeft />
        </span>
      </div>
    </Modal>
  );
}
