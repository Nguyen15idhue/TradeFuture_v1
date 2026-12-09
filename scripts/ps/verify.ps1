. "$PSScriptRoot/_init.ps1"

function Chay-Buoc {
  param([string]$Ten, [scriptblock]$Lenh)
  Write-Host "→ $Ten"
  $ketqua = & $Lenh 2>&1
  if ($LASTEXITCODE -ne 0) {
    $ketqua | Select-Object -Last 30
    Write-Host "✗ $Ten thất bại"
    exit 1
  }
  Write-Host "  ✓ ok"
}

Chay-Buoc -Ten 'typecheck' -Lenh { npm run typecheck }
Chay-Buoc -Ten 'backend-test' -Lenh { npm test }
Chay-Buoc -Ten 'frontend-test' -Lenh { npm run test:web }

Write-Host '✓ Tất cả kiểm tra đã qua'
