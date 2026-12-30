const ink = '#191817'
const paper = '#fcfbf8'

function Pencil({ small }: { small: boolean }) {
  return <g transform="translate(34 -1.4) rotate(52)">
    <path stroke={paper} strokeWidth="4" d="M0 0 9-4.4H35a4.4 4.4 0 0 1 0 8.8H9Z" />
    <path fill="#ff684d" d="M0 0 9-4.4H35a4.4 4.4 0 0 1 0 8.8H9Z" />
    <path fill={paper} d="M0 0 9-4.4Q8-2 10 0 8 2 9 4.4Z" />
    <path fill={ink} stroke="none" d="M0 0 4-2V2Z" />
    <path strokeWidth="1" d={small ? 'M10 0H31' : 'M10-1.6H32M10 1.6H32'} />
    <circle cx="35" r="4.4" fill={paper} />
    <circle cx="35" r="1.4" fill={ink} stroke="none" />
  </g>
}

// IDs are stored on profiles. Leave the original custom choices in their slots.
export const accessoryNames = [
  'Plain cat', 'Crown', 'Sprout', 'Flower', 'Magic wand', 'Graduation cap', 'Star', 'Cat ears',
  'Straw hat', 'Duck', 'Bow', 'Baseball cap', 'Moon', 'Santa hat', 'Headphones', 'Butterfly', 'Pencil',
] as const

const accessories = [
  null,
  <g transform="rotate(17 37 9)">
    <path fill="#ffd15a" d="M23 12 21-3l9 6 6-10 6 10 10-6-3 16Q37 10 23 12Z" />
    <path d="M24 8q12-2 25 1" /><circle cx="36" cy="4" r="2.4" fill="#f57768" />
  </g>,
  <g fill="#83c889">
    <path d="M32 8Q14 12 14-3 29-5 32 8Z" />
    <path d="M32 8Q33-7 49-6 49 8 32 8Z" />
    <path fill="none" d="M21 2q10 3 11 10 2-8 10-12" />
  </g>,
  <g transform="translate(43 9)">
    <path fill="#ff9eb1" d="M-5-5C-9-15 8-16 5-5 15-12 19 4 8 4 16 12 1 19 0 8-4 19-16 10-8 4-20 3-14-12-5-5Z" />
    <circle r="5" fill="#ffd869" />
  </g>,
  <g>
    <path fill="#aa94ea" d="M37 5 40 3 58 28 54 31Z" />
    <path fill="#ffda6c" d="M36-7 39 1 47 3 40 6 37 14 34 7 26 4 33 1Z" />
    <path stroke="#e4a43c" strokeWidth="2.5" d="M51 0v7m-3.5-3.5h7M45 15v5m-2.5-2.5h5" />
  </g>,
  <g transform="rotate(12 30 6)">
    <path fill="#60637d" d="M15 3v10q14-6 29 0V3Z" />
    <path fill="#45465e" d="M6 3 30-6 55 2 30 10Z" />
    <path stroke="#f4b740" strokeWidth="2.6" d="M30 2h20v11m-2 4 2-5 2 5" />
  </g>,
  <g transform="translate(43 9) rotate(14)">
    <path fill="#ffda55" d="M0-14 4-5 14-4 7 3 9 13 0 8-10 13-8 3-15-4-5-5Z" />
    <path stroke={paper} strokeWidth="2.5" d="m-6-1 4-.7 1.5-4" />
  </g>,
  <g fill="#ffa394" stroke={paper} strokeWidth="2.6">
    <path d="M5 14 6 0Q6-3 9-1L20 9ZM47 14 46 0Q46-3 43-1L32 9Z" />
  </g>,
  <g transform="rotate(17 33 8)">
    <path fill="#ffda8c" d="M17 9Q19-7 33-6 47-6 49 9Z" />
    <path fill="#ec7964" d="M18 3Q34 1 48 3L49 9H17Z" />
    <ellipse cx="33" cy="10" rx="24" ry="4.5" fill="#ffe3a3" />
  </g>,
  <g fill="#ffda57">
    <path d="M27 6C24-7 44-9 44 4L43 8Q50 10 55 5C56 15 49 19 40 18Q24 17 29 9Z" />
    <path fill="#ff8c43" d="M28 3 21 5Q23 9 30 8Z" />
    <circle cx="33" cy="2" r="1.7" fill={ink} stroke="none" />
    <path d="M36 11q5 6 12 1" />
  </g>,
  <g fill="#fb7c88" transform="translate(41 9) rotate(31)">
    <path d="M0 0Q-17-18-16-2T0 0Q16-16 16 0T0 0Z" />
    <path d="M-8-2 0 0 8-2" /><rect x="-4" y="-5" width="8" height="10" rx="3" />
  </g>,
  <g transform="rotate(-10 25 8)">
    <path fill="#7cb5f7" d="M6 10C8-11 42-11 45 12Q28 7 6 10Z" />
    <path d="M25-5Q17-1 18 9" />
    <path fill="#5494e9" d="M-4 12Q4 6 27 8L18 13Q-9 17-4 12Z" />
  </g>,
  <g fill="#ffda72">
    <path d="M46-5C27-7 24 19 42 21Q53 22 57 12C44 17 36 2 46-5Z" />
    <path d="M52-4 54 1 59 3 54 5 52 10 50 5 45 3 50 1Z" />
  </g>,
  <g>
    <path fill="#f5645b" d="M9 7Q19-12 39-4 49 0 51 15L38 6Z" />
    <path fill={paper} d="M9 13C3 15 1 8 7 5Q22-4 41 3C47 5 44 14 39 12Q23 6 9 13Z" />
    <circle cx="51" cy="15" r="6" fill={paper} />
  </g>,
  <g fill="#b59bf2" strokeWidth="2">
    <path d="M0 27C-2-12 54-12 52 27H48C49-6 3-6 4 27Z" />
    <rect x="-4" y="21" width="12" height="19" rx="5" />
    <rect x="44" y="21" width="12" height="19" rx="5" />
    <path d="M4 22v17m44-17v17" />
  </g>,
  <g transform="translate(43 9) rotate(25)">
    <path fill="#82c7f9" d="M0 0C-13-24-22-3-10 3-16 12-4 17 0 4 5 18 16 11 10 3 23-5 11-22 0 0Z" />
    <path d="M-5-9Q0-7 0 0 0-7 5-9M-10 3 0 1 10 3" />
    <path strokeWidth="3.6" d="M0-2V7" />
  </g>,
]

