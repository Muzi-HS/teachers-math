export type VideoGroup = { id: number; name: string }
export type LessonVideo = { id: number; group_id: number; group_name?: string; lesson_date: string; content: string; youtube_id: string }

/** Validate every nonempty line before submitting a single atomic batch. */
export function youtubeIds(value: string): string[] {
  const ids: string[] = []
  for (const [index, line] of value.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    const id = youtubeId(line.trim())
    if (!id) throw new Error(`${index + 1}번째 줄의 유튜브 링크를 확인해 주세요.`)
    if (!ids.includes(id)) ids.push(id)
  }
  if (!ids.length) throw new Error('유튜브 링크를 입력해 주세요.')
  return ids
}

export function youtubeId(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const host = url.hostname.toLowerCase()
    let id: string | null = null
    if (host === 'youtu.be') id = url.pathname.split('/')[1]
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(embed|shorts|live)\//.test(url.pathname) ? url.pathname.split('/')[2] : null
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null
  } catch { return null }
}
