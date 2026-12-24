/// Which system the page stands in for, by its title. Imported first: the frame asks as it loads.
import { Platform } from 'react-native'

export const { os, runs } = JSON.parse(decodeURIComponent(document.title))
;(Platform as { OS: string }).OS = os
