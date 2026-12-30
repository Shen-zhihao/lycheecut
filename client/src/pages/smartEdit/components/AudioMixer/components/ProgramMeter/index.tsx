// 显示主输出全片实测值与当前播放头对应的 400 ms、3 s 滑动窗口。
import type { ProgramLoudness } from '@/pages/smartEdit/lib/audioWorkbench';

export default function ProgramMeter({
  report,
  seconds,
  loading,
}: {
  report?: ProgramLoudness;
  seconds: number;
  loading: boolean;
}) {
  if (!report) return <p role="status">{loading ? '正在测量主输出…' : '暂无响度读数'}</p>;
  const { integrated, truePeak, range, momentary, shortTerm } = report;
  const index = Math.min(momentary.length - 1, Math.floor(seconds * 10));
  const readings = [
    ['综合响度', integrated, 'LUFS'],
    ['真峰值', truePeak, 'dBTP'],
    ['响度范围', range, 'LU'],
    ['瞬时响度', momentary[index], 'LUFS'],
    ['短时响度', shortTerm[index], 'LUFS'],
  ] as const;
  const size = Math.max(1, Math.ceil(momentary.length / 240));
  const points = [];
  for (let i = 0; i < momentary.length; i += size) {
    const peak = Math.max(...momentary.slice(i, i + size).map((value) => value ?? -60));
    points.push(
      ((i * 240) / momentary.length).toFixed(2) + ',' + Math.min(80, Math.max(0, -peak * 1.6)).toFixed(2)
    );
  }
  const x = (240 * index) / Math.max(1, momentary.length - 1);
  return (
    <div className="mix-tool mix-program" aria-label="主输出响度">
      <div className="mix-tool-line">
        <strong>主输出</strong>
        <small>EBU R128</small>
      </div>
      <svg className="mix-plot" viewBox="0 0 240 82" role="img" aria-label="全片瞬时响度">
        {[14, 23, 36].map((value) => (
          <line key={value} x1={0} x2={240} y1={1.6 * value} y2={1.6 * value} />
        ))}
        <polyline points={points.join(' ')} />
        <line className="mix-cursor" x1={x} x2={x} y1={0} y2={82} />
      </svg>
      {readings.map(([name, value, unit]) => (
        <div
          key={name}
          className="mix-tool-line"
          data-hot={(unit === 'dBTP' && value !== null && value !== undefined && value > -1) || undefined}
        >
          <span>{name}</span>
          <strong>
            {value == null ? '—' : value.toFixed(unit === 'dBTP' ? 2 : 1)} <small>{unit}</small>
          </strong>
        </div>
      ))}
      {truePeak !== null && truePeak > -1 && <p role="status">真峰值高于 −1 dBTP</p>}
    </div>
  );
}
