# Dot-source for embedded downloads. Never add credentials to this tracked file.
foreach ($name in @(
  'PAPER_DL_CDP_ENDPOINT', 'PAPER_DL_CDP_PROFILE', 'PAPER_DL_PROFILE',
  'PAPER_DL_CHROME_EXECUTABLE', 'PAPER_DL_PROFILE_TEMPLATE', 'PAPER_DL_AUTO_LAUNCH_CHROME'
)) {
  [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$env:PAPER_DL_MODE = 'interactive'
$env:PAPER_DL_ZOTERO_MODE = 'off'
