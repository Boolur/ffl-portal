import { FileSpreadsheet, Landmark, RefreshCw } from 'lucide-react';
import { ProcessingPipelineSheet } from '@prisma/client';

export const pipelineSheetCards = [
  {
    sheet: ProcessingPipelineSheet.PIPELINE,
    label: 'Active Pipeline',
    helper: 'Files currently in Processing',
    icon: FileSpreadsheet,
  },
  {
    sheet: ProcessingPipelineSheet.RESTRUCTURE,
    label: 'Restructures',
    helper: 'Files moved for restructuring',
    icon: RefreshCw,
  },
  {
    sheet: ProcessingPipelineSheet.FUNDING,
    label: 'Fundings',
    helper: 'Funded and signing records',
    icon: Landmark,
  },
] as const;
