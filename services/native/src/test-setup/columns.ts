/// Whether a launch asks for the system's split view on a device that has our columns (ov-2285): never, in the app as it
/// ships. A test build gets columns-on.ts in this one's place, as index.ts says of on.tsx. Apart from that, which loads the app's
/// own columns and so what asks this.
export const systemColumns = false as boolean