export function Mascot({ size, accessory = 0, dark = false }: { size: number; accessory?: number; dark?: boolean }) {
  const small = size <= 25
  const face = dark ? '#000' : paper
  const ornament = accessory === 16 ? <Pencil small={small} /> : accessories[accessory]
  const placement = accessory === 14 ? 'translate(8 18) scale(1.615)'
    : accessory === 16 || accessory === 4 ? 'translate(18 16) scale(1.2)'
    : 'translate(11 22) scale(1.5)'
  return (
    <svg className="nf-mascot" width={size} height={size} viewBox={ornament ? '0 0 100 100' : '0 28 100 44'}
      aria-hidden="true" strokeLinecap="round" strokeLinejoin="round">
      <g transform={ornament ? 'translate(0 13)' : undefined}>
        <g fill={face}>
          <circle cx="35" cy="40" r={small ? 5.2 : 4.5} />
          <circle cx="65" cy="40" r={small ? 5.2 : 4.5} />
          <path d="M44,48.5 C44,46.8 56,46.8 56,48.5 C56,49.8 51.5,54.5 50,54.5 C48.5,54.5 44,49.8 44,48.5 Z" />
        </g>
        <g fill="none" stroke={face} strokeWidth={small ? 4.8 : 3.2}>
          <path d="M50,54 V58.5 M50,58.5 C50,62.5 43.5,63.5 41,58.5 M50,58.5 C50,62.5 56.5,63.5 59,58.5" />
          <path d="M27,47 Q17.5,44.5 8,44.5 M27,53 Q18,53.5 9,56.5" />
          <path d="M73,47 Q82.5,44.5 92,44.5 M73,53 Q82,53.5 91,56.5" />
        </g>
      </g>
      {ornament && <g transform={placement} fill="none" stroke={ink} strokeWidth={small ? 2 : 1.6}>{ornament}</g>}
    </svg>
  )
}
