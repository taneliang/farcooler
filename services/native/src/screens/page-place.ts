/// Where a page of words is read from (ov-2285): the paragraph at its top and how far through it, found by going down the
/// page's own views, since a new width wraps each paragraph by itself. How far through the whole page it is won't do: two
/// or three paragraphs off, on a phone's width and back. Nothing here is React: the Node tests load it.
///
/// A view's ref knows its children and where they are, in a browser and in React Native alike. The page made again has the
/// same views in the same order, so a paragraph is named by which child it is at each level.

export interface Seen { readonly children: ArrayLike<Seen>; getBoundingClientRect(): { readonly top: number; readonly height: number } }
export interface PagePlace { readonly path: readonly number[]; readonly through: number }

/// No taller than two lines or so: what is in it is no better a place.
const SMALL = 40

/// The place at `edge`, in points from the content's start. Between two views it is the start of the next.
export function pagePlaceAt(content: Seen, edge: number): PagePlace {
  const start = content.getBoundingClientRect().top, path: number[] = []
  let node = content
  for (;;) {
    const { top, height } = node.getBoundingClientRect(), into = edge - (top - start)
    const here = { path, through: height > 0 ? Math.min(1, Math.max(0, into / height)) : 0 }
    if (into <= 0 || height <= SMALL) return here
    let on = -1, tallest = 0, after = -1, soonest = Infinity
    for (let i = 0; i < node.children.length; i++) {
      const box = node.children[i].getBoundingClientRect(), from = box.top - start
      if (box.height <= 0) continue
      // Beside each other, as a mark and its words are, the taller is what is read.
      if (from <= edge && edge < from + box.height) { if (box.height > tallest) { on = i; tallest = box.height } }
      else if (from > edge && from < soonest) { after = i; soonest = from }
    }
    const next = on < 0 ? after : on
    if (next < 0) return here
    path.push(next)
    node = node.children[next]
  }
}

/// Where that is in the page as it is now, in points from the content's start. What isn't there any more is left at the
/// nearest view that held it.
export function offsetOf(content: Seen, { path, through }: PagePlace): number {
  let node = content, whole = true
  for (const i of path) {
    const next = node.children[i]
    if (!next) { whole = false; break }
    node = next
  }
  const { top, height } = node.getBoundingClientRect()
  return top - content.getBoundingClientRect().top + (whole ? through * height : 0)
}
