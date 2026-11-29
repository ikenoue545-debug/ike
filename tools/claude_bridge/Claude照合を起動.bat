@echo off
chcp 65001 >nul
rem 自計化レビューの「証憑照合」用。この PC の Claude Code（自分のプランでログイン済み）を、アプリから使えるようにする。
rem 閉じると止まります。使い終わったらこの画面を閉じてください。
cd /d "%~dp0"
where py >nul 2>nul && (py -3 bridge.py %*) || (python bridge.py %*)
pause
