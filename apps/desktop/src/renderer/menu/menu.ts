export type Notice = { readonly tone: 'refused' | 'done'; readonly text: string }

export type Prompt = readonly [key: string, label: string]

export type MenuRow =
  | { readonly _tag: 'row'; readonly id: string; readonly label: string; readonly broken?: boolean }
  | { readonly _tag: 'separator'; readonly id: string }

export const row = (id: string, label: string, broken = false): MenuRow => ({ _tag: 'row', id, label, broken })
export const separator = (id: string): MenuRow => ({ _tag: 'separator', id })
