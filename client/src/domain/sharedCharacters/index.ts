import type { CharacterRecord, CorpusRecord, LookRecord } from '@/library';

export interface Bundle { character: CharacterRecord; looks: LookRecord[]; corpus: CorpusRecord[] ;}
export interface SharedSummary {
  id: string; name: string; description: string; author_name: string; version: number;
  hidden?: boolean; publication_revision?: number;
}
export interface SharedRole extends SharedSummary {
  bundle: Bundle;
  history: { version: number; contributor: string; description?: string; published_at: string ;}[];
}
export interface Submission {
  id: string; shared_id: string; contributor: string; base_version: number;
  description: string; status: string; review_note: string; bundle: Bundle; created_at: string;
}
