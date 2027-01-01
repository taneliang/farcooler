/// The web export's (chat-choice.ts): `localStorage['fc.beside']`, '0' where the chat's own column is hidden.

export const readBeside = (): boolean => typeof localStorage === 'undefined' || localStorage.getItem('fc.beside') !== '0'
export const keepBeside = (beside: boolean): void => localStorage.setItem('fc.beside', beside ? '1' : '0')
