import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  GitMerge,
  Lock,
  Moon,
  Server,
  ShieldCheck,
  GitBranch,
  Sun,
} from 'lucide-react';
import type { InstanceInfo } from '@forgelite/shared';
import { Badge, Button, IconButton } from '../components/ui';
import { API_ROUTES } from './api';
import { isLiveDashboardPath } from './config';
import { forgejoVersionLabel, ForgeMark } from './identity';
import type { LiveTheme } from './theme';

/**
 * Friendly copy for the OAuth-callback error codes the BFF redirects with.
 * Unknown codes fall back to a generic retry message.
 */
const AUTH_ERROR_COPY: Record<string, string> = {
  state_mismatch: 'The sign-in attempt expired or was tampered with. Start again to continue.',
  missing_code: 'Forgejo did not return an authorization code. Start the sign-in flow again.',
  provider_error: 'Forgejo reported an error during authentication. Try again in a moment.',
  missing_id_token: 'The identity provider did not return an ID token. Check the OIDC configuration.',
  invalid_id_token: 'The identity token could not be verified. Check the OIDC client configuration.',
  identity_mismatch: 'The verified identity did not match a Forgejo account on this instance.',
  session_failed: 'The server could not create a session. Try again, or ask your administrator.',
  unexpected_error: 'Something went wrong during sign-in. Try again.',
};

function readAuthError(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('auth_error');
  if (!code) return null;
  return AUTH_ERROR_COPY[code] ?? 'Sign-in could not be completed. Try again.';
}

/** Drop `auth_error` from the address bar once it has been shown. */
function clearAuthErrorParam(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('auth_error')) return;
    url.searchParams.delete('auth_error');
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, '', next || '/');
  } catch {
    /* ignore */
  }
}

/** Builds `GET /auth/login?returnTo=…` for a live-served, same-origin path. */
function loginUrl(): string {
  const { pathname, search, hash } = window.location;
  if (!isLiveDashboardPath(pathname)) return API_ROUTES.login;
  if (pathname === '/' || pathname === '') return API_ROUTES.login;
  const returnTo = `${pathname}${search}${hash}`;
  return `${API_ROUTES.login}?returnTo=${encodeURIComponent(returnTo)}`;
}

export function LoginView({
  instance,
  theme,
  onToggleTheme,
}: {
  instance: InstanceInfo | null;
  theme: LiveTheme;
  onToggleTheme: () => void;
}) {
  const [redirecting, setRedirecting] = useState(false);
  const authError = useMemo(() => readAuthError(), []);

  useEffect(() => {
    clearAuthErrorParam();
  }, []);

  function continueWithForgeLite() {
    if (redirecting) return;
    setRedirecting(true);
    window.location.assign(loginUrl());
  }

  return (
    <div className="live-auth">
      <header className="live-auth__top">
        <a href="/" className="brand live-brand" aria-label="ForgeLite">
          <span className="brand__mark">
            <ForgeMark />
          </span>
          <span className="brand__word">
            Forge<span>Lite</span>
          </span>
        </a>
        <div className="live-auth__top-actions">
          <Badge variant="accent" square className="live-mode-chip">
            <span className="status-dot status-dot--success status-dot--pulse" />
            Live
          </Badge>
          <IconButton
            icon={theme === 'dark' ? Sun : Moon}
            label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            size="sm"
            onClick={onToggleTheme}
          />
        </div>
      </header>

      <main className="live-auth__body">
        <section className="live-auth__pitch" aria-labelledby="live-auth-title">
          <span className="live-eyebrow">Self-hosted · Forgejo identity</span>
          <h1 className="live-auth__title" id="live-auth-title">
            Your forge,
            <br />
            with a calmer surface.
          </h1>
          <p className="live-auth__lede">
            ForgeLite is the product UI for this instance. Your account, permissions and
            repositories stay in Forgejo — sign-in is handed to Forgejo for the first step.
          </p>
          <ul className="live-auth__points">
            <li>
              <span className="live-auth__point-icon">
                <ShieldCheck />
              </span>
              <span>
                <strong>Server-side sessions.</strong> An HttpOnly cookie is the only
                browser credential; no OAuth tokens are stored in JavaScript.
              </span>
            </li>
            <li>
              <span className="live-auth__point-icon">
                <Server />
              </span>
              <span>
                <strong>Forgejo stays the source of truth.</strong> Login, SSO, avatars and
                access rules are still handled by your instance.
              </span>
            </li>
            <li>
              <span className="live-auth__point-icon">
                <GitBranch />
              </span>
              <span>
                <strong>Same origin, same permissions.</strong> Every API call carries your
                session; Forgejo re-checks access on the server.
              </span>
            </li>
          </ul>
          <div className="live-auth__instance">
            <span className="status-dot status-dot--success" />
            <span>Self-hosted instance</span>
            {instance && (
              <>
                <span className="live-auth__dot">·</span>
                <span className="mono">{forgejoVersionLabel(instance.forgejoVersion)}</span>
              </>
            )}
            {instance?.publicGitUrl && (
              <>
                <span className="live-auth__dot">·</span>
                <span className="mono live-auth__instance-url">{instance.publicGitUrl}</span>
              </>
            )}
          </div>
        </section>

        <section className="live-auth__card" aria-labelledby="live-auth-card-title">
          <span className="live-auth__card-badge">
            <GitMerge />
            Identity handoff
          </span>
          <h2 id="live-auth-card-title">Sign in to ForgeLite</h2>
          <p className="live-auth__card-copy">
            You’ll be redirected to the Forgejo login page for this instance, then returned
            here with a secure session.
          </p>

          {authError && (
            <div className="live-banner live-banner--danger" role="alert">
              <Lock />
              <span>{authError}</span>
            </div>
          )}

          <Button
            variant="primary"
            size="md"
            block
            loading={redirecting}
            onClick={continueWithForgeLite}
          >
            {redirecting ? 'Redirecting to Forgejo…' : 'Continue with ForgeLite'}
            {!redirecting && <ArrowRight />}
          </Button>

          <ol className="live-auth__handoff" aria-label="How sign-in works">
            <li>
              <span className="live-auth__step">1</span>
              <span>
                <strong>Redirect</strong>
                <span>to the Forgejo identity page</span>
              </span>
            </li>
            <li>
              <span className="live-auth__step">2</span>
              <span>
                <strong>Authenticate</strong>
                <span>with your password or configured SSO</span>
              </span>
            </li>
            <li>
              <span className="live-auth__step">3</span>
              <span>
                <strong>Return</strong>
                <span>with a server-side ForgeLite session</span>
              </span>
            </li>
          </ol>

          <p className="live-auth__foot">
            <Lock />
            ForgeLite never sees your password and keeps no tokens in the browser.
          </p>
        </section>
      </main>

      <footer className="live-auth__footer">
        <span className="status-dot status-dot--success status-dot--pulse" />
        Connected to the ForgeLite API · live data
      </footer>
    </div>
  );
}
