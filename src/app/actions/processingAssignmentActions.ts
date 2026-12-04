'use server';

import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { listProcessingAssignmentOptions } from '@/lib/processingAssignmentDirectory';
import type { ProcessingAssignmentOption } from '@/lib/processingRouting';

export async function getProcessingAssignmentOptions(): Promise<ProcessingAssignmentOption[]> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return [];
  return listProcessingAssignmentOptions();
}
