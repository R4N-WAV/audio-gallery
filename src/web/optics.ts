/**
 * Optical layer: one transparent, pointer-inert canvas above the page that paints only the rim band
 * of registered floating controls. It samples a shared procedural monochrome field in viewport
 * coordinates (a shader cannot sample live DOM), bends it near the perimeter and adds sparse glints.
 * Centres stay transparent so the CSS translucent surface and real backdrop blur show through, and
 * DOM labels are never inside the rim band. Render on demand only: no idle loop.
 */
import { useEffect, type RefObject } from 'react'

export type Shape = 'capsule' | 'circle' | 'squircle' | 'rounded'
export interface OpticSpec { shape: Shape; radius?: number; rim?: number; displacement?: number }

interface Entry { el: HTMLElement; spec: OpticSpec }
const entries = new Set<Entry>()
let canvas: HTMLCanvasElement | null = null
let gl: WebGLRenderingContext | null = null
let prog: WebGLProgram | null = null
let fieldTex: WebGLTexture | null = null
let frame = 0
let enabled = true
export const tuning = { glint: 1, pExponent: 4.3, showGrid: false }

const VS = `attribute vec2 a; uniform vec4 rect; uniform vec2 vp; varying vec2 px;
void main(){ vec2 p = rect.xy + a * rect.zw; px = p; vec2 c = p / vp * 2.0 - 1.0; gl_Position = vec4(c.x, -c.y, 0.0, 1.0); }`

// Shape distance: d = inward distance (CSS px, positive inside), n = outward unit normal.
const FS = `precision highp float;
varying vec2 px; uniform vec4 box; uniform float radius; uniform int shape; uniform float pexp;
uniform float w; uniform float D; uniform vec2 vp; uniform float dpr; uniform float glintAmt;
uniform sampler2D scene; uniform float grid;
float sdRound(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q,0.0)) + min(max(q.x,q.y),0.0) - r; }
float sdSquircle(vec2 p, float a, float pe){
  vec2 u = abs(p)/a; float F = pow(u.x,pe) + pow(u.y,pe) - 1.0;
  vec2 g = vec2(pe*pow(max(u.x,1e-4),pe-1.0), pe*pow(max(u.y,1e-4),pe-1.0)) / a;
  return F / max(length(g), 1e-3);
}
float sdf(vec2 p, vec2 hs){
  if (shape == 2) return sdSquircle(p, hs.x, pexp);
  if (shape == 1) return length(p) - hs.x;
  return sdRound(p, hs, radius);
}
vec3 field(vec2 q){
  vec3 base = texture2D(scene, q / vp).rgb;
  if (grid > 0.5) { vec2 g = mod(q, 24.0); float line = step(g.x, 1.0) + step(g.y, 1.0);
    float diag = step(abs(q.y - (q.x * 0.58 + 40.0)), 1.0); base = mix(base, vec3(0.55), clamp(line*0.5 + diag, 0.0, 1.0)); }
  return base;
}
void main(){
  vec2 c = box.xy + box.zw * 0.5; vec2 hs = box.zw * 0.5; vec2 p = px - c;
  float s = sdf(p, hs); float d = -s;
  float e = 0.75 / dpr;
  vec2 n = normalize(vec2(sdf(p + vec2(e,0.0), hs) - sdf(p - vec2(e,0.0), hs), sdf(p + vec2(0.0,e), hs) - sdf(p - vec2(0.0,e), hs)) + 1e-6);
  float coverage = clamp(0.5 + d * dpr, 0.0, 1.0);
  if (coverage <= 0.0 || d > w + 1.0) discard;
  float u = clamp(d / max(w, 0.001), 0.0, 1.0);
  float bend = (1.0-u)*(1.0-u);
  // Refraction: the rim bends the backing; only the light it gathers is added.
  vec2 q = clamp(px - n * D * bend, vec2(0.0), vp);
  vec3 lensGain = max(field(q) - field(px), 0.0) * 5.0 * bend;
  vec2 lightDir = normalize(vec2(-0.72, -1.0));
  float facing = dot(n, lightDir);
  float glint = pow(max(facing,0.0), 7.0) + 0.38 * pow(max(-facing,0.0), 10.0);
  float edge = 1.0 - smoothstep(0.0, 1.1, max(d,0.0));
  float caustic = bend * (0.35 + 0.65 * abs(facing));
  float light = edge * (0.05 + 0.80 * glint * glintAmt) + caustic * 0.05 + bend * 0.10 * glint * glintAmt;
  vec3 col = (vec3(light) + lensGain) * coverage;
  // Additive only (alpha 0 with premultiplied ONE, ONE_MINUS_SRC_ALPHA): glass gathers light, it never darkens.
  gl_FragColor = vec4(col, 0.0);
}`

function compile(g: WebGLRenderingContext, type: number, src: string) {
  const s = g.createShader(type)!
  g.shaderSource(s, src); g.compileShader(s)
  if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? 'shader')
  return s
}

/** The shared backing: broad neutral falloff (#050505 → ~#141414 near upper left) plus faint low-frequency variation. */
function makeField(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(64, Math.round(w / 4)); c.height = Math.max(64, Math.round(h / 4))
  const x = c.getContext('2d')!
  const grad = x.createRadialGradient(0, 0, 0, 0, 0, Math.hypot(c.width, c.height) * 0.9)
  grad.addColorStop(0, '#141414'); grad.addColorStop(1, '#050505')
  x.fillStyle = grad; x.fillRect(0, 0, c.width, c.height)
  const img = x.getImageData(0, 0, c.width, c.height)
  for (let j = 0; j < c.height; j++) for (let i = 0; i < c.width; i++) {
    const v = Math.sin(i * 0.11) * Math.cos(j * 0.07) + Math.sin((i + j) * 0.043)
    const k = (j * c.width + i) * 4, add = v * 3.2
    img.data[k] = img.data[k]! + add; img.data[k + 1] = img.data[k + 1]! + add; img.data[k + 2] = img.data[k + 2]! + add
  }
  x.putImageData(img, 0, 0)
  return c
}

