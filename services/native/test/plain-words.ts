/// What a page says, with a plain space for each that doesn't break (src/shared/together.ts), for tests that look for words.
export const plain = (said: string): string => said.replaceAll('\u00a0', ' ')
