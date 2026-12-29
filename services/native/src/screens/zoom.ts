/// Where a picture is over its stage as it is zoomed and moved (ov-2205): the sums of viewer.tsx. Nothing here is React:
/// the Node tests load it.
///
/// Places are points from the middle of the stage. `scale` is of the picture's actual size, a point for each of its
/// pixels as on the web, and `x` and `y` are how far its middle is from the stage's.

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export interface At extends Point { scale: number }

/// The whole of it in the stage, and never larger than it is.
export const fitOf = (picture: Size, stage: Size): number => Math.min(1, stage.width / picture.width, stage.height / picture.height)
export const fitted = (picture: Size, stage: Size): At => ({ scale: fitOf(picture, stage), x: 0, y: 0 })

/// As far in as it goes: three times its size, and three times the fit for one that is as small as an icon or a long page.
const mostOf = (fit: number): number => Math.max(3, fit * 3)

/// Kept over the stage: an edge of it comes no further in than the stage's own, and what is smaller stays in the middle.
export function within({ scale: asked, x, y }: At, picture: Size, stage: Size): At {
  const fit = fitOf(picture, stage)
  const scale = Math.min(mostOf(fit), Math.max(fit, asked))
  const held = (to: number, side: number, room: number): number => {
    const most = Math.max(0, (side * scale - room) / 2)
    return Math.min(most, Math.max(-most, to))
  }
  return { scale, x: held(x, picture.width, stage.width), y: held(y, picture.height, stage.height) }
}

/// Zoomed to `scale` with what is at `point` staying there.
export function zoomed(at: At, scale: number, point: Point, picture: Size, stage: Size): At {
  const to = within({ ...at, scale }, picture, stage).scale
  const by = to / at.scale
  return within({ scale: to, x: point.x - (point.x - at.x) * by, y: point.y - (point.y - at.y) * by }, picture, stage)
}

/// The fingers on it: the middle of them, and how far apart two are (0 for one).
export interface Fingers extends Point { apart: number }
export function fingersOf(touches: readonly Point[]): Fingers {
  const [a, b = a] = touches
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) }
}

/// Where it is once the fingers that were at `from`, with it at `at`, are at `to`: what was under them still is.
export function moved(at: At, from: Fingers, to: Fingers, picture: Size, stage: Size): At {
  const pinched = from.apart && to.apart ? zoomed(at, at.scale * to.apart / from.apart, from, picture, stage) : at
  return within({ ...pinched, x: pinched.x + to.x - from.x, y: pinched.y + to.y - from.y }, picture, stage)
}

/// Two taps at `point`: in to its actual size, or to twice the fit for one that fits nearly at that. From anywhere in, back out.
export function tapped(at: At, point: Point, picture: Size, stage: Size): At {
  const fit = fitOf(picture, stage)
  return at.scale > fit * 1.01 ? fitted(picture, stage) : zoomed(at, fit < 0.8 ? 1 : fit * 2, point, picture, stage)
}

/// The most of its pixels that are drawn at once: a photo of 48 million is 190 MB as the system holds it.
const MOST_DRAWN = 16_000_000
/// The size the picture is laid out at, in points, which the system decodes it for: one of the screen's pixels for each of its own.
export function drawnSize({ width, height }: Size, density: number): Size {
  const by = Math.min(1, Math.sqrt(MOST_DRAWN / (width * height))) / density
  return { width: width * by, height: height * by }
}
