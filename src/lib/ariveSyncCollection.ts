import 'server-only';
import { readAriveNotes } from './ariveClient';
import { stableAriveValue } from './ariveRollout';

/**
 * One complete loan observation. Callers own the lease and supply their guarded
 * read session so every page uses the same credentials, budget and deadline.
 * Reject identity mismatches before fetching private notes and trackers. Never
 * hand the caller a partial result, even when the provider changes mid-read.
 */
export async function collectAriveLoan<Identity>(input: {
  guid: string;
  read: (path: string) => Promise<unknown>;
  verify: (details: unknown) => Identity;
  recheck?: (details: unknown) => void;
  sourceChanged: () => Error;
}) {
  const { guid, read } = input;
  const path = `/loans/${encodeURIComponent(guid)}`;
  const details = await read(path);
  const identity = await input.verify(details);
  const trackers = await read(`${path}/trackers`);
  const notes = await readAriveNotes(guid, read);
  const after = await read(path);
  // The canonical worker classifies identity changes separately. Pilot requires
  // an exact match without replaying operator review or attestation side effects.
  if (input.recheck) await input.recheck(after);
  if (stableAriveValue(details) !== stableAriveValue(after)) throw input.sourceChanged();
  return { details, trackers, notes, identity };
}
