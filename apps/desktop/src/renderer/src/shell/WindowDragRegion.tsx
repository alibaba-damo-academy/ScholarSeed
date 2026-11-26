export function WindowDragRegion(): React.JSX.Element | null {
  if (window.scholarseed?.platform !== 'darwin') return null
  return (
    <div
      aria-hidden="true"
      className="vds-window-drag-region fixed top-0 right-0 left-[calc(var(--vds-layout-window-controls-end)+var(--vds-space-3))] z-[var(--vds-app-shell-drag-region-z-index)] h-[var(--vds-workbench-header-height)] [-webkit-app-region:drag]"
    />
  )
}
