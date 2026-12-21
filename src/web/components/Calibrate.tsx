import { useRef, useState } from 'react'
import { useOptical, schedule, tuning } from '../optics'

function Control({ size, shape, w, D, label }: { size: [number, number]; shape: 'squircle' | 'capsule' | 'circle' | 'rounded'; w: number; D: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useOptical(ref, { shape, rim: w, displacement: D, radius: 22 }, [w, D, shape])
  void size // sized by its wrapper class
  return <div ref={ref} className="cal-control surface" role="img" aria-label={label} />
}

/** Development-only calibration view: blank controls over a 24 px grid and an oblique line, then near-black. */
export function Calibrate() {
  const [grid, setGrid] = useState(true)
  const [w, setW] = useState(6)
  const [D, setD] = useState(2)
  const [p, setP] = useState(4.3)
  const [glint, setGlint] = useState(1)
  const apply = () => { tuning.showGrid = grid; tuning.pExponent = p; tuning.glint = glint; schedule() }
  apply()
  return (
    <div className={`calibrate${grid ? ' with-grid' : ''}`}>
      <div className="cal-panel">
        <h1>Optics calibration</h1>
        <label><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> 24 px grid and oblique line</label>
        <label>Rim width w {w}px<input type="range" min={2} max={12} step={1} value={w} onChange={(e) => setW(Number(e.target.value))} /></label>
        <label>Displacement D {D}px<input type="range" min={0} max={6} step={0.5} value={D} onChange={(e) => setD(Number(e.target.value))} /></label>
        <label>Superellipse p {p.toFixed(2)}<input type="range" min={3.5} max={5} step={0.01} value={p} onChange={(e) => setP(Number(e.target.value))} /></label>
        <label>Glint {glint.toFixed(2)}<input type="range" min={0} max={2} step={0.05} value={glint} onChange={(e) => setGlint(Number(e.target.value))} /></label>
      </div>
      <div className="cal-stage">
        <div className="cal-83"><Control size={[83, 83]} shape="squircle" w={w} D={D} label="83 px squircle" /></div>
        <div className="cal-44"><Control size={[44, 44]} shape="squircle" w={3} D={1} label="44 px squircle" /></div>
        <div className="cal-44"><Control size={[44, 44]} shape="circle" w={3} D={1} label="44 px circle" /></div>
        <div className="cal-capsule"><Control size={[180, 44]} shape="capsule" w={3} D={1} label="capsule" /></div>
        <div className="cal-player"><Control size={[360, 96]} shape="rounded" w={w} D={D} label="player bar" /></div>
      </div>
    </div>
  )
}