function disable(reason: string) {
  enabled = false
  document.documentElement.dataset.optics = 'off'
  document.documentElement.dataset.opticsReason = reason
  if (canvas) canvas.style.display = 'none'
}

function init(): boolean {
  if (gl) return true
  if (!enabled) return false
  canvas = document.createElement('canvas')
  canvas.className = 'optics-layer'
  canvas.setAttribute('aria-hidden', 'true')
  document.body.appendChild(canvas)
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; disable('context-lost') })
  gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false })
  if (!gl) { disable('no-webgl'); return false }
  try {
    prog = gl.createProgram()!
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS)); gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link')
  } catch { disable('shader'); return false }
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  fieldTex = gl.createTexture()
  document.documentElement.dataset.optics = 'on'
  window.addEventListener('resize', () => { if (fieldTex) uploadField(); schedule() })
  window.addEventListener('scroll', schedule, { passive: true })
  window.visualViewport?.addEventListener('resize', () => { uploadField(); schedule() })
  window.visualViewport?.addEventListener('scroll', schedule)
  uploadField()
  return true
}

function uploadField() {
  if (!gl) return
  gl.bindTexture(gl.TEXTURE_2D, fieldTex)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, makeField(innerWidth, innerHeight))
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

export function schedule() { if (!frame && enabled && gl) frame = requestAnimationFrame(render) }

let slowFrames = 0
function render() {
  frame = 0
  if (!gl || !canvas || !prog) return
  const t0 = performance.now()
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const W = innerWidth, H = innerHeight
  // While the page is pinch- or focus-zoomed, iOS places fixed layers and reports rects in different
  // coordinates, so highlights would float beside their controls. The CSS rim alone is enough then.
  const zoomed = Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01
  canvas.style.visibility = zoomed ? 'hidden' : ''
  if (zoomed) return
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr) }
  // Never 100vh/100vw: on iOS Safari 100vh is the collapsed-toolbar height and would stretch the drawing.
  if (canvas.style.width !== `${W}px`) canvas.style.width = `${W}px`
  if (canvas.style.height !== `${H}px`) canvas.style.height = `${H}px`
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
  gl.useProgram(prog)
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  const U = (n: string) => gl!.getUniformLocation(prog!, n)
  gl.uniform2f(U('vp'), W, H); gl.uniform1f(U('dpr'), dpr); gl.uniform1f(U('pexp'), tuning.pExponent)
  gl.uniform1f(U('glintAmt'), tuning.glint); gl.uniform1f(U('grid'), tuning.showGrid ? 1 : 0)
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fieldTex); gl.uniform1i(U('scene'), 0)
  for (const { el, spec } of entries) {
    if (!el.isConnected || el.closest('[inert]') || el.closest('[data-optics-hidden]')) continue
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > H) continue
    const pad = 2
    gl.uniform4f(U('rect'), r.left - pad, r.top - pad, r.width + 2 * pad, r.height + 2 * pad)
    gl.uniform4f(U('box'), r.left, r.top, r.width, r.height)
    const shape = spec.shape === 'circle' ? 1 : spec.shape === 'squircle' ? 2 : 0
    const radius = spec.shape === 'capsule' ? Math.min(r.width, r.height) / 2 : spec.radius ?? 14
    gl.uniform1i(U('shape'), shape); gl.uniform1f(U('radius'), radius)
    gl.uniform1f(U('w'), spec.rim ?? (Math.min(r.width, r.height) <= 48 ? 3 : 6))
    gl.uniform1f(U('D'), spec.displacement ?? (Math.min(r.width, r.height) <= 48 ? 1 : 2))
    const x0 = Math.floor((r.left - pad) * dpr), y0 = Math.floor((H - r.bottom - pad) * dpr)
    gl.enable(gl.SCISSOR_TEST); gl.scissor(x0, y0, Math.ceil((r.width + 2 * pad) * dpr), Math.ceil((r.height + 2 * pad) * dpr))
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.disable(gl.SCISSOR_TEST)
  }
  // Under sustained frame pressure, give up optics rather than the player.
  if (performance.now() - t0 > 8) { if (++slowFrames > 30) disable('frame-pressure') } else slowFrames = 0
}

export function setOpticsPreference(opaque: boolean) {
  localStorage.setItem('ag.opaque', opaque ? '1' : '0')
  document.documentElement.dataset.surface = opaque ? 'opaque' : 'glass'
  if (opaque) { if (canvas) canvas.style.display = 'none' } else if (enabled) { if (canvas) canvas.style.display = ''; init(); schedule() }
}
export function opaquePreferred(): boolean { return localStorage.getItem('ag.opaque') === '1' }

let ro: ResizeObserver | null = null
export function useOptical(ref: RefObject<HTMLElement | null>, spec: OpticSpec, deps: unknown[] = []) {
  useEffect(() => {
    const el = ref.current
    if (!el || opaquePreferred() || matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches) return
    if (!init()) return
    const entry = { el, spec }
    entries.add(entry)
    ro ??= new ResizeObserver(schedule)
    ro.observe(el)
    schedule()
    return () => { entries.delete(entry); ro?.unobserve(el); schedule() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/** Pressed-state highlight at the contact point; moves only a visual child. */
export function pressLight(e: React.PointerEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  e.currentTarget.style.setProperty('--px', `${e.clientX - r.left}px`)
  e.currentTarget.style.setProperty('--py', `${e.clientY - r.top}px`)
}
