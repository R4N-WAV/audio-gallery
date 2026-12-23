/**
 * One voice per device. The gallery can be open more than once, and on iOS a page shown inside another
 * app may stay alive, playing, after it was closed. Copies talk over a BroadcastChannel: the one that
 * starts playing silences the rest, and one that comes to the front takes over from any that play unseen.
 */
export interface Handover { trackId: string; revisionId: string; title: string; duration: number; queueIds: string[]; position: number }
type Message =
  | { type: 'playing'; from: string; at: number }
  | { type: 'front'; from: string }
  | { type: 'handover'; from: string; to: string; what: Handover }

interface Player {
  /** When this copy last started, to ignore an older claim that arrives late. */
  startedAt: () => number
  isPlaying: () => boolean
  release: () => Handover | null
  adopt: (h: Handover) => void
}

const me = Math.random().toString(36).slice(2) + Date.now().toString(36)
let channel: BroadcastChannel | null = null
const post = (m: Message) => { try { channel?.postMessage(m) } catch { /* closed */ } }

export function connectCopies(p: Player) {
  if (typeof BroadcastChannel === 'undefined') return
  channel = new BroadcastChannel('ag.player')
  channel.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data
    if (m.from === me) return
    if (m.type === 'playing') { if (p.isPlaying() && p.startedAt() <= m.at) p.release() }
    else if (m.type === 'front') {
      if (document.visibilityState !== 'hidden' || !p.isPlaying()) return
      const what = p.release()
      if (what) post({ type: 'handover', from: me, to: m.from, what })
    } else if (m.to === me && !p.isPlaying()) p.adopt(m.what)
  }
}
export function announcePlaying(at: number) { post({ type: 'playing', from: me, at }) }
export function announceFront() { post({ type: 'front', from: me }) }
