import { useId } from 'react'
import treeStyles from './GrowthIllustration.module.css'

type Props = { kind: 'flame' | 'tree'; stage: number; reached?: boolean; current?: boolean }

export default function GrowthIllustration({ kind, stage, reached = true }: Props) {
  const gradientId = useId()

  return (
    <svg viewBox="0 0 64 64" width="64" height="64" fill="none" aria-hidden="true">
      {kind === 'flame' ? <>
        <defs>
          <linearGradient id={gradientId + '-outer'} x1="17" y1="20" x2="49" y2="57" gradientUnits="userSpaceOnUse">
            <stop stopColor={reached ? '#FF7545' : '#CDD6D1'} />
            <stop offset="1" stopColor={reached ? '#FFBE55' : '#E2E8E4'} />
          </linearGradient>
          <linearGradient id={gradientId + '-inner'} x1="30" y1="29" x2="36" y2="61" gradientUnits="userSpaceOnUse">
            <stop stopColor={reached ? '#FFAB43' : '#DCE3DE'} />
            <stop offset="1" stopColor={reached ? '#FFDA78' : '#EFF2EF'} />
          </linearGradient>
        </defs>
        <path d="M32 61C18 61 9 53 10 40C10 32 15 25 21 18L21 25C28 17 31 10 32 3C40 7 45 15 46 25L50 20C55 29 57 39 53 48C50 57 42 61 32 61Z" fill={'url(#' + gradientId + '-outer)'} />
        <path d="M33 61C24 61 19 55 20 47C21 39 29 35 33 25C34 34 43 39 44 47C45 55 40 61 33 61Z" fill={'url(#' + gradientId + '-inner)'} />
      </> : (
        <g className={treeStyles.treeImage} opacity={reached ? 1 : .45}>
          <ellipse cx="32" cy="57" rx="20" ry="3" fill="#DFE6CC" />
          {stage === 0 ? <g>
            <path d="M22 49c1-10 12-16 23-15-1 12-7 21-16 20-5 0-8-2-7-5Z" fill="#AF7750"/>
            <path d="M26 50c4-5 8-8 14-12" stroke="#E9C99B" strokeWidth="2" strokeLinecap="round"/>
          </g> : stage === 1 ? <g>
            <path d="M32 55V31" stroke="#527348" strokeWidth="4" strokeLinecap="round"/>
            <path d="M32 39C18 40 13 30 13 22c14 0 22 7 19 17Z" fill="#77A760"/>
            <path d="M32 32c0-13 11-19 22-19-1 13-9 22-22 19Z" fill="#488154"/>
          </g> : <g>
            <path d="M28 56l2-24h5l3 24Z" fill="#946746"/>
            <path d="M12 35c-7-6-3-18 6-19C19 1 40 0 45 14c15 0 20 20 6 25-6 4-13 3-18 1-8 4-16 3-21-5Z" fill="#568858"/>
            <path d="M16 24c0-8 7-11 12-10" stroke="#8AB679" strokeWidth="4" strokeLinecap="round"/>
            {stage >= 3 && <g fill="#E9874A"><circle cx="22" cy="30" r="4"/><circle cx="39" cy="18" r="4"/><circle cx="46" cy="32" r="4"/></g>}
          </g>}
        </g>
      )}
    </svg>
  )
}
