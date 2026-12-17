export function preferChatMessageRevision<T extends { revision?: number }>(current: T, incoming: T): T {
  return (incoming.revision ?? 0) >= (current.revision ?? 0) ? incoming : current
}

export function mergeChatMessageRevisions<T extends { id?: string; revision?: number }>(
  current: readonly T[], incoming: readonly T[],
): T[] {
  const messages = new Map<string, T>()
  for (const entry of [...current, ...incoming]) {
    if (!entry.id) continue
    const previous = messages.get(entry.id)
    messages.set(entry.id, previous ? preferChatMessageRevision(previous, entry) : entry)
  }
  return [...messages.values()]
}
