import type { Metadata } from 'next';
import { PermitDocument } from '@/components/dashboard/permit-document';

export const metadata: Metadata = { title: 'Permit to work - FactoryMind' };

/** A printable permit, outside the dashboard layout so only the permit is printed. */
export default async function PermitPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PermitDocument id={id} />;
}
