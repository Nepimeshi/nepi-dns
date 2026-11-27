@echo off
powershell -NoProfile -Command "Start-Process -FilePath '%~dp0dist-app\Nepi DNS\Nepi DNS.exe' -Verb RunAs"
