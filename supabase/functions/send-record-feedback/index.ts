import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { corsHeaders, createServiceClient, sendFcmToTokens } from '../_shared/fcm.ts'

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const headers = { ...corsHeaders, 'Content-Type': 'application/json' }
  try {
    const { session_token, comment_id } = await req.json()
    const { data, error } = await createServiceClient().rpc('feedback_push_targets', {
      p_session: session_token, p_comment: comment_id,
    })
    if (error) return new Response(JSON.stringify({ error: '학부모 의견 알림을 처리하지 못했습니다.' }), {
      status: error.code === '42501' ? 403 : 500, headers,
    })
    const tokens = (data ?? []).map((row: { token: string }) => row.token)
    if (tokens.length) await sendFcmToTokens(tokens, {
      title: '티처스 수학학원', body: '학부모 의견이 등록되었습니다.', link: '/records',
    }, '학부모 의견 알림')
    return new Response(JSON.stringify({ success: true }), { headers })
  } catch {
    return new Response(JSON.stringify({ error: '알림 처리 실패' }), { status: 500, headers })
  }
})
