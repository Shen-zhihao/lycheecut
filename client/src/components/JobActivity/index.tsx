import type { ReactNode } from 'react';
import { PulseDot } from '@/components/Loading';
import './style.css';

export default function JobActivity({ active, children }: { active: boolean; children: ReactNode }) {
  return <span className="job-activity">{active && <PulseDot />}{children}</span>;
}
