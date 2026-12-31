'use client'
import { Suspense } from 'react'
import dynamic from 'next/dynamic'
import { useSearchParams, useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthContext'
import { useMobileMode } from '@/context/MobileModeContext'
const AnalyticsView = dynamic(() => import('./AnalyticsView'))
const EnrollmentStatsView = dynamic(() => import('./EnrollmentStatsView'))
const StudentStatsView = dynamic(() => import('./StudentStatsView'))
const HomeworkRanking = dynamic(() => import('./HomeworkRanking'))
const StudyStatsView = dynamic(() => import('./StudyStatsView'))
const CouponProcessingView = dynamic(() => import('@/components/CouponProcessingView'))

function StatsTabs() {
  const params = useSearchParams()
  const router = useRouter()
  const { role, teacher } = useAuth()
  const { mobileMode } = useMobileMode()
  if (role !== 'admin' && role !== 'teacher') return null
  const requested = params.get('tab')
  const tabs = [
    { id: 'analytics', label: '접속 통계' },
    { id: 'enrollment', label: '학생 추이' },
    { id: 'stats', label: '학생 통계' },
    { id: 'ranking', label: '숙제 이행률 통계' },
    { id: 'study', label: '공부시간 통계' },
    { id: 'coupons', label: '쿠폰' },
  ].filter(item => role === 'admin' || item.id === 'stats')
  const tab = tabs.find(item => item.id === requested)?.id ?? tabs[0].id
  return <div style={{ padding: mobileMode ? '16px 14px 88px' : '28px 32px', color: 'var(--ui-text)' }}>
    <header style={{ marginBottom: 20 }}><h1 style={{ fontSize: mobileMode ? 17 : 21, fontWeight: 700 }}>통계</h1><p style={{ fontSize: 13, color: 'var(--ui-text-2)', marginTop: 4 }}>학생 현황과 학습·운영 통계를 확인하세요</p></header>
    <div className="section-tabs" aria-label="통계 메뉴" style={{ marginBottom: 20 }}>
      {tabs.map(item => <button key={item.id} aria-current={tab === item.id ? 'page' : undefined} onClick={() => router.replace(`/stats?tab=${item.id}`, { scroll: false })}>{item.label}</button>)}
    </div>
    {tab === 'enrollment' ? <EnrollmentStatsView /> : tab === 'analytics' ? <AnalyticsView /> : tab === 'stats' ? <StudentStatsView key={role + teacher?.userId} teacherView={role === 'teacher'} /> : tab === 'ranking' ? <HomeworkRanking /> : tab === 'study' ? <StudyStatsView /> : <CouponProcessingView />}
  </div>
}
export default function StatsPage() { return <Suspense fallback={<p style={{ padding: 24 }}>불러오는 중…</p>}><StatsTabs /></Suspense> }
