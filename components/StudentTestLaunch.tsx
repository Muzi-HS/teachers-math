'use client'
import { useRouter } from 'next/navigation'
import { IconClipboard } from '@/components/icons'

export default function StudentTestLaunch() {
 const router = useRouter()
 return <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}><button onClick={() => router.push('/student/tests')} style={{
  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 46,
  background: 'var(--student-card-bg, #fff)', border: '1px solid var(--ui-border)', borderRadius: 10, color: 'var(--student-6a7b6e, #6a7b6e)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', flex: 1,
 }}><IconClipboard size={16} />확인할 시험</button><button onClick={() => router.push('/student/replay')} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 46, background: 'var(--student-card-bg, #fff)', border: '1px solid var(--ui-border)', borderRadius: 10, color: 'var(--student-6a7b6e, #6a7b6e)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m10 8 6 4-6 4z"/></svg>수업 다시보기</button></div>
}
