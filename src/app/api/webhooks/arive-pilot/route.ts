import { receivePilotWebhook } from '@/lib/arivePilotWebhookReceiver';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  return receivePilotWebhook(request);
}
