$ErrorActionPreference="Stop"
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName Accessibility
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WarpWindow {
 [DllImport("oleacc.dll")] public static extern int AccessibleObjectFromWindow(IntPtr window, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object result);
}
"@
$iid=[Guid]'618736e0-3c3d-11cf-810c-00aa00389b71'
# Only the just-launched exporter's accessibility tree is inspected.
function Invoke-WarpLoad($element, $depth) {
  if (!$element -or $depth -gt 24) {return $false}
  try {
    if ($element.accRole(0) -eq 43 -and $element.accName(0) -eq '데이터 로드' -and
        !($element.accState(0) -band 1)) {
      $element.accDoDefaultAction(0)
      return $true
    }
    for ($j=1; $j -le $element.accChildCount; $j++) {
      if (Invoke-WarpLoad ($element.accChild($j)) ($depth+1)) {return $true}
    }
  } catch {return $false}
  return $false
}
$proc=Get-Process -Id ([int]$env:WARP_PID)
if ($proc.ProcessName -ne 'StarRailWarpExport') {exit 1}
for ($i=0; $i -lt 32; $i++) {
  Start-Sleep -Milliseconds 250
  $proc.Refresh()
  if ($proc.HasExited) {exit 1}
  if ($proc.MainWindowHandle -eq [IntPtr]::Zero) {continue}
  $root=$null
  $status=[WarpWindow]::AccessibleObjectFromWindow($proc.MainWindowHandle,4294967292,[ref]$iid,[ref]$root)
  if ($status -eq 0 -and (Invoke-WarpLoad $root 0)) {exit 0}
}
exit 1
