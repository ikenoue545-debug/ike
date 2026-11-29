@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 会計アプリ（統合）

echo ==============================================
echo  会計アプリ（統合）を起動します
echo ==============================================
echo.

if exist "%~dp0data\houjinzei.db" goto db_ok
echo 初回の起動です。練習用の架空の会社データ3社を入れますか？
echo   Y：入れる（操作を試せます。あとで消せます）
echo   N：入れない（空の状態で始めます）
choice /c YN /n /m "Y か N を押してください: "
if errorlevel 2 (set "HOJINZEI_SEED_DEMO=0" & set "HOJINZEI_SEED_USERS_ONLY=1") else (set "HOJINZEI_SEED_DEMO=1")
:db_ok
if not defined HOJINZEI_SEED_DEMO set "HOJINZEI_SEED_DEMO=0"

set "HOJINZEI_HOME=%~dp0"
set "HOJINZEI_APPS_DIR=%~dp0apps"
rem ポート 8000・3000 がほかのアプリで使われていたら、止めずに案内して終わる（ほかのアプリを止めない）
for %%P in (8000 3000) do (
  netstat -ano | findstr /r /c:"127.0.0.1:%%P .*LISTENING" /c:"0.0.0.0:%%P .*LISTENING" /c:"\[::\]:%%P .*LISTENING" >nul && goto port_busy
)
echo アプリを起動しています...
set "PORT=3000"
set "HOSTNAME=127.0.0.1"
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Start-Process -FilePath (Join-Path $env:HOJINZEI_HOME 'backend\houjinzei-backend.exe') -WorkingDirectory (Join-Path $env:HOJINZEI_HOME 'backend') -WindowStyle Minimized -PassThru).Id"`) do set "BE_PID=%%I"
for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Start-Process -FilePath (Join-Path $env:HOJINZEI_HOME 'frontend\node.exe') -ArgumentList 'server.js' -WorkingDirectory (Join-Path $env:HOJINZEI_HOME 'frontend') -WindowStyle Minimized -PassThru).Id"`) do set "FE_PID=%%I"

set /a n=0
:wait
set /a n+=1
if %n% GTR 90 goto fail_wait
curl -s -o nul http://127.0.0.1:3000/api/health
if errorlevel 1 (
  timeout /t 1 /nobreak >nul
  goto wait
)

start "" http://127.0.0.1:3000/home
echo.
echo ==============================================
echo  ブラウザが開きました。
echo  開かないときは http://127.0.0.1:3000/home を開いてください。
echo.
echo  ログイン（練習用の利用者）
echo    admin@example.com / demo-pass-2026
echo.
echo  終わるときは、この画面で何かキーを押してください。
echo  （先にこの画面を閉じると、アプリが動いたままになります）
echo ==============================================
pause >nul

rem 起動したプロセス（記録した PID）だけを止める。ポート番号だけでほかのアプリを止めない
if defined BE_PID taskkill /pid %BE_PID% /t /f >nul 2>nul
if defined FE_PID taskkill /pid %FE_PID% /t /f >nul 2>nul
echo 終了しました。
timeout /t 2 >nul
exit /b 0

:fail_wait
echo.
echo 起動できませんでした（90秒待っても応答がありません）。起動したプロセスを止めます。
rem 起動したプロセス（記録した PID）だけを止める。ポート番号だけでほかのアプリを止めない
if defined BE_PID taskkill /pid %BE_PID% /t /f >nul 2>nul
if defined FE_PID taskkill /pid %FE_PID% /t /f >nul 2>nul
pause
exit /b 1

:port_busy
echo.
echo ポート 8000 か 3000 を、ほかのアプリが使っています。
echo 前に起動した会計アプリが残っているときは、その黒い画面でキーを押して終わらせてください。
echo わからないときは、パソコンを再起動してから、もう一度 start.bat を押してください。
pause
exit /b 1
