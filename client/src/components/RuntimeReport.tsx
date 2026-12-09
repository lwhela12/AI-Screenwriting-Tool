import React, { useMemo, useRef, useState } from 'react';
import { ScriptReport } from './editor-v2/reports';
import { SceneInfo } from './editor-v2/scenes';
import { formatClock, formatRuntime, timingRange, totalSeconds } from './editor-v2/runtime';

interface RuntimeReportProps {
  report: ScriptReport;
  sceneNumber: (scene: SceneInfo) => string;
  onOpenScene: (scene: SceneInfo) => void;
}

interface Point {
  scene: SceneInfo;
  /** Pages and estimated minutes at the end of the scene. */
  pages: number;
  minutes: number;
}

/** "+0:12", "−1:05": how far the estimate is from the page count. */
function signedClock(seconds: number): string {
  const r = Math.round(seconds);
  if (r === 0) return '0:00';
  return `${r > 0 ? '+' : '−'}${formatClock(Math.abs(r))}`;
}

const W = 800;
const H = 260;
const PAD = { left: 40, right: 16, top: 12, bottom: 28 };

function ticks(max: number): number[] {
  const step = max > 100 ? 20 : max > 40 ? 10 : max > 16 ? 5 : max > 6 ? 2 : 1;
  const out: number[] = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}

