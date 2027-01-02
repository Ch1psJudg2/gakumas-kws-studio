import React, { useEffect, useState } from 'react';
import { Square } from 'lucide-react';

export interface Job {
  kind: 'voice' | 'translate' | 'import';
  done: number;
  total: number;
  // How many lines the running request covers.
  step: number;
  detail: string;
  startedAt: number;
}

const LABELS: Record<Job['kind'], [title: string, unit: string]> = {
  voice: ['正在配音', '句'],
  translate: ['正在翻译', '句'],
  import: ['正在导入背景', '张'],
};

export const JobProgress: React.FC<{ job: Job; onStop: () => void }> = ({ job, onStop }) => {
  const [now, setNow] = useState(job.startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const percent = (count: number) => `${(Math.min(count, job.total) / job.total) * 100}%`;
  const seconds = Math.max(0, Math.round((now - job.startedAt) / 1000));

  return (
    <div className="job" role="status">
      <div className="job-row">
        <b>{LABELS[job.kind][0]}</b>
        <span className="job-detail">{job.detail}</span>
        <span>{job.done}/{job.total} {LABELS[job.kind][1]} · {seconds} 秒</span>
        <button className="text-button" onClick={onStop} title="停下来，已完成的会保留"><Square size={10} /> 停止</button>
      </div>
      <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done}>
        <div className="progress-fill" style={{ width: percent(job.done) }} />
        <div className="progress-now" style={{ left: percent(job.done), width: percent(Math.min(job.step, job.total - job.done)) }} />
      </div>
    </div>
  );
};
