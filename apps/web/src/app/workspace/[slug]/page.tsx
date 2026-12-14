import { notFound } from 'next/navigation';
import type { SessionMode } from '@codeforge/shared-types';
import { WorkspaceShell } from '../../../components/workspace/WorkspaceShell';

export interface WorkspacePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ mode?: string; sessionId?: string }>;
}

export default async function WorkspacePage({
  params,
  searchParams,
}: WorkspacePageProps) {
  const { slug } = await params;
  let decodedSlug = slug;
  try {
    decodedSlug = decodeURIComponent(slug);
  } catch {
    notFound();
  }
  const resolvedSearch = await searchParams;
  const mode: SessionMode =
    resolvedSearch.mode === 'B2B_OA' ? 'B2B_OA' : 'B2C_TRAIN';
  const sessionId =
    typeof resolvedSearch.sessionId === 'string' &&
    resolvedSearch.sessionId.trim().length > 0
      ? resolvedSearch.sessionId.trim()
      : undefined;

  return (
    <WorkspaceShell
      slug={decodedSlug}
      initialMode={mode}
      initialSessionId={sessionId}
    />
  );
}
