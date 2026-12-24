// First, so an error in what the app loads next is kept (ov-2103).
import './src/faults/native'
import { registerRootComponent } from 'expo'

import App from './src/App'

registerRootComponent(App)
