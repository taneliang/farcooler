/// A ticket's title on iOS (ov-2224): large while what is under it is at rest, and shrunk into the bar once it has been
/// scrolled. UIKit does this by itself only for a list that starts the page, and a ticket's starts under its tabs, with
/// the Activity's upside down. So the page says which of the two it is.
///
/// Shrinking gives the list 52 points more, so it takes more scrolling to shrink than to grow again: a list only that
/// much longer than its room would otherwise go back and forth.

export const shrinks = (was: boolean, y: number): boolean => y > (was ? 4 : 60)
/// The tabs that are read from, by id (null is the Activity). A terminal and a review have the page's room to themselves.
export const titled = (tab: string | null): boolean => tab === null || tab === 'activity' || tab === 'brief'
