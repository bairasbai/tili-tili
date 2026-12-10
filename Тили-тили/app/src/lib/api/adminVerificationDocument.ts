import { api, url } from './client'

const filenameFrom = (response: Response): 'material.pdf' | 'material.webp' | 'verification-document' => {
  const disposition = response.headers.get('content-disposition') ?? ''
  const match = /^attachment;\s*filename="(material\.(?:pdf|webp))"$/i.exec(disposition.trim())
  const name = match?.[1]?.toLowerCase()
  return name === 'material.pdf' || name === 'material.webp' ? name : 'verification-document'
}

export async function downloadVerificationDocument(requestId: string, assertCurrent?: () => void): Promise<void> {
  let filename: 'material.pdf' | 'material.webp' | 'verification-document' = 'verification-document'
  const blob = await api.getBlob(url('/admin/verifications/{requestId}/document', { requestId }), {
    assertCurrent,
    onResponse: response => { filename = filenameFrom(response) },
  })
  assertCurrent?.()
  const link = document.createElement('a')
  let href: string | undefined
  try {
    href = URL.createObjectURL(blob)
    link.href = href
    link.download = filename
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    if (href) URL.revokeObjectURL(href)
  }
}
