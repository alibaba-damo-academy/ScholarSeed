import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export function HomeHeader({
  title,
  avoidWindowControls,
  withActivityRail = true,
  leading,
}: {
  title: string
  avoidWindowControls: boolean
  withActivityRail?: boolean
  leading?: ReactNode
}): React.JSX.Element {
  const navigationRef = useRef<HTMLDivElement>(null)
  const [hasNavigation, setHasNavigation] = useState(false)
  useLayoutEffect(() => {
    const host = navigationRef.current
    if (!host) return
    const update = (): void => setHasNavigation(host.childElementCount > 0)
    const observer = new MutationObserver(update)
    observer.observe(host, { childList: true })
    update()
    return () => observer.disconnect()
  }, [])
  return (
    <header
      className={`flex h-[var(--workbench-header-height)] shrink-0 items-center border-b border-[var(--divider-default)]${withActivityRail ? ' pl-[var(--layout-rail-width)]' : ''} [-webkit-app-region:drag]`}
    >
      <div
        className={`flex min-w-0 flex-1 items-center gap-[var(--space-2)] px-[var(--space-5)] text-[length:var(--font-body-lv2)] font-[var(--fw-medium)]${avoidWindowControls ? ' !pl-[var(--layout-overview-title-inset)]' : ''}`}
      >
        {leading && <div className="no-drag flex shrink-0 items-center">{leading}</div>}
        <h1 className={hasNavigation ? 'sr-only' : undefined}>{title}</h1>
        <div ref={navigationRef} data-home-header-navigation className="no-drag w-fit" />
      </div>
      <div
        data-home-header-actions
        className="no-drag flex shrink-0 items-center gap-[var(--space-3)] pr-[var(--space-4)] empty:hidden"
      />
    </header>
  )
}
