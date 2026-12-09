param(
  [Parameter(Mandatory = $true)][string]$ThongDiep
)

. "$PSScriptRoot/_init.ps1"

git add -A
git commit -m $ThongDiep | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host "• Không có thay đổi để commit"
  exit 0
}

git push origin main 2>&1 | Select-Object -Last 2
if ($LASTEXITCODE -ne 0) {
  Write-Host "✗ Push thất bại (kiểm tra quyền/remote)"
  exit 1
}

Write-Host "✓ Đã commit & push: $ThongDiep"
