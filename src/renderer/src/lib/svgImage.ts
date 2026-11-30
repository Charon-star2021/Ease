import { tx } from './text'

/**
 * SVG 字符串 → PNG base64。
 *
 * 报告正文只认图片地址（`![](lab-asset://…)`），所以图表必须落成位图。
 * 走的是浏览器自带的 SVG → canvas 光栅化，不引入任何图像库。
 * 背景强制刷白：实验室打印和插 Word 都不该出现深色底。
 */
export async function svgToPngBase64(svg: string, scale = 2): Promise<string> {
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  const image = new Image()
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error(tx('图形渲染失败，无法转成图片')))
    image.src = source
  })

  const width = image.naturalWidth || image.width || 660
  const height = image.naturalHeight || image.height || 428
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)

  const context = canvas.getContext('2d')
  if (!context) throw new Error(tx('当前环境不支持画布导出'))
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)

  const dataUrl = canvas.toDataURL('image/png')
  return dataUrl.slice(dataUrl.indexOf(',') + 1)
}
