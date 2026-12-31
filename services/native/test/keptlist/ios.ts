/// The page stands in for iOS, under whose header a list rests. Imported first: header.tsx asks as it loads.
import { Platform } from 'react-native'

;(Platform as { OS: string }).OS = 'ios'
