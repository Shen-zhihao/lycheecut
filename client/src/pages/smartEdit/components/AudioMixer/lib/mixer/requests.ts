// 一轮工程快照共用一个音频任务。只有用户选定的通道可以进入导出分支。
import type { MeterEnvelope } from '@/pages/smartEdit/lib/audioWorkbench';
import { exportProblem, indexMeters, type Channel } from './index.ts';

export interface MixerStatus {
  phase: 'idle' | 'waiting' | 'reading' | 'exporting' | 'cancelling';
  meters?: ReturnType<typeof indexMeters>;
  loudness?: MeterEnvelope['loudness'];
  message: string;
  failed?: boolean;
}

export function mixerRequests(
  read: (signal: AbortSignal) => Promise<MeterEnvelope>,
  save: (id: string | null, signal: AbortSignal) => Promise<boolean>,
  report: (status: MixerStatus) => void
) {
  let task: AbortController | undefined;
  let disposed = false;
  let meters: MixerStatus['meters'];
  let loudness: MixerStatus['loudness'];

  async function run(channel?: Channel) {
    if (disposed || task || (channel && exportProblem(channel, meters?.get(channel.id)))) return;
    task = new AbortController();
    const { signal } = task;
    const action = channel ? '导出 WAV' : '测量电平';
    report({
      phase: channel ? 'exporting' : 'reading',
      message: channel ? '正在导出 ' + channel.label : '正在测量电平',
      meters,
      loudness,
    });
    let message = '';
    let failed = false;
    try {
      if (channel) {
        const saved = await save(channel.id, signal);
        message = saved ? channel.label + ' WAV 已导出' : '已取消导出';
      } else {
        const data = await read(signal);
        if (!signal.aborted) {
          meters = indexMeters(data);
          loudness = data.loudness;
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        failed = true;
        message = error instanceof Error ? error.message : action + '失败，请检查素材后重试。';
      }
    } finally {
      task = undefined;
      if (!disposed)
        report({
          phase: 'idle',
          meters,
          ...(loudness && { loudness }),
          failed,
          message: signal.aborted ? '已取消' + action : message,
        });
    }
  }

  return {
    run,
    cancel() {
      if (!task || disposed || task.signal.aborted) return;
      task.abort();
      report({ phase: 'cancelling', message: '正在取消', meters });
    },
    dispose() {
      disposed = true;
      task?.abort();
    },
  };
}
