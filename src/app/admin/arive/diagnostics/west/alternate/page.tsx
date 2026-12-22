// Separate function configuration for independent egress sampling. All
// previews use the same authorization, IP checks and shared request limit.
export { default } from '../page';

export const runtime = 'nodejs';
export const preferredRegion = 'sfo1';
export const dynamic = 'force-dynamic';
export const maxDuration = 155;
