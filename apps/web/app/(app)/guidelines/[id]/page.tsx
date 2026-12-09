import type { Metadata } from 'next';
import { GuidelineWorkspace } from '@/components/guidelines/guideline-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Guideline' };

// Visibility, edit and publish rights come from the API.
export default async function GuidelinePage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  return <GuidelineWorkspace id={id} />;
}
