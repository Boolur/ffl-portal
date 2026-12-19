'use client';

import React, { createContext, useContext, useState } from 'react';

type Toggle = [boolean, React.Dispatch<React.SetStateAction<boolean>>];
const Visibility = createContext<Toggle | null>(null);

// The two phases stay mounted independently. Keep the report toggle in sync.
export function PipelineReportProvider({ children }: { children: React.ReactNode }) {
  const visibility = useState(true);
  return <Visibility.Provider value={visibility}>{children}</Visibility.Provider>;
}

export function usePipelineReportVisibility() {
  const standalone = useState(true);
  return useContext(Visibility) ?? standalone;
}
