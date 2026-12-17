'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { TeamProfile } from '../../lib/bisuPublicDirectory';

type Profiles = Record<string, TeamProfile & { email?: string; name?: string }>;
const ProfileContext = createContext<Profiles | null>(null);
export const useTeamProfiles = () => useContext(ProfileContext);
const PortraitContext = createContext(false);
export const useTeamPortraits = () => useContext(PortraitContext);

// Render the searchable directory immediately. Discard any previous scope on
// navigation or refresh, even when its delayed response arrives out of order.
export function TeamProfilesProvider({ feed, portraits = true, children }: {
  feed: Promise<Profiles>;
  portraits?: boolean;
  children: ReactNode;
}) {
  const [loaded, setLoaded] = useState<{ source: Promise<Profiles>; profiles: Profiles }>();
  useEffect(() => {
    let disposed = false;
    // React Flight thenables do not return a promise from .then().
    Promise.resolve(feed).then(profiles => {
      if (!disposed) setLoaded({ source: feed, profiles });
    }).catch(() => { /* Keep initials if enrichment fails. */ });
    return () => { disposed = true; };
  }, [feed]);
  return <PortraitContext.Provider value={portraits}>
    <ProfileContext.Provider value={loaded?.source === feed ? loaded.profiles : {}}>
      {children}
    </ProfileContext.Provider>
  </PortraitContext.Provider>;
}
