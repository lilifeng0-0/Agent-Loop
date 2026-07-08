export function hexToRgb(hex: string): string {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  return result
    ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}`
    : '97, 95, 255'
}

export function colorToRgb(color: string): string {
  const colorMap: Record<string, string> = {
    'var(--color-accent)': '97, 95, 255',
    'var(--color-success)': '34, 197, 94',
    'var(--color-warning)': '234, 179, 8',
    'var(--color-danger)': '239, 68, 68',
    'var(--color-blue)': '59, 130, 246',
    'var(--color-purple)': '168, 85, 247',
    'var(--color-pink)': '236, 72, 153',
    'var(--color-emerald)': '16, 185, 129',
    'var(--color-cyan)': '6, 182, 212',
    'var(--color-orange)': '249, 115, 22',
    'var(--color-red)': '248, 113, 113',
    'var(--color-teal)': '20, 184, 166',
    'var(--color-indigo)': '99, 102, 241',
    'var(--color-violet)': '139, 92, 246',
  }

  if (colorMap[color]) {
    return colorMap[color]
  }

  if (color.startsWith('#')) {
    return hexToRgb(color)
  }

  return '97, 95, 255'
}