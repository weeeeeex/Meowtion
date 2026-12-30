import { useLayoutEffect, useRef } from 'react'

const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')

// Keep each burst within a short reveal window even for long replies. The
// message and its Markdown are already current when these effects begin.
export function useReplyMotion(enabled: boolean, text: string) {
  const article = useRef<HTMLElement>(null)
  const seen = useRef(0)
  const animations = useRef(new Set<Animation>())
  useLayoutEffect(() => {
    if (!enabled) return
    const effects = animations.current
    const finish = () => { effects.forEach(a => a.cancel()); effects.clear() }
    reduce.addEventListener('change', finish)
    return () => {
      reduce.removeEventListener('change', finish)
      finish()
      seen.current = 0
    }
  }, [enabled])
  useLayoutEffect(() => {
    if (!enabled || !text) return
    const words = article.current!.getElementsByClassName('nc-word')
    const start = Math.max(seen.current, words.length - 80)
    seen.current = words.length
    if (reduce.matches) return
    const step = Math.min(18, 100 / Math.max(1, words.length - start - 1))
    const effects = animations.current
    for (let i = start; i < words.length; i++) {
      const animation = words[i].animate([{ opacity: .12 }, { opacity: 1 }], {
        duration: 185, delay: (i - start) * step, fill: 'backwards', easing: 'ease-out',
      })
      effects.add(animation)
      animation.onfinish = animation.oncancel = () => effects.delete(animation)
    }
  }, [enabled, text])
  return article
}
