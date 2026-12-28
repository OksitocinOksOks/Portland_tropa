import type { AppError } from './errors.ts'

// A request or a channel has failed. With an error the connection is known to be lost, without one it is to be checked
type DoubtListener = (error?: AppError) => void

let listener: DoubtListener | null = null
let isLost = () => false

// The session store listens: it asks the server and tells the page
export function onConnectionDoubt(next: DoubtListener, isConnectionLost: () => boolean): () => void {
  listener = next
  isLost = isConnectionLost
  return () => {
    if (listener !== next) return
    listener = null
    isLost = () => false
  }
}

export function reportConnectionDoubt(error?: AppError) {
  listener?.(error)
}

export function isConnectionKnownLost(): boolean {
  return isLost()
}
