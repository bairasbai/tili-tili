const encoder = new TextEncoder()

export function foldContentLine(line: string): string {
  let bytes = 0
  let result = ''
  for (const character of line) {
    const width = encoder.encode(character).length
    if (bytes + width > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += character
    bytes += width
  }
  return result
}

export function escapeContentText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}
