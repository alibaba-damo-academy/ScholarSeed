export function WindowDragRegion(): React.JSX.Element | null {
  if (window.scholarseed?.platform !== 'darwin') return null
  return (
    <div
      aria-hidden="true"
      className="vds-window-drag-region fixed top-0 right-0 left-[calc(var(--layout-window-controls-end)+var(--space-3))] z-[var(--app-shell-drag-region-z-index)] h-[var(--workbench-header-height)] [-webkit-app-region:drag]"
    />
  )
}
