export async function loadQrPngRenderer() {
  const { qrcode } = await import('bwip-js/browser')
  return (url: string) => {
    const canvas = document.createElement('canvas')
    qrcode(canvas, { bcid: 'qrcode', text: url, scale: 5, paddingwidth: 4, paddingheight: 4, backgroundcolor: 'FFFFFF' })
    return canvas.toDataURL('image/png')
  }
}
