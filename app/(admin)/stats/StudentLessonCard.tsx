import { attendanceLabel } from '@/lib/record-attendance'
import { homeworkMetricLabel } from '@/lib/records'
import type { Rec } from './StudentStatsView'
import styles from './student-lesson-card.module.css'

const navy='var(--ui-primary)', navyM='var(--ui-surface-2)', gold='var(--ui-primary)'
const bg='var(--ui-bg)', bd='var(--ui-border)', tx='var(--ui-text)', tx2='var(--ui-text-2)', tx3='var(--ui-text-3)'
const re='var(--ui-danger)', rbg='var(--ui-danger-bg)'
function rateColor(value: number) {
  return value >= 80 ? 'var(--ui-success)' : value >= 60 ? 'var(--ui-warning)' : 'var(--ui-danger)'
}

export default function StudentLessonCard({ record: r }: { record: Rec }) {
  return (
    <div className={styles.card}>
  <div className={styles.header}>
    <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
      <b style={{fontSize:13,color:tx}}>{r.date}</b>
      <span className={styles.badge} style={attendanceLabel(r) === '정시' ? {background:'var(--ui-success-bg)',color:'var(--ui-success)'} : {background:rbg,color:re}}>{attendanceLabel(r)}</span>
      {r.has_test&&<span className={styles.badge} style={{background:navyM,color:navy}}>시험</span>}
    </div>
  </div>

  {/* 이행률/정답률/태도 — 원형 게이지 */}
  <div className={styles.measurements} style={{display:'flex',gap:8,marginBottom:10}}>
    <div style={{flex:1,background:bg,borderRadius:10,padding:'8px 10px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
      <div>
        <p style={{fontSize:11,color:navy,fontWeight:600,margin:'0 0 2px'}}>숙제 이행률</p>
        {homeworkMetricLabel(r, 'hw_rate')
          ?<p style={{fontSize:13,color: r.hw_rate === -2 && r.attendance_status !== 'absence' ? re : tx3,margin:0}}>{homeworkMetricLabel(r, 'hw_rate')}</p>
          :<p style={{fontSize:18,fontWeight:700,color:rateColor(r.hw_rate),margin:0,lineHeight:1}}>{r.hw_rate}<span style={{fontSize:11,fontWeight:400,color:tx2}}>%</span></p>
        }
      </div>
      {!homeworkMetricLabel(r, 'hw_rate') && (
        <svg width="32" height="32" viewBox="0 0 32 32">
          <circle cx="16" cy="16" r="12.5" fill="none" stroke={bd} strokeWidth={3.2}/>
          <circle cx="16" cy="16" r="12.5" fill="none" stroke={rateColor(r.hw_rate)} strokeWidth={3.2}
            strokeDasharray={78.5} strokeDashoffset={78.5*(1-r.hw_rate/100)}
            strokeLinecap="round" transform="rotate(-90 16 16)"/>
        </svg>
      )}
    </div>
    <div style={{flex:1,background:bg,borderRadius:10,padding:'8px 10px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
      <div>
        <p style={{fontSize:11,color:navy,fontWeight:600,margin:'0 0 2px'}}>숙제 정답률</p>
        {homeworkMetricLabel(r, 'hw_cor')
          ?<p style={{fontSize:13,color:tx3,margin:0}}>{homeworkMetricLabel(r, 'hw_cor')}</p>
          :<p style={{fontSize:18,fontWeight:700,color:rateColor(r.hw_cor),margin:0,lineHeight:1}}>{r.hw_cor}<span style={{fontSize:11,fontWeight:400,color:tx2}}>%</span></p>
        }
      </div>
      {!homeworkMetricLabel(r, 'hw_cor') && (
        <svg width="32" height="32" viewBox="0 0 32 32">
          <circle cx="16" cy="16" r="12.5" fill="none" stroke={bd} strokeWidth={3.2}/>
          <circle cx="16" cy="16" r="12.5" fill="none" stroke={rateColor(r.hw_cor)} strokeWidth={3.2}
            strokeDasharray={78.5} strokeDashoffset={78.5*(1-r.hw_cor/100)}
            strokeLinecap="round" transform="rotate(-90 16 16)"/>
        </svg>
      )}
    </div>
    {r.attitude!=null&&(
      <div style={{flex:1,background:bg,borderRadius:10,padding:'8px 10px',display:'flex',flexDirection:'column',justifyContent:'center'}}>
        <p style={{fontSize:11,color:navy,fontWeight:600,margin:'0 0 2px'}}>수업 태도</p>
        <p style={{fontSize:18,fontWeight:700,color:tx,margin:0,lineHeight:1}}>{r.attitude}<span style={{fontSize:11,fontWeight:400,color:tx2}}>점</span></p>
      </div>
    )}
  </div>

  {/* 수업 내용 */}
  {r.content&&(
    <div style={{display:'flex',gap:8,marginBottom:6,alignItems:'flex-start'}}>
      <div style={{width:3,alignSelf:'stretch',background:navy,borderRadius:2,flexShrink:0}}/>
      <div>
        <p style={{fontSize:11,fontWeight:700,color:navy,margin:'0 0 1px'}}>수업 내용</p>
        <p style={{fontSize:13,color:tx,margin:0,lineHeight:1.5,whiteSpace:'pre-wrap'}}>{r.content}</p>
      </div>
    </div>
  )}

  {/* 숙제 */}
  {r.homework&&(
    <div style={{display:'flex',gap:8,marginBottom:10,alignItems:'flex-start'}}>
      <div style={{width:3,alignSelf:'stretch',background:gold,borderRadius:2,flexShrink:0}}/>
      <div>
        <p style={{fontSize:11,fontWeight:700,color:gold,margin:'0 0 1px'}}>숙제</p>
        <p style={{fontSize:13,color:tx,margin:0,lineHeight:1.5,whiteSpace:'pre-wrap'}}>{r.homework}</p>
      </div>
    </div>
  )}

  {r.feedback&&(
    <div className={styles.feedback}>
      <div style={{display:'flex',alignItems:'center',gap:5,marginBottom:5}}>
        <div style={{width:3,height:14,background:navy,borderRadius:2}}/>
        <span style={{fontSize:13,fontWeight:600,color:navy}}>수업 피드백</span>
      </div>
      <p style={{fontSize:14,color:tx,lineHeight:1.6,whiteSpace:'pre-wrap'}}>{r.feedback}</p>
    </div>
  )}
    </div>
  )
}
