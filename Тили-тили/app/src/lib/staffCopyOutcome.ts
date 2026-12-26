export async function staffCopyOutcome(copy: () => Promise<boolean>): Promise<'copied' | 'failed'> {
  try {
    return await copy() ? 'copied' : 'failed'
  } catch {
    return 'failed'
  }
}