/** Cumulative estimated minutes against pages, with the page-a-minute line for reference. */
const PaceChart: React.FC<{ points: Point[]; sceneNumber: (scene: SceneInfo) => string }> = ({ points, sceneNumber }) => {
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const last = points[points.length - 1];
  const max = Math.max(1, Math.ceil(Math.max(last.pages, last.minutes)));
  const x = (pages: number) => PAD.left + (pages / max) * (W - PAD.left - PAD.right);
  const y = (minutes: number) => H - PAD.bottom - (minutes / max) * (H - PAD.top - PAD.bottom);
  const path = ['M', x(0), y(0), ...points.flatMap(p => ['L', x(p.pages), y(p.minutes)])].join(' ');
  const t = ticks(max);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const pages = ((((e.clientX - rect.left) / rect.width) * W - PAD.left) / (W - PAD.left - PAD.right)) * max;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.pages - pages) < Math.abs(points[best].pages - pages)) best = i;
    });
    setHover(best);
  };

  const h = hover === null ? null : points[hover];
  return (
    <div className="pace-chart">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Estimated minutes against pages" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {t.map(v => (
          <g key={v}>
            <line className="pace-grid" x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} />
            <text className="pace-tick" x={PAD.left - 6} y={y(v) + 4} textAnchor="end">
              {v}
            </text>
            <text className="pace-tick" x={x(v)} y={H - PAD.bottom + 16} textAnchor="middle">
              {v}
            </text>
          </g>
        ))}
        <line className="pace-reference" x1={x(0)} y1={y(0)} x2={x(max)} y2={y(max)} />
        <path className="pace-line" d={path} />
        {h && (
          <>
            <line className="pace-crosshair" x1={x(h.pages)} x2={x(h.pages)} y1={PAD.top} y2={H - PAD.bottom} />
            <circle className="pace-marker" cx={x(h.pages)} cy={y(h.minutes)} r={4.5} />
          </>
        )}
      </svg>
      <div className="pace-legend">
        <span className="pace-key line" /> Estimate
        <span className="pace-key reference" /> A page a minute
        <span className="pace-axes">Minutes (up) against pages (across)</span>
      </div>
      {h && (
        <div className="pace-tooltip" style={{ left: `${(x(h.pages) / W) * 100}%` }}>
          <div className="pace-tooltip-title">
            {sceneNumber(h.scene)}. {h.scene.heading || '(untitled)'}
          </div>
          <div>
            End of page {h.pages.toFixed(1)} · about {formatRuntime(h.minutes * 60)} in
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * Estimated running time: the total with a likely range, where the estimate
 * and the page count part ways, and each scene's time.
 */
export const RuntimeReport: React.FC<RuntimeReportProps> = ({ report, sceneNumber, onOpenScene }) => {
  const total = totalSeconds(report.timing);
  const [low, high] = timingRange(report.timing, true);
  const scenes = report.scenes.filter(s => !s.scene.opening || totalSeconds(s.scene.timing) > 0).map(s => s.scene);
  const laidOut = report.scenes.some(s => s.scene.eighths > 0);

  const points = useMemo(() => {
    const out: Point[] = [];
    let pages = 0;
    let seconds = 0;
    for (const scene of scenes) {
      pages += scene.eighths / 8;
      seconds += totalSeconds(scene.timing);
      out.push({ scene, pages, minutes: seconds / 60 });
    }
    return out;
  }, [scenes]);

  // Stretches: a structure label opens one and it runs to the next label.
  const stretches = useMemo(() => {
    const out: { label: string; first: SceneInfo; eighths: number; seconds: number }[] = [];
    for (const scene of scenes) {
      if (scene.structure || !out.length) out.push({ label: scene.structure || 'Before the first label', first: scene, eighths: 0, seconds: 0 });
      const s = out[out.length - 1];
      s.eighths += scene.eighths;
      s.seconds += totalSeconds(scene.timing);
    }
    return out.some(s => s.first.structure) ? out : [];
  }, [scenes]);

  const dialogueShare = total ? report.timing.dialogue / total : 0;
  return (
    <section>
      <div className="reports-section-head">
        <h2>Running time</h2>
      </div>
      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="stat-value">{formatRuntime(total)}</div>
          <div className="stat-label">estimated running time</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">
            {formatRuntime(low)} – {formatRuntime(high)}
          </div>
          <div className="stat-label">likely range</div>
        </div>
        {laidOut && (
          <div className="stat-tile">
            <div className="stat-value">{report.pages ? Math.round(total / report.pages) : 0}s</div>
            <div className="stat-label">per page, against 60 by page count</div>
          </div>
        )}
        <div className="stat-tile">
          <div className="stat-value">{Math.round(dialogueShare * 100)}%</div>
          <div className="stat-label">of the time is dialogue</div>
        </div>
      </div>
      <p className="runtime-method">
        Dialogue is timed by the words spoken, action by its printed lines, with a few seconds for each scene and each written pause. Action is the uncertain part, which is
        why the range widens in action-heavy scripts. An estimate for pacing, not a stopwatch.
      </p>

      {laidOut && points.length > 1 && (
        <>
          <h3>Minutes against pages</h3>
          <PaceChart points={points} sceneNumber={sceneNumber} />
        </>
      )}

      {laidOut && stretches.length > 0 && (
        <>
          <h3>By stretch</h3>
          <table className="report-table">
            <thead>
              <tr>
                <th>Stretch</th>
                <th className="num">Pages</th>
                <th className="num">By page count</th>
                <th className="num">Estimate</th>
                <th className="num">Difference</th>
              </tr>
            </thead>
            <tbody>
              {stretches.map(s => (
                <tr key={s.first.index}>
                  <td>
                    <button className="link heading" onClick={() => onOpenScene(s.first)}>
                      {s.label}
                    </button>
                  </td>
                  <td className="num">{(s.eighths / 8).toFixed(1)}</td>
                  <td className="num">{formatClock((s.eighths / 8) * 60)}</td>
                  <td className="num">{formatClock(s.seconds)}</td>
                  <td className="num">{signedClock(s.seconds - (s.eighths / 8) * 60)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3>Scene by scene</h3>
      <table className="report-table">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Heading</th>
            {laidOut && <th className="num">Length</th>}
            {laidOut && <th className="num">By page count</th>}
            <th className="num">Estimate</th>
            <th className="num">Range</th>
            {laidOut && <th className="num">Difference</th>}
          </tr>
        </thead>
        <tbody>
          {scenes.map(scene => {
            const seconds = totalSeconds(scene.timing);
            const [lo, hi] = timingRange(scene.timing);
            const byPage = (scene.eighths / 8) * 60;
            return (
              <tr key={scene.index}>
                <td className="num">{scene.opening ? '' : sceneNumber(scene)}</td>
                <td>
                  <button className="link heading" onClick={() => onOpenScene(scene)}>
                    {scene.opening ? 'Before the first scene' : scene.heading || '(untitled)'}
                  </button>
                </td>
                {laidOut && <td className="num">{scene.eighths ? `${scene.eighths}/8` : ''}</td>}
                {laidOut && <td className="num">{formatClock(byPage)}</td>}
                <td className="num">{formatClock(seconds)}</td>
                <td className="num muted">
                  {formatClock(lo)}–{formatClock(hi)}
                </td>
                {laidOut && <td className="num">{signedClock(seconds - byPage)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
};

export default RuntimeReport;
