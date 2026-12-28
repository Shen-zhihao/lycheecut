import type { VoiceReference } from '@/library';

export interface SavedVoice {
  id: string;
  name: string;
  version?: number;
  reference: VoiceReference;
  updated_at: string;
  source_job_id?: string;
  original_sample_id?: string;
  sample_text?: string;
  sample_target?: number;
}
