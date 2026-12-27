import { useId } from 'react'

/** A continuous folded navigation wing. The lower edge mirrors the current across the sidebar. */
export function Wing() {
  const id = useId().replaceAll(':', '')
  return (
    <svg className="wing" width="38" height="38" viewBox="0 0 48 48" aria-hidden>
      <defs>
        <linearGradient id={id + 'a'} x1="0.2" y1="0" x2=".8" y2="1">
          <stop stopColor="#55d6ff" />
          <stop offset=".46" stopColor="#1887ff" />
          <stop offset="1" stopColor="#1541c6" />
        </linearGradient>
        <linearGradient id={id + 'b'} x2=".65" y2="1">
          <stop stopColor="white" />
          <stop offset="1" stopColor="#a3e3ff" />
        </linearGradient>
        <linearGradient id={id + 'c'} x1=".83" x2=".23" y2="1">
          <stop stopColor="#f0fbff" />
          <stop offset=".8" stopColor="#58afff" />
          <stop offset="1" stopColor="#3797ff" />
        </linearGradient>
      </defs>
      <path fill={'url(#' + id + 'a)'} d="M24 1C42 1 47 6 47 24S42 47 24 47 1 42 1 24 6 1 24 1Z" />
      <path fill="none" stroke="white" opacity=".48" d="M24 1.6C42 1.6 46.4 6 46.4 24" />
      <path fill="#063297" opacity=".28" d="M7 14 41 11 33 32 19 42Z" />
      <path
        fill={'url(#' + id + 'b)'}
        d="M6.8 12.4Q6 11 7.6 11H40q1.5 0 .6 1.4l-4.1 5.2a3 3 0 0 1-2.4 1.1H13a3 3 0 0 1-2.5-1.4Z"
      />
      <path fill={'url(#' + id + 'c)'} d="M18.8 18.7H33L20.9 37q-1.8 2.6-2.1.4Z" />
      <path fill="white" d="M18.8 18.7h8L18.8 38Z" />
      <path fill="#93e6ff" d="M29 21.7h5.7l-3.8 5.1a3 3 0 0 1-2.2 1.1h-3.8Z" />
    </svg>
  )
}

export function Current() {
  return (
    <svg className="currentArt" viewBox="0 0 520 480" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id="air" x1="0" y1=".3" x2=".55" y2="1">
          <stop stopColor="#f3fcff" />
          <stop offset=".35" stopColor="#8aceff" />
          <stop offset=".65" stopColor="#699aff" />
          <stop offset="1" stopColor="#ddefff" />
        </linearGradient>
        <linearGradient id="curl" x1=".2" y1="0" x2=".3" y2="1">
          <stop stopColor="#e6fcff" />
          <stop offset=".4" stopColor="#a4d5ff" />
          <stop offset=".69" stopColor="#3e83fa" />
          <stop offset="1" stopColor="#d7ebff" />
        </linearGradient>
        <linearGradient id="ice" x1=".8" y1=".7" x2=".1" y2="1">
          <stop stopColor="#2c77ef" />
          <stop offset=".52" stopColor="#73cfff" />
          <stop offset="1" stopColor="#e3f6ff" />
        </linearGradient>
        <linearGradient id="mist" x1=".4" y1=".4" x2=".65" y2="1">
          <stop stopColor="#ffffff" />
          <stop offset=".34" stopColor="#bef2ff" />
          <stop offset="1" stopColor="#4b92fc" />
        </linearGradient>
        <filter id="diffuse">
          <feGaussianBlur stdDeviation="8" />
        </filter>
      </defs>
      <path fill="url(#air)" d="M-20 75C90 360 178 384 339 203S501 120 541 68V510H-20Z" />
      <path fill="url(#ice)" d="M-20 142Q67 377 290 384L540 200V510H-20Z" />
      <path
        fill="#a6ecff"
        opacity=".8"
        filter="url(#diffuse)"
        d="M-20 143Q59 370 330 397L210 501H-20Z"
      />
      <path fill="url(#curl)" d="M-20 228C66 404 188 341 335 193L540 150V526H-20Z" />
      <path fill="url(#mist)" d="M-20 314C110 428 222 274 430 35L544 148V530H-10Z" />
      <path fill="url(#ice)" d="M-30 510C72 260 232 379 545 26V520Z" />
      <path fill="url(#air)" d="M-20 451C120 341 300 404 541 157V520H-20Z" />
      <g fill="none" stroke="white">
        {Array.from({ length: 29 }, (_, i) => (
          <path
            key={i}
            strokeWidth=".8"
            opacity={0.64 - i * 0.018}
            d={`M-18 ${460 - i * 2.6} C118 ${270 + i * 6},225 ${361 + i * 3.4},452 ${90 - i * 1.9}`}
          />
        ))}
      </g>
    </svg>
  )
}
