'use client'
import { useState } from 'react'
import dynamic from 'next/dynamic'
import { useMobileMode } from '@/context/MobileModeContext'
import SeasonTab from './SeasonTab'
import SpecialClassTab from './SpecialClassTab'
import SeminarTab from './SeminarTab'

const BackupTab = dynamic(() => import('./BackupTab'))

const tx = 'var(--ui-text)'

const TABS = [
  { key: 'season', label: '계절 효과' },
  { key: 'special', label: '특강 관리' },
  { key: 'seminar', label: '학부모 설명회' },
  { key: 'backup', label: '백업·복구' },
] as const
type TabKey = typeof TABS[number]['key']

export default function SiteSettingsPage() {
  const { mobileMode } = useMobileMode()
  const [tab, setTab] = useState<TabKey>('season')

  return (
    <div style={{ padding: mobileMode ? '16px 14px 88px' : '28px 32px', fontFamily: "'Noto Sans KR',sans-serif" }}>
      <div style={{ maxWidth: 820, margin: '0 auto' }}>
        <div style={{ marginBottom: mobileMode ? 14 : 20 }}>
          <h1 style={{ fontSize: mobileMode ? 17 : 21, fontWeight: 700, color: tx }}>사이트 설정</h1>
        </div>

        <div className="section-tabs" style={{ marginBottom: 20 }}>
          {TABS.map(t => (
            <button key={t.key} aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'season' && <SeasonTab />}
        {tab === 'special' && <SpecialClassTab />}
        {tab === 'seminar' && <SeminarTab />}
        {tab === 'backup' && <BackupTab />}
      </div>
    </div>
  )
}
