import React from 'react';
import { ExternalLink, Database, Layers3, Cpu } from 'lucide-react';
import { RESEARCH_DATASETS } from '../vision/datasetRegistry';

export function ResearchDatasetPanel() {
  return (
    <section className="w-full rounded-xl border border-indigo-400/20 bg-indigo-500/[0.06] p-3 text-left space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-indigo-300 font-mono-num">Research data sources</div>
          <h3 className="text-sm font-semibold text-white">Multi-dataset research lab</h3>
        </div>
        <Database className="w-5 h-5 text-indigo-300" />
      </div>
      <p className="text-[10px] leading-relaxed text-slate-400">
        Import permitted video clips and telemetry with the controls above. Large source datasets stay on their official portals;
        CrashLabs does not mirror or redistribute them.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {RESEARCH_DATASETS.map((dataset) => (
          <article key={dataset.id} className="rounded-lg border border-white/10 bg-black/20 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-100">{dataset.name}</span>
              <span className="text-[8px] uppercase tracking-wider text-slate-500">{dataset.provider}</span>
            </div>
            <p className="mt-1 text-[9px] leading-relaxed text-slate-400">{dataset.description}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {dataset.capabilities.slice(0, 4).map((capability) => (
                <span key={capability} className="rounded bg-white/5 px-1.5 py-0.5 text-[8px] text-slate-300">{capability}</span>
              ))}
            </div>
            <a href={dataset.accessUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[9px] font-semibold text-cyan-300 hover:text-cyan-200">
              Official dataset <ExternalLink className="w-3 h-3" />
            </a>
          </article>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-white/10 pt-3">
        <a href="https://github.com/commaai/openpilot" target="_blank" rel="noreferrer" className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 hover:bg-white/[0.07]">
          <div className="flex items-center gap-2 text-[10px] font-semibold text-white"><Layers3 className="w-3.5 h-3.5 text-cyan-300" /> openpilot architecture</div>
          <p className="mt-1 text-[9px] text-slate-400">Reference for modular services, calibration, trajectory planning and MPC concepts.</p>
        </a>
        <a href="https://github.com/autowarefoundation/autoware" target="_blank" rel="noreferrer" className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 hover:bg-white/[0.07]">
          <div className="flex items-center gap-2 text-[10px] font-semibold text-white"><Layers3 className="w-3.5 h-3.5 text-violet-300" /> Autoware architecture</div>
          <p className="mt-1 text-[9px] text-slate-400">Reference for perception, occupancy, behavior planning and system separation.</p>
        </a>
      </div>
      <div className="flex items-start gap-2 rounded-lg bg-amber-400/[0.07] border border-amber-300/15 p-2">
        <Cpu className="w-3.5 h-3.5 mt-0.5 text-amber-300 shrink-0" />
        <p className="text-[9px] leading-relaxed text-amber-100/80">
          Browser ML runs as a research overlay only. TensorFlow.js remains available; ONNX Runtime Web is an optional model runtime.
          Model outputs are not connected to real-vehicle controls.
        </p>
      </div>
    </section>
  );
}
