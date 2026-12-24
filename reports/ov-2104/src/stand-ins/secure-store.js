export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1
export const getItem = key => localStorage.getItem(`secure:${key}`)
export const setItem = (key, value) => localStorage.setItem(`secure:${key}`, value)
