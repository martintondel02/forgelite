/**
 * Live repository code explorer.
 *
 * Integration (Lead owns the route):
 *
 * ```tsx
 * import { LiveCodeWorkspace, codeHref, codeModeFromPathname, repoSurfaceHref } from './code';
 *
 * const mode = route.view === 'repo-code'
 *   ? codeModeFromPathname(window.location.pathname)
 *   : 'tree';
 *
 * <LiveCodeWorkspace
 *   owner={owner}
 *   repo={repo}
 *   refName={route.view === 'repo-code' ? route.refName : undefined}
 *   path={route.view === 'repo-code' ? route.filePath : ''}
 *   mode={mode}
 *   onNavigate={(path, nextMode, ref) => navigate(codeHref(owner, repo, ref, path, nextMode))}
 *   onNavigateRepo={(surface) => navigate(repoSurfaceHref(owner, repo, surface))}
 * />
 * ```
 *
 * The workspace is read-only and needs no session context: tree/file/overview
 * requests go through the shared `apiRequest` client (cookies + CSRF handled
 * there). It fetches lazily per directory and renders the root README from the
 * file endpoint.
 */

export {
  LiveCodeWorkspace,
  type LiveCodeWorkspaceProps,
} from './live-code-workspace';
export {
  LiveRepoHeader,
  type LiveRepoHeaderProps,
} from './live-repo-header';
export {
  LiveRefSwitcher,
  type LiveRefSwitcherProps,
} from './live-ref-switcher';
export {
  LiveFileTree,
  type LiveFileTreeProps,
} from './live-file-tree';
export {
  LiveDirectoryView,
  type LiveDirectoryViewProps,
} from './live-directory-view';
export {
  LiveFileViewer,
  type LiveFileViewerProps,
} from './live-file-viewer';
export { LiveReadme, type LiveReadmeProps } from './live-readme';
export { LiveCodeSkeleton } from './live-code-skeleton';
export * from './live-code-api';
export * from './code-adapter';
