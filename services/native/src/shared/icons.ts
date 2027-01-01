/// Every icon in the app and the web client (ov-2090): one list of names, and
/// what each platform's own set calls it. Nothing else draws an icon:
/// test/icons.test.mjs fails on a name one set lacks, and on an icon drawn
/// another way.
///
/// - `web`: Lucide, in the web's sprite (services/web/scripts/sprite.mjs).
/// - `ios`: SF Symbols, by the system. In every iOS the app runs on.
/// - `android`: Material Symbols, outlined, or filled with `-fill`, in a font
///   that holds these alone.
///
/// To add one: a line here, then `npm run icons` in services/native and
/// `node scripts/sprite.mjs` in services/web. The core sends some of these
/// names itself (a tool line's, a plan row's).

import type { ColorValue } from 'react-native'

export interface Sources { readonly web: string; readonly ios: string; readonly android: string }

export const ICONS = {
  'arrow-down-to-line': { web: 'arrow-down-to-line', ios: 'arrow.down.to.line', android: 'vertical_align_bottom' },
  'arrow-down': { web: 'arrow-down', ios: 'arrow.down', android: 'arrow_downward' },
  /// Back.
  'arrow-left': { web: 'arrow-left', ios: 'chevron.backward', android: 'arrow_back' },
  'arrow-up': { web: 'arrow-up', ios: 'arrow.up', android: 'arrow_upward' },
  bell: { web: 'bell', ios: 'bell', android: 'notifications' },
  camera: { web: 'camera', ios: 'camera', android: 'photo_camera' },
  check: { web: 'check', ios: 'checkmark', android: 'check' },
  'chevron-down': { web: 'chevron-down', ios: 'chevron.down', android: 'keyboard_arrow_down' },
  /// A row that opens a page, on iOS.
  'chevron-right': { web: 'chevron-right', ios: 'chevron.forward', android: 'chevron_right' },
  'chevrons-up-down': { web: 'chevrons-up-down', ios: 'chevron.up.chevron.down', android: 'unfold_more' },
  circle: { web: 'circle', ios: 'circle', android: 'circle' },
  /// A message that didn't go.
  'circle-alert': { web: 'circle-alert', ios: 'exclamationmark.circle.fill', android: 'error' },
  command: { web: 'command', ios: 'command', android: 'keyboard_command_key' },
  /// A menu of more to do. Android's own is upright.
  ellipsis: { web: 'ellipsis', ios: 'ellipsis', android: 'more_vert' },
  eye: { web: 'eye', ios: 'eye', android: 'visibility' },
  'file-text': { web: 'file-text', ios: 'doc.text', android: 'description' },
  gauge: { web: 'gauge', ios: 'gauge', android: 'speed' },
  folder: { web: 'folder', ios: 'folder', android: 'folder' },
  'git-merge': { web: 'git-merge', ios: 'arrow.triangle.merge', android: 'merge' },
  hammer: { web: 'hammer', ios: 'hammer', android: 'hardware' },
  house: { web: 'house', ios: 'house', android: 'home' },
  image: { web: 'image', ios: 'photo.on.rectangle', android: 'photo_library' },
  inbox: { web: 'inbox', ios: 'tray', android: 'inbox' },
  kanban: { web: 'kanban', ios: 'rectangle.split.3x1', android: 'view_kanban' },
  keyboard: { web: 'keyboard', ios: 'keyboard', android: 'keyboard' },
  link: { web: 'link', ios: 'link', android: 'link' },
  'message-square': { web: 'message-square', ios: 'bubble.left', android: 'chat_bubble' },
  /// A chat that was read.
  'mail-open': { web: 'mail-open', ios: 'envelope.open', android: 'mark_chat_read' },
  /// The chat on the whole display.
  maximize: { web: 'maximize-2', ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full' },
  /// The web's More tab.
  more: { web: 'ellipsis', ios: 'ellipsis', android: 'more_horiz' },
  'panel-left': { web: 'panel-left', ios: 'sidebar.left', android: 'left_panel_open' },
  'panel-right': { web: 'panel-right', ios: 'sidebar.right', android: 'right_panel_open' },
  paperclip: { web: 'paperclip', ios: 'paperclip', android: 'attach_file' },
  pencil: { web: 'pencil', ios: 'pencil', android: 'edit' },
  pin: { web: 'pin', ios: 'pin', android: 'keep' },
  'pin-off': { web: 'pin-off', ios: 'pin.slash', android: 'keep_off' },
  plus: { web: 'plus', ios: 'plus', android: 'add' },
  'rotate-ccw': { web: 'rotate-ccw', ios: 'arrow.counterclockwise', android: 'replay' },
  route: { web: 'route', ios: 'point.topleft.down.curvedto.point.bottomright.up', android: 'route' },
  search: { web: 'search', ios: 'magnifyingglass', android: 'search' },
  /// A message box's Send. iOS's is an arrow.
  send: { web: 'send', ios: 'arrow.up', android: 'send-fill' },
  server: { web: 'server', ios: 'server.rack', android: 'dns' },
  'settings-2': { web: 'settings-2', ios: 'gearshape', android: 'settings' },
  smartphone: { web: 'smartphone', ios: 'iphone', android: 'smartphone' },
  sparkle: { web: 'sparkle', ios: 'sparkle', android: 'auto_awesome' },
  /// Stop.
  square: { web: 'square', ios: 'stop.fill', android: 'stop-fill' },
  'square-terminal': { web: 'square-terminal', ios: 'terminal', android: 'terminal' },
  user: { web: 'circle-user', ios: 'person.crop.circle', android: 'account_circle' },
  workflow: { web: 'workflow', ios: 'arrow.triangle.branch', android: 'account_tree' },
  x: { web: 'x', ios: 'xmark', android: 'close' },
} as const satisfies Record<string, Sources>

export type IconName = keyof typeof ICONS

/// The style of the text beside an icon, which the icon follows.
export interface Beside { fontSize?: number; fontWeight?: string | number; lineHeight?: number; color?: ColorValue }

/// Each screen's icon, in the navigation and everything else that names it. `home` is the web's, the orchestrator.
export const SCREEN_ICONS = {
  home: 'message-square', needs: 'inbox', board: 'kanban', plan: 'route', landings: 'git-merge',
} as const satisfies Record<string, IconName>

/// The app's five tabs. Android's tab bar takes only pictures, so scripts/icons.mjs draws these as files too.
export const TAB_ICONS = {
  orchestrator: SCREEN_ICONS.home, home: 'house', needs: SCREEN_ICONS.needs, board: SCREEN_ICONS.board, landings: SCREEN_ICONS.landings,
} as const satisfies Record<string, IconName>
export type TabName = keyof typeof TAB_ICONS
