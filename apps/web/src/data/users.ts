import type { Org, User } from '../types';

/**
 * A small, coherent cast. Every avatar is generated locally from initials +
 * hue, so the prototype has zero external image dependencies.
 */
export const users: User[] = [
  {
    login: 'martin-tondel',
    name: 'Martin Tondel',
    email: 'martin@nimbus.dev',
    bio: 'Staff engineer. Building calm tools for complicated systems.',
    company: 'Nimbus Labs',
    location: 'Oslo, Norway',
    website: 'martin.dev',
    role: 'Staff engineer',
    initials: 'MT',
    hue: 24,
    status: 'Deep in distributed systems',
  },
  {
    login: 'elena-k',
    name: 'Elena Kovacs',
    email: 'elena@nimbus.dev',
    bio: 'Rust, Raft, and long-running processes. Maintainer of nimbus.',
    company: 'Nimbus Labs',
    location: 'Berlin, Germany',
    role: 'Principal engineer',
    initials: 'EK',
    hue: 340,
    status: 'Reviewing transport work',
  },
  {
    login: 'rafael-m',
    name: 'Rafael Mendes',
    email: 'rafael@nimbus.dev',
    bio: 'Infrastructure as code. If it isn’t reproducible, it doesn’t exist.',
    company: 'Nimbus Labs',
    location: 'Lisbon, Portugal',
    role: 'Platform engineer',
    initials: 'RM',
    hue: 152,
    status: 'On call this week',
  },
  {
    login: 'priya-d',
    name: 'Priya Deshmukh',
    email: 'priya@nimbus.dev',
    bio: 'Design systems, motion, and the last 10% of polish.',
    company: 'Nimbus Labs',
    location: 'Bengaluru, India',
    role: 'Design engineer',
    initials: 'PD',
    hue: 268,
    status: 'Polishing popover focus',
  },
  {
    login: 'noah-w',
    name: 'Noah Williams',
    email: 'noah@nimbus.dev',
    bio: 'SRE. Observability maximalist. Usually looking at a flame graph.',
    company: 'Nimbus Labs',
    location: 'Toronto, Canada',
    role: 'Site reliability engineer',
    initials: 'NW',
    hue: 202,
    status: 'Watching p99',
  },
  {
    login: 'kenji-s',
    name: 'Kenji Sato',
    email: 'kenji@nimbus.dev',
    bio: 'Transport protocols and cache lines. Currently thinking about QUIC.',
    company: 'Nimbus Labs',
    location: 'Kyoto, Japan',
    role: 'Systems engineer',
    initials: 'KS',
    hue: 184,
    status: 'Benchmarking 0-RTT',
  },
  {
    login: 'lena-h',
    name: 'Lena Hoffmann',
    email: 'lena@nimbus.dev',
    bio: 'Application security. Threat models are my love language.',
    company: 'Nimbus Labs',
    location: 'Zürich, Switzerland',
    role: 'Security engineer',
    initials: 'LH',
    hue: 46,
    status: 'Threat modeling',
  },
  {
    login: 'forge-ci[bot]',
    name: 'forge-ci',
    email: 'ci@nimbus.dev',
    bio: 'Automated checks and release chores.',
    role: 'Bot',
    initials: 'FC',
    hue: 100,
    isBot: true,
  },
  {
    login: 'dependabot',
    name: 'dependabot',
    email: 'bots@nimbus.dev',
    bio: 'Dependency updates, automatically.',
    role: 'Bot',
    initials: 'DB',
    hue: 218,
    isBot: true,
  },
];

export const currentUser = users[0];

export const userByLogin = Object.fromEntries(
  users.map((user) => [user.login, user]),
) as Record<string, User>;

/**
 * Live-mode user directory. The demo cast above stays untouched; the live
 * slice registers real Forgejo actors here so the reused prototype components
 * (avatars, UserLink, author/timeline names) resolve real names and avatars.
 */
const liveUsers = new Map<string, User>();

export function registerLiveUsers(entries: User[]): void {
  for (const entry of entries) liveUsers.set(entry.login, entry);
}

export function clearLiveUsers(): void {
  liveUsers.clear();
}

export function user(login: string): User {
  return (
    liveUsers.get(login) ??
    userByLogin[login] ?? {
      login,
      name: login.replace(/[-_]/g, ' '),
      initials: login.slice(0, 2).toUpperCase(),
      hue: 210,
    }
  );
}

export const orgs: Org[] = [
  {
    login: 'nimbus-labs',
    name: 'Nimbus Labs',
    description: 'Infrastructure for a calmer kind of distributed system.',
    initials: 'NL',
    hue: 24,
    plan: 'Team',
    memberCount: 18,
    repoCount: 4,
    verified: true,
  },
  {
    login: 'martin-tondel',
    name: 'Martin Tondel',
    description: 'Personal experiments, notes, and weekend projects.',
    initials: 'MT',
    hue: 24,
    plan: 'Personal',
    memberCount: 1,
    repoCount: 8,
  },
  {
    login: 'forge-commons',
    name: 'Forge Commons',
    description: 'Open source tools for self-hosted teams.',
    initials: 'FC',
    hue: 168,
    plan: 'Community',
    memberCount: 246,
    repoCount: 19,
    verified: true,
  },
];

export const orgByLogin = Object.fromEntries(
  orgs.map((org) => [org.login, org]),
) as Record<string, Org>;
