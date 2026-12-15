import {
  BookOpen,
  Braces,
  FileCode,
  FileCog,
  FileText,
  Folder,
  FolderOpen,
  Hash,
  Settings2,
  SquareTerminal,
} from 'lucide-react';
import { cn } from '../../lib/utils';

const CODE_EXTENSIONS = new Set([
  'rs',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'go',
  'tf',
  'hcl',
  'rego',
  'py',
  'rb',
  'java',
  'kt',
]);

export function FileIcon({
  name,
  type,
  open,
  className,
}: {
  name: string;
  type: 'file' | 'dir';
  open?: boolean;
  className?: string;
}) {
  if (type === 'dir') {
    const FolderIcon = open ? FolderOpen : Folder;
    return <FolderIcon className={cn('code-file-icon code-file-icon--dir', className)} aria-hidden="true" />;
  }

  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const Icon = (() => {
    if (extensionIs(extension, ['md', 'mdx'])) return BookOpen;
    if (extensionIs(extension, ['json', 'lock'])) return Braces;
    if (extensionIs(extension, ['yml', 'yaml', 'toml', 'ini', 'conf'])) return Settings2;
    if (extensionIs(extension, ['sh', 'bash', 'zsh'])) return SquareTerminal;
    if (extensionIs(extension, ['css', 'scss', 'less'])) return Hash;
    if (name === 'Dockerfile' || name === 'Makefile' || name === 'CODEOWNERS') return FileCog;
    if (CODE_EXTENSIONS.has(extension)) return FileCode;
    return FileText;
  })();

  return <Icon className={cn('code-file-icon', `code-file-icon--${extension || 'txt'}`, className)} aria-hidden="true" />;
}

function extensionIs(extension: string, values: string[]): boolean {
  return values.includes(extension);
}
