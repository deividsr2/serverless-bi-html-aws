Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "   DV DASH AI - GERADOR DE DASHBOARDS HTML & LAKEHOUSE" -ForegroundColor Yellow
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "Iniciando servidor em http://localhost:3050 ..." -ForegroundColor Green
Start-Process "http://localhost:3050"
node server.js
