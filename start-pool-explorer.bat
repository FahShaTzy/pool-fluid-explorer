@echo off
title Pool Fluid Explorer (WebGPU)
cd /d "%~dp0"

if not exist "node_modules" (
  echo Menginstal dependencies pertama kali...
  call npm install
  if errorlevel 1 (
    echo Gagal menjalankan npm install. Pastikan Node.js sudah terinstal.
    pause
    exit /b 1
  )
)

echo Menjalankan Pool Fluid Explorer di http://127.0.0.1:5174/ ...
echo Tekan Ctrl+C untuk menghentikan server.
call npm run dev -- --open
pause
