/// What the runner screens, approval and Devices say (ov-1490, ov-1907). The words are Rust's
/// (crates/client `enroll_view`, R-112): this names the one a screen needs.

import { enrollWords } from 'fc-web'

type Plain =
  | 'add_new_runner' | 'add_new_lead' | 'checking_runners' | 'open_here' | 'getting_command' | 'command_expired' | 'command_unavailable' | 'copy_command' | 'copy_by_hand'
  | 'code_expired' | 'not_in_account' | 'use_passkey_elsewhere' | 'set_up' | 'no_runner_to_list' | 'no_camera'
  | 'runners_title' | 'not_here_title' | 'connect_to' | 'or_another_runner'
  | 'finding_runner' | 'which_runner' | 'open_runner'
  | 'phones_detail' | 'session_keys_detail' | 'revoke_button'
  | 'touch_to_sign_in' | 'last_runner' | 'choose_instead' | 'add_again'
  | 'connect_first' | 'choose_runner' | 'reply_not_sent' | 'invitations' | 'decline' | 'connect_malformed'

export type Say =
  | { say: Plain }
  | { say: 'own_passkey'; fingerprint: string }
  | { say: 'adding'; runner: string }
  | { say: 'open_here_runner' | 'let_in_title' | 'let_in_lead' | 'from_terminal' | 'from_browser' | 'go_back_to' | 'already_title' | 'already_detail' | 'already_hint'; name: string }
  | { say: 'invited_lead'; name: string; by: string | null }
  | { say: 'run_command' | 'waiting_for'; name: string | null }
  | { say: 'other_title'; ran: string; chosen: string }
  | { say: 'other_detail'; ran: string; chosen: string; listed: boolean }
  | { say: 'take_instead'; name: string; listed: boolean }
  | { say: 'last_heard'; at: number | null; now: number }
  | { say: 'set_up_runner' | 'asking' | 'decline_runner'; name: string }
  | { say: 'invitation'; by: string | null; name: string; level: 'viewer' | 'member' }
  | { say: 'devices_title' | 'devices_detail'; runner: string | null }
  | { say: 'this_browser_row'; label: string }
  | { say: 'device_used'; at: number; now: number }
  | { say: 'remove_button'; confirming: boolean }
  | { say: 'remove_label'; confirming: boolean; device: string }
  | { say: 'removing'; device: string; runner: string }
  | { say: 'removed'; device: string; done: string[]; failed: string[]; offline: string[] }
  | { say: 'session_key_row'; label: string; runner: string; created_at: number; last_used_at: number; expires_at: number; now: number }
  | { say: 'phone_row'; label: string; opens: string[]; last_used_at: number; now: number }
  | { say: 'phone_revoke_label'; label: string }
  | { say: 'phone_revoked'; label: string; done: string[]; failed: string[]; offline: string[] }
  | { say: 'revoke_label' | 'revoked'; device: string; runner: string }
  | { say: 'code_refused'; word: string }
  | { say: 'not_connected'; runners: string[] }
  | { say: 'check_code'; failed: string[] }
  | { say: 'device_added'; device: string; runner: string; failed: string[] }
  | { say: 'passkey_here_or_elsewhere'; replaces: boolean }
  | { say: 'connect_title' | 'connect_does' | 'connect_answer_title' | 'connect_answer_detail' | 'connect_add_browser'; name: string }
  | { say: 'connect_origin'; created_at: number; now: number; place: string | null }
  | { say: 'connect_refused'; word: 'wrong' | 'limited' | 'offline'; command: string }
  | { say: 'connected_from'; place: string }
  | { say: 'connect_to_runner' | 'cant_connect' | 'runner_gone'; name: string }
  | { say: 'which_runner_detail'; count: number; name: string }
  | { say: 'open_runner_at'; name: string; at: string }
  | { say: 'runner_answers'; answer: 'yes' | 'no' | 'unlisted' | 'checking' | 'unchecked' }

export const say = (what: Say): string => enrollWords(JSON.stringify(what))
