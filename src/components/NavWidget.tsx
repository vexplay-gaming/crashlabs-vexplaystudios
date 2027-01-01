import { useMemo, useState } from 'react';
import {
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Map as MapIcon,
  MapPin,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  buildNavRoutePoints,
  getNavDestinationById,
  MAP_ROAD_LABELS,
  NAV_DESTINATIONS,
  type RouteWaypoint,
} from '../game/navigation';
import type { MapId, NavManeuver, NavSnapshot } from '../game/types';
import {
  getMotorwayRampCenterX,
  MOTORWAY_ACCESS_X,
  MOTORWAY_RAMPS,
} from '../game/world';

interface NavWidgetProps {
  mapId: MapId;
  nav: NavSnapshot;
  onSelectDestination: (destId: string | null) => void;
}

function formatDist(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.max(0, Math.round(m / 5) * 5)} m`;
}

function ManeuverIcon({ maneuver }: { maneuver: NavManeuver }) {
  const cls = 'w-4 h-4 shrink-0';
  switch (maneuver) {
    case 'arrived':
      return <Flag className={`${cls} text-emerald-300`} />;
    case 'slight-left':
      return <ArrowUpLeft className={`${cls} text-violet-200`} />;
    case 'slight-right':
      return <ArrowUpRight className={`${cls} text-violet-200`} />;
    case 'left':
      return <CornerUpLeft className={`${cls} text-violet-200`} />;
    case 'right':
    case 'exit-right':
      return <CornerUpRight className={`${cls} text-amber-300`} />;
    case 'exit-left':
      return <CornerUpLeft className={`${cls} text-amber-300`} />;
    case 'merge':
      return <ArrowUpLeft className={`${cls} text-sky-300`} />;
    case 'uturn':
      return <RotateCcw className={`${cls} text-amber-300`} />;
    default:
      return <ArrowUp className={`${cls} text-violet-200`} />;
  }
}

export function NavWidget({ mapId, nav, onSelectDestination }: NavWidgetProps) {
  const [mapOpen, setMapOpen] = useState(false);

  const destinations = NAV_DESTINATIONS[mapId];
  const labels = MAP_ROAD_LABELS[mapId];

  // Map projection to 240x188 SVG viewBox
  const project = useMemo(() => {
    if (mapId === 'motorway') {
      // X: -52..52 -> 18..222, Z: -340..340 -> 12..176
      return {
        toX: (x: number) => 120 + (x / 54) * 96,
        toY: (z: number) => 94 + (z / 340) * 80,
      };
    }
    // Arenas: -126..126 -> 12..228, -126..126 -> 12..176
    return {
      toX: (x: number) => 120 + (x / 126) * 84,
      toY: (z: number) => 94 + (z / 126) * 76,
    };
  }, [mapId]);

  // Precompute curved motorway ramp SVG paths from real world.ts definitions
  const motorwayRampPaths = useMemo(() => {
    if (mapId !== 'motorway') return [];
    return MOTORWAY_RAMPS.map((r) => {
      const parts: string[] = [];
      for (let i = 0; i <= 12; i++) {
        const z = r.zStart + ((r.zEnd - r.zStart) * i) / 12;
        const x = getMotorwayRampCenterX(r, z);
        const sx = project.toX(x).toFixed(1);
        const sy = project.toY(z).toFixed(1);
        parts.push(`${i === 0 ? 'M' : 'L'}${sx},${sy}`);
      }
      return { id: r.id, d: parts.join(' ') };
    });
  }, [mapId, project]);

  // Live route SVG polyline
  const routePath = useMemo(() => {
    if (!nav.active || !nav.destinationId) return '';
    const dest = getNavDestinationById(mapId, nav.destinationId);
    if (!dest) return '';
    const buf: RouteWaypoint[] = [];
    const pts = buildNavRoutePoints(mapId, nav.playerX, nav.playerZ, dest, buf);
    return pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${project.toX(p.x).toFixed(1)},${project.toY(p.z).toFixed(1)}`)
      .join(' ');
  }, [mapId, nav.active, nav.destinationId, nav.playerX, nav.playerZ, project]);

  const carSvgX = Math.max(10, Math.min(230, project.toX(nav.playerX)));
  const carSvgY = Math.max(10, Math.min(178, project.toY(nav.playerZ)));
  // Forward (-sin(yaw), -cos(yaw)) -> SVG rotation where 0 deg points up (-Y)
  const carRotDeg = (-nav.playerYaw * 180) / Math.PI;

  return (
    <div className="pointer-events-auto flex flex-col items-start gap-1.5 w-fit max-w-[272px]">
      {/* Always-visible Live Road Name Bar */}
      <div className="hud-surface-subtle rounded-lg px-2.5 py-1.5 flex items-center gap-2 border border-white/10">
        <div
          className="w-7 h-7 rounded-md bg-white/10 flex flex-col items-center justify-center shrink-0 border border-white/10"
          title={`Heading ${nav.heading}`}
        >
          <Compass className="w-3 h-3 text-violet-300 leading-none" />
          <span className="font-mono-num text-[9px] font-bold leading-none text-white mt-0.5">
            {nav.heading}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setMapOpen((v) => !v)}
          className="flex flex-col items-start text-left min-w-[118px] cursor-pointer"
          title="Open road map & GPS navigation"
        >
          <span className="text-[12px] font-semibold leading-tight text-white truncate max-w-[162px]">
            {nav.currentRoad}
          </span>
          <span className="text-[10px] font-mono-num leading-tight text-slate-400 truncate max-w-[162px]">
            {nav.zoneDetail}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setMapOpen((v) => !v)}
          className={`px-2 py-1 rounded-md text-[10px] font-semibold flex items-center gap-1 cursor-pointer shrink-0 transition-colors ${
            mapOpen || nav.active
              ? 'bg-violet-500/25 text-violet-200 border border-violet-400/50'
              : 'bg-white/10 text-slate-200 hover:bg-white/20 hover:text-white'
          }`}
          title="Toggle labeled map & GPS destinations"
        >
          <MapIcon className="w-3 h-3" />
          <span>Nav</span>
        </button>
      </div>

      {/* Turn-by-Turn Active Guidance Banner */}
      {nav.active && (
        <div
          className={`hud-surface rounded-lg px-2.5 py-1.5 w-full flex items-center gap-2 border ${
            nav.arrived
              ? 'border-emerald-400/55 bg-emerald-950/50'
              : 'border-violet-400/45'
          }`}
        >
          <ManeuverIcon maneuver={nav.maneuver} />
          <div className="flex flex-col min-w-0 flex-1">
            <span className="text-[11px] font-semibold text-white leading-tight truncate" title={nav.instruction}>
              {nav.instruction}
            </span>
            <span className="text-[10px] font-mono-num text-slate-300 leading-tight">
              {nav.arrived ? (
                <span className="text-emerald-300">Destination reached</span>
              ) : (
                <>
                  {formatDist(nav.distanceM)} · ~{nav.etaSec}s · {nav.destinationName}
                </>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onSelectDestination(null)}
            className="p-1 rounded hover:bg-white/15 text-slate-400 hover:text-white cursor-pointer shrink-0"
            title="Clear navigation route"
            aria-label="Clear navigation route"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Expandable Labeled Mini-Map & Destination Picker */}
      {mapOpen && (
        <div className="hud-surface rounded-xl p-2.5 w-[262px] border border-white/15 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white">
              <MapPin className="w-3.5 h-3.5 text-violet-300" />
              <span>
                {mapId === 'motorway' ? 'M1 Motorway Map' : mapId === 'grid' ? 'Grid Lab Map' : 'Desert Map'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {nav.active && (
                <button
                  type="button"
                  onClick={() => onSelectDestination(null)}
                  className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[9px] text-slate-300 cursor-pointer"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setMapOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer p-0.5"
                aria-label="Close navigation map"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Real-geometry SVG Mini-Map with Road Names */}
          <svg
            viewBox="0 0 240 188"
            className="w-full h-[176px] rounded-lg bg-[#0d1218] border border-white/10"
            aria-label="Interactive road map"
          >
            {mapId === 'motorway' ? (
              <>
                {/* Main M1 dual carriageway */}
                <rect
                  x={project.toX(-15)}
                  y={10}
                  width={project.toX(15) - project.toX(-15)}
                  height={168}
                  rx={2}
                  fill="#262f3b"
                />
                {/* Center median */}
                <line x1={120} y1={10} x2={120} y2={178} stroke="#64748b" strokeWidth={1.6} />
                {/* Parallel East & West access roads */}
                <line
                  x1={project.toX(-MOTORWAY_ACCESS_X)}
                  y1={10}
                  x2={project.toX(-MOTORWAY_ACCESS_X)}
                  y2={178}
                  stroke="#3b4757"
                  strokeWidth={6}
                />
                <line
                  x1={project.toX(MOTORWAY_ACCESS_X)}
                  y1={10}
                  x2={project.toX(MOTORWAY_ACCESS_X)}
                  y2={178}
                  stroke="#3b4757"
                  strokeWidth={6}
                />
                {/* Curved Exit & Merge ramps */}
                {motorwayRampPaths.map((rp) => (
                  <path
                    key={rp.id}
                    d={rp.d}
                    fill="none"
                    stroke="#475569"
                    strokeWidth={5}
                    strokeLinecap="round"
                  />
                ))}
              </>
            ) : (
              <>
                {/* Arena perimeter box */}
                <rect
                  x={project.toX(-118)}
                  y={project.toY(-118)}
                  width={project.toX(118) - project.toX(-118)}
                  height={project.toY(118) - project.toY(-118)}
                  rx={4}
                  fill={mapId === 'desert' ? '#2c2620' : '#252b34'}
                  stroke="#64748b"
                  strokeWidth={1.5}
                />
                {mapId === 'desert' ? (
                  <>
                    <circle cx={project.toX(-46)} cy={project.toY(24)} r={17} fill="#1d3545" opacity={0.9} />
                    <ellipse cx={project.toX(54)} cy={project.toY(34)} rx={22} ry={16} fill="#524132" opacity={0.9} />
                    <circle cx={project.toX(-56)} cy={project.toY(-26)} r={16} fill="#36596e" opacity={0.9} />
                    <rect x={project.toX(-6)} y={project.toY(-64)} width={12} height={42} rx={1.5} fill="#64748b" opacity={0.7} />
                    <rect x={project.toX(-26)} y={project.toY(-18)} width={9} height={20} rx={1} fill="#64748b" opacity={0.55} />
                    <rect x={project.toX(38)} y={project.toY(-26)} width={7} height={10} rx={1} fill="#64748b" opacity={0.55} />
                  </>
                ) : (
                  <>
                    <circle cx={project.toX(-74)} cy={project.toY(-34)} r={17} fill="#36596e" opacity={0.9} />
                    <circle cx={project.toX(74)} cy={project.toY(-34)} r={17} fill="#1d3545" opacity={0.9} />
                    <rect x={project.toX(-8)} y={project.toY(-72)} width={16} height={58} rx={1.5} fill="#64748b" opacity={0.75} />
                    <rect x={project.toX(-49)} y={project.toY(-6)} width={8} height={28} rx={1} fill="#64748b" opacity={0.55} />
                    <rect x={project.toX(41)} y={project.toY(-2)} width={10} height={24} rx={1} fill="#64748b" opacity={0.55} />
                  </>
                )}
              </>
            )}

            {/* Road name labels */}
            {labels.map((lbl) => (
              <text
                key={lbl.label}
                x={project.toX(lbl.x)}
                y={project.toY(lbl.z)}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="rgba(226,232,240,0.68)"
                fontSize={7.2}
                fontWeight={600}
                transform={
                  lbl.vertical
                    ? `rotate(-90 ${project.toX(lbl.x)} ${project.toY(lbl.z)})`
                    : undefined
                }
                style={{ pointerEvents: 'none' }}
              >
                {lbl.label}
              </text>
            ))}

            {/* Active GPS Route Polyline */}
            {routePath && (
              <path
                d={routePath}
                fill="none"
                stroke="#a78bfa"
                strokeWidth={2.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="4 2.5"
              />
            )}

            {/* Clickable Destination Pins */}
            {destinations.map((d) => {
              const selected = nav.destinationId === d.id;
              const cx = project.toX(d.x);
              const cy = project.toY(d.z);
              return (
                <g
                  key={d.id}
                  onClick={() => onSelectDestination(selected ? null : d.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={selected ? 5.8 : 4.2}
                    fill={selected ? '#a78bfa' : 'rgba(15,23,42,0.85)'}
                    stroke={selected ? '#ffffff' : '#a78bfa'}
                    strokeWidth={selected ? 1.5 : 1.1}
                  />
                  {selected && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={8.5}
                      fill="none"
                      stroke="#a78bfa"
                      strokeWidth={1}
                      opacity={0.65}
                    />
                  )}
                </g>
              );
            })}

            {/* Live Rotating Player Car Arrow */}
            <g transform={`translate(${carSvgX} ${carSvgY}) rotate(${carRotDeg})`}>
              <polygon
                points="0,-6.5 4.6,5 0,2.5 -4.6,5"
                fill="#38bdf8"
                stroke="#0b1118"
                strokeWidth={1.1}
              />
            </g>
          </svg>

          {/* Compact Destination Quick-Select Grid */}
          <div className="grid grid-cols-2 gap-1 max-h-[118px] overflow-y-auto">
            {destinations.map((d) => {
              const active = nav.destinationId === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onSelectDestination(active ? null : d.id)}
                  className={`px-2 py-1 rounded-md text-[10px] font-medium text-left truncate cursor-pointer transition-colors border ${
                    active
                      ? 'bg-violet-500/30 border-violet-400/60 text-violet-100'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/15 hover:text-white'
                  }`}
                  title={`Navigate to ${d.name}`}
                >
                  {d.shortName}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
