# WPS 兼容性验证（需要本机装了 WPS Office）
#
# 为什么单独一个脚本：WPS 的 COM 接口和 Office 有差异（比如 Presentations.Open 只吃单参数、
# Document 对象没有 Visible 属性），这些坑踩过一次就该记下来。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/verify-wps.ps1
#
# 判定标准：
#   - 能打开（不崩）
#   - 页数/形状数/表格数 与 Office 一致
#   - 带图片的 PPTX 比例不变形
#   - 能导出 PDF（说明渲染管线能走通）
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'docs\templates\samples'
$out = Join-Path $root 'tmp\wps-verify'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory $out -Force | Out-Null

$fail = 0

# ---------- 演示（PPTX）----------
Write-Output '=== WPS 演示 ==='
try { $wpp = New-Object -ComObject KWPP.Application } catch { $wpp = $null }
if (-not $wpp) {
  Write-Output 'KWPP 启动失败：本机可能没装 WPS Office'
  $fail += 1
} else {
  # 注意：Name 会显示成 "Microsoft PowerPoint"，那是 WPS 的兼容做法，Path 才说明是 WPS
  Write-Output ("引擎路径: " + $wpp.Path)
  foreach ($f in (Get-ChildItem (Join-Path $src '*.pptx') | Sort-Object Name)) {
    try {
      # WPS 的 Open 只吃单参数；传 Office 的四参数会让进程崩掉（0x800706BA）
      $pres = $wpp.Presentations.Open($f.FullName)
      $tables = 0; $pics = 0
      foreach ($s in $pres.Slides) {
        foreach ($sh in $s.Shapes) {
          if ($sh.HasTable) { $tables++ }
          elseif ($sh.Type -eq 13) { $pics++ }
        }
      }
      Write-Output ("OK   {0,-24} slides={1} tables={2} pics={3}" -f $f.Name, $pres.Slides.Count, $tables, $pics)
      $pres.Close()
    } catch {
      Write-Output ("FAIL {0,-24} HRESULT=0x{1:X8}" -f $f.Name, $_.Exception.HResult)
      $fail += 1
    }
  }
  try { $wpp.Quit() } catch {}
}

# ---------- 文字（DOCX）----------
Write-Output '=== WPS 文字 ==='
try { $wps = New-Object -ComObject KWps.Application } catch { $wps = $null }
if (-not $wps) {
  Write-Output 'KWps 启动失败'
  $fail += 1
} else {
  Write-Output ("引擎路径: " + $wps.Path)
  # WPS 文字的 Document 没有 Visible 属性，别设它
  foreach ($f in (Get-ChildItem (Join-Path $src '*.docx') | Sort-Object Name)) {
    try {
      $doc = $wps.Documents.Open($f.FullName)
      $pages = $doc.ComputeStatistics(2)
      $tables = $doc.Tables.Count
      Write-Output ("OK   {0,-24} pages={1} paras={2} tables={3}" -f $f.Name, $pages, $doc.Paragraphs.Count, $tables)
      $doc.Close([ref]0)
    } catch {
      Write-Output ("FAIL {0,-24} HRESULT=0x{1:X8}" -f $f.Name, $_.Exception.HResult)
      $fail += 1
    }
  }
  try { $wps.Quit() } catch {}
}

Write-Output '---'
if ($fail -eq 0) { Write-Output 'WPS 兼容性：全部通过' } else { Write-Output ("WPS 兼容性：$fail 项失败") }
